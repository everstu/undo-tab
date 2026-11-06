/** Chrome 原生绑定及设置 UI；故障响应使用受控替身，不代替真实按键验收。 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, waitFor } from './chrome-harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const report = { checks: [], skipped: ['真实操作系统按键、真实无痕窗口和真实工具栏弹窗需另行验收'], ok: false };
let browser;
function pass(name) { report.checks.push(name); console.log(`✔ ${name}`); }

try {
  browser = await launchChrome({ extensionPath: root });
  assert.ok(browser.id, browser.loadError);
  const popup = await browser.createTab(`chrome-extension://${browser.id}/popup/popup.html`);
  const evaluate = (code) => browser.evaluate(popup.sessionId, code);
  const click = (id) => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
  const value = () => evaluate("document.getElementById('restore-shortcut').textContent");
  const errorText = () => evaluate("document.getElementById('shortcut-settings-error').textContent");
  await waitFor(() => evaluate("!document.body.classList.contains('booting') && document.getElementById('counts').textContent !== ''"));
  report.chrome = await evaluate('navigator.userAgent');
  const binding = await evaluate("chrome.commands.getAll().then(items => items.find(item => item.name === 'restore-recent-tab'))");
  assert.ok(binding, 'Chrome 未注册恢复命令');
  assert.equal(typeof binding.shortcut, 'string');
  report.binding = binding.shortcut;
  const expectedBinding = binding.shortcut || '未设置';
  await click('open-settings');
  await waitFor(async () => (await value()) === expectedBinding);
  assert.equal(await evaluate("document.getElementById('restore-shortcut').tagName"), 'OUTPUT');
  assert.equal(await evaluate("!!document.getElementById('save-restore-shortcut') || !!document.getElementById('debug-enabled')"), false);
  pass('Chrome 注册原生命令，设置页显示实际绑定，不再提供录入或日志控件');

  const before = await evaluate("chrome.storage.local.get(null)");
  await click('refresh-shortcut');
  await waitFor(async () => (await value()) === expectedBinding);
  assert.deepEqual(await evaluate("chrome.storage.local.get(null)"), before);
  pass('查看与刷新绑定不修改记录和本地设置');

  await click('open-shortcut-settings');
  const settingsTarget = await browser.findTarget((item) => item.url.startsWith('chrome://extensions/shortcuts'));
  assert.ok(settingsTarget);
  await browser.closeTarget(settingsTarget.targetId);
  pass('按钮直接打开 Chrome 快捷键管理页');

  // 以下只控制 getAll 的返回值来验证 UI，不宣称实际修改了 Chrome 绑定。
  await evaluate('globalThis.__nativeGetAll = chrome.commands.getAll.bind(chrome.commands)');
  for (const [shortcut, expected] of [['Alt+Y', 'Alt+Y'], ['', '未设置']]) {
    await evaluate(`chrome.commands.getAll = async () => [{name: 'restore-recent-tab', shortcut: ${JSON.stringify(shortcut)}}]`);
    await evaluate("window.dispatchEvent(new Event('focus'))");
    await waitFor(async () => (await value()) === expected);
    await click('back-to-list');
    await click('open-settings');
    await waitFor(async () => (await value()) === expected);
  }
  pass('受控响应：返回设置页及重新打开时刷新绑定，空绑定显示未设置');

  await evaluate("chrome.commands.getAll = async () => { throw new Error('read failed'); }");
  await click('refresh-shortcut');
  await waitFor(async () => (await value()) === '读取失败');
  assert.match(await errorText(), /无法读取 Chrome 快捷键/);
  await evaluate('chrome.commands.getAll = async () => []');
  await click('refresh-shortcut');
  await waitFor(async () => /尚未加载/.test(await errorText()));
  await evaluate('chrome.commands.getAll = globalThis.__nativeGetAll');
  await click('refresh-shortcut');
  await waitFor(async () => (await value()) === expectedBinding);
  assert.equal(await evaluate("document.getElementById('shortcut-settings-error').hidden"), true);
  pass('受控响应：读取失败与命令缺失分别提示，重试成功后清除错误');

  await evaluate('globalThis.__pendingReads = []; chrome.commands.getAll = () => new Promise(resolve => __pendingReads.push(resolve))');
  await evaluate("window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('focus'))");
  await evaluate("__pendingReads[1]([{name:'restore-recent-tab',shortcut:'Alt+Y'}])");
  await waitFor(async () => (await value()) === 'Alt+Y');
  await evaluate("__pendingReads[0]([{name:'restore-recent-tab',shortcut:'Alt+X'}])");
  assert.equal(await value(), 'Alt+Y');
  await evaluate('chrome.commands.getAll = globalThis.__nativeGetAll');
  pass('较晚返回的旧查询不会覆盖新的绑定');

  await evaluate('globalThis.__nativeCreate = chrome.tabs.create.bind(chrome.tabs); chrome.tabs.create = async () => { throw new Error("blocked"); }');
  await click('open-shortcut-settings');
  await waitFor(async () => /无法自动打开/.test(await errorText()));
  assert.match(await errorText(), /chrome:\/\/extensions\/shortcuts/);
  await evaluate('chrome.tabs.create = globalThis.__nativeCreate');
  pass('无法打开管理页时显示可手动访问的地址');

  const dir = path.join(root, '.tmp', 'screenshots');
  await mkdir(dir, { recursive: true });
  await click('refresh-shortcut');
  await waitFor(async () => (await value()) === expectedBinding);
  const shot = await browser.browser.send('Page.captureScreenshot', {
    format: 'png', clip: { x: 0, y: 0, width: 440, height: 580, scale: 1 },
  }, popup.sessionId);
  await writeFile(path.join(dir, 'native-shortcut-settings.png'), Buffer.from(shot.data, 'base64'));
  report.ok = true;
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
  console.error(error);
} finally {
  const dir = path.join(root, '.tmp', 'reports');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'shortcut-browser-report.json'), JSON.stringify(report, null, 2));
  if (browser && path.dirname(path.resolve(browser.profileDir)) === path.join(root, '.tmp')) await browser.dispose();
}
