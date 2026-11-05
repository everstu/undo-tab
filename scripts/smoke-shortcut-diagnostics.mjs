/** 组合保存、旧网页激活及调试日志；仅操作隔离 profile 和合成页面。 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep, startSite, waitFor } from './chrome-harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const report = { checks: [], ok: false };
let browser;
let site;
function pass(name) { report.checks.push(name); console.log(`✔ ${name}`); }

try {
  site = await startSite();
  site.add('/surface', 'Shortcut Diagnostics Surface', '<input id="editor"><main id="focus" tabindex="-1">Surface</main><iframe id="frame" src="/frame"></iframe>');
  site.add('/frame', 'Shortcut Diagnostics Frame', '<main id="focus" tabindex="-1">Frame</main>');
  site.add('/closed', 'Shortcut Diagnostics Closed');
  browser = await launchChrome({ extensionPath: root, loadExtension: false });
  // 先打开网页再加载扩展；全程不刷新该页面。
  const surface = await browser.createTab(site.origin + '/surface');
  browser.id = (await browser.browser.send('Extensions.loadUnpacked', { path: root })).id;
  const popup = await browser.createTab(`chrome-extension://${browser.id}/popup/popup.html`);
  const evaluate = (code) => browser.evaluate(popup.sessionId, code);
  const click = (id) => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
  await waitFor(() => evaluate("!document.body.classList.contains('booting') && document.getElementById('counts').textContent !== ''"));
  const windowId = await evaluate('chrome.windows.getCurrent().then(win => win.id)');
  const rpc = (type, extra = {}) => evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ type, windowId, ...extra })})`);
  const count = () => evaluate("chrome.storage.local.get('normal.recent').then(data => data['normal.recent']?.entries.length || 0)");
  const settings = () => evaluate("chrome.storage.local.get('settings').then(data => data.settings)");
  const check = () => rpc('undoTab:getShortcutDiagnostics');
  const logs = () => rpc('undoTab:getDebugLog');
  const select = (tab = surface) => browser.browser.send('Target.activateTarget', { targetId: tab.targetId });
  const key = async (tab = surface, letter = 'y', modifiers = 3) => {
    for (const type of ['keyDown', 'keyUp']) {
      await browser.browser.send('Input.dispatchKeyEvent', { type, key: letter, code: `Key${letter.toUpperCase()}`, modifiers,
        windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0) }, tab.sessionId);
    }
  };
  const closePage = async (name) => {
    const page = await browser.createTab(site.origin + '/closed?case=' + name);
    await sleep(150);
    await browser.closeTarget(page.targetId);
    await waitFor(async () => (await count()) === 1);
  };
  await click('open-settings');
  assert.equal(await evaluate("document.getElementById('check-restore-shortcut') === null"), true);
  assert.equal((await settings()).debugEnabled, false);
  assert.equal((await logs()).data.entries.length, 0);
  pass('仅提供快捷键设置和调试日志，日志默认关闭');

  for (const [letter, shortcut] of [['z', 'Ctrl+Z'], ['l', 'Ctrl+L']]) {
    await evaluate("document.getElementById('restore-shortcut').focus()");
    await key(popup, letter, 2);
    await click('save-restore-shortcut');
    await waitFor(() => evaluate(`document.getElementById('shortcut-settings-status').textContent === ${JSON.stringify('已保存 ' + shortcut)}`));
    assert.equal((await settings()).restoreShortcut, shortcut);
    assert.equal(await evaluate("document.getElementById('shortcut-settings-error').hidden"), true);
  }
  pass('Ctrl+Z 和 Ctrl+L 均可保存，只显示保存成功，不预测是否冲突');

  await click('debug-enabled');
  await waitFor(async () => (await settings()).debugEnabled === true);
  await evaluate("document.getElementById('restore-shortcut').focus()");
  await key(popup);
  await click('save-restore-shortcut');
  await waitFor(() => evaluate("document.getElementById('shortcut-settings-status').textContent === '已保存 Ctrl+Alt+Y'"));
  assert.equal((await settings()).restoreShortcut, 'Ctrl+Alt+Y');
  pass('三键 Ctrl+Alt+Y 和日志开关在插件设置页直接保存生效');

  await closePage('old-page');
  await select();
  await waitFor(async () => (await check()).data.page.state === 'ready', { label: '旧网页自动加载监听' });
  assert.equal((await check()).data.recentCount, 1);
  pass('扩展加载前已打开的网页自动接入监听，无需刷新且不消费关闭记录');

  await browser.evaluate(surface.sessionId, "document.getElementById('editor').focus()");
  assert.equal((await check()).data.page.focus, 'editable');
  await key();
  await waitFor(async () => (await logs()).data.entries.some(entry => entry.event === 'ignored-editable'));
  assert.equal(await count(), 1);
  await browser.evaluate(surface.sessionId, "document.getElementById('focus').focus()");
  await key();
  await waitFor(async () => (await count()) === 0);
  await select();
  assert.equal((await check()).data.last.ok, true);
  await key();
  await waitFor(async () => (await check()).data.last.code === 'entry-not-found');
  const trace = (await logs()).data.entries;
  assert.ok(trace.some(entry => entry.event === 'matched'));
  assert.ok(trace.some(entry => entry.event === 'restore-result' && entry.code === 'restored'));
  assert.ok(trace.some(entry => entry.code === 'entry-not-found'));
  assert.equal(/https?:|Shortcut Diagnostics|editor/.test(JSON.stringify(trace)), false);
  pass('真实按键可恢复并删除记录；日志区分编辑区忽略、恢复成功与无记录，且不含网页内容');

  await closePage('old-iframe');
  await select();
  await browser.evaluate(surface.sessionId, "document.getElementById('frame').contentWindow.focus(); document.getElementById('frame').contentDocument.getElementById('focus').focus()");
  await key();
  await waitFor(async () => (await count()) === 0, { label: '旧网页嵌入框架自动加载快捷键' });
  pass('扩展加载前已存在的 iframe 也无需刷新即可恢复');

  for (const kind of ['pushState', 'hash']) {
    await closePage(kind);
    await select();
    await browser.evaluate(surface.sessionId, kind === 'pushState' ? "history.pushState({}, '', '/route')" : "location.hash = 'section'");
    await sleep(100);
    await browser.evaluate(surface.sessionId, "document.getElementById('focus').focus()");
    await key();
    await waitFor(async () => (await count()) === 0, { label: `${kind} 后恢复` });
  }
  pass('同一文档 SPA 路由与 hash 改址后仍可真实恢复');

  // 主动重复安装，确认一次按键只消费一条关闭记录。
  const surfaceUrl = await browser.evaluate(surface.sessionId, 'location.href');
  const surfaceTabId = await evaluate(`chrome.tabs.query({}).then(tabs => tabs.find(tab => tab.url === ${JSON.stringify(surfaceUrl)})?.id)`);
  assert.ok(Number.isInteger(surfaceTabId), '未找到用于重复安装验证的合成网页');
  await evaluate(`chrome.scripting.executeScript({target:{tabId:${surfaceTabId}},files:['content/shortcut.js']})`);
  await closePage('reinstall-one');
  const second = await browser.createTab(site.origin + '/closed?case=reinstall-two');
  await sleep(150);
  await browser.closeTarget(second.targetId);
  await waitFor(async () => (await count()) === 2);
  await select();
  await waitFor(async () => (await check()).data.page.state === 'ready');
  await browser.evaluate(surface.sessionId, "document.getElementById('focus').focus()");
  await key();
  await waitFor(async () => (await count()) === 1);
  await sleep(200);
  assert.equal(await count(), 1);
  pass('重复安装监听后，一次真实按键只恢复一条，不会重复消费');

  await click('view-debug-log');
  await waitFor(() => evaluate("document.getElementById('settings-help-dialog').open && !!document.getElementById('debug-log-output')"));
  const output = await evaluate("document.getElementById('debug-log-output').value");
  assert.equal(JSON.parse(output).mode, 'normal');
  assert.equal(output.includes(site.origin), false);
  assert.equal(/conflict|冲突|无已知/.test(await evaluate("document.getElementById('settings-help-content').textContent + document.getElementById('debug-log-output').value")), false);
  await mkdir(path.join(root, '.tmp', 'screenshots'), { recursive: true });
  const shot = await browser.browser.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 440, height: 580, scale: 1 } }, popup.sessionId);
  await writeFile(path.join(root, '.tmp', 'screenshots', 'shortcut-debug.png'), Buffer.from(shot.data, 'base64'));
  await click('copy-debug-log');
  await waitFor(() => evaluate("document.getElementById('copy-debug-log').textContent !== '复制日志'"));
  await click('clear-debug-log');
  await waitFor(() => evaluate("JSON.parse(document.getElementById('debug-log-output').value).entries.length === 0"));
  assert.equal(await count(), 1);
  await click('settings-help-done');
  await click('debug-enabled');
  await waitFor(async () => (await settings()).debugEnabled === false);
  await select();
  await browser.evaluate(surface.sessionId, "document.getElementById('focus').focus()");
  await key();
  await waitFor(async () => (await count()) === 0);
  assert.equal((await logs()).data.entries.length, 0);
  pass('插件内可查看、复制或手动选取、清空日志；关闭调试后快捷键仍正常且不新增日志');

  // 直接通过插件设置保存 Ctrl+Z，再验证普通网页主体的真实恢复流程。
  await evaluate("document.getElementById('restore-shortcut').focus()");
  await key(popup, 'z', 2);
  await click('save-restore-shortcut');
  await waitFor(() => evaluate("document.getElementById('shortcut-settings-status').textContent === '已保存 Ctrl+Z'"));
  await closePage('saved-ctrl-z');
  await select();
  await waitFor(async () => (await check()).data.page.state === 'ready');
  await browser.evaluate(surface.sessionId, "document.getElementById('focus').focus()");
  await key(surface, 'z', 2);
  await waitFor(async () => (await count()) === 0, { label: '设置页保存的 Ctrl+Z 在普通网页空白区域恢复' });
  pass('设置页直接保存 Ctrl+Z 后，普通网页主体真实恢复并删除关闭记录');

  const internal = await browser.createTab('chrome://newtab/');
  await select(internal);
  assert.equal((await check()).data.page.state, 'restricted');
  pass('浏览器内部页仍明确报告受限');
  report.ok = true;
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
  console.error(error);
} finally {
  const dir = path.join(root, '.tmp', 'reports');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'shortcut-diagnostics-report.json'), JSON.stringify(report, null, 2));
  if (browser && path.dirname(browser.profileDir) === path.join(root, '.tmp')) await browser.dispose();
  if (site) await site.close();
}
