/** 真实 Chrome 网页按键及插件内录入验收；产物只写入 .tmp/。 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep, startSite, waitFor } from './chrome-harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const report = { checks: [], ok: false };
let browser;
let site;
let popup;

async function key(sessionId, modifiers, autoRepeat = false) {
  for (const type of ['keyDown', 'keyUp']) {
    await browser.browser.send('Input.dispatchKeyEvent', {
      type, modifiers, key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90,
      ...(type === 'keyDown' ? { autoRepeat } : {}),
    }, sessionId);
  }
}

function pass(name) {
  report.checks.push(name);
  console.log(`✔ ${name}`);
}

try {
  site = await startSite();
  site.add('/a', 'Shortcut A');
  site.add('/b', 'Shortcut B');
  site.add('/surface', 'Shortcut Surface', '<input id="editor"><iframe id="frame" src="/frame"></iframe>');
  site.add('/frame', 'Shortcut Frame', '<main tabindex="-1" id="focus">Frame</main>');
  browser = await launchChrome({ extensionPath: root });
  assert.ok(browser.id, browser.loadError);
  const popupUrl = `chrome-extension://${browser.id}/popup/popup.html`;
  const evaluate = (expression) => browser.evaluate(popup.sessionId, expression);
  const recent = () => evaluate("chrome.storage.local.get('normal.recent').then(data => data['normal.recent']?.entries || [])");
  const settings = () => evaluate("chrome.storage.local.get('settings').then(data => data.settings)");
  const click = (id) => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
  const readyPopup = async () => {
    popup = await browser.createTab(popupUrl);
    await waitFor(() => evaluate("!document.body.classList.contains('booting') && document.getElementById('counts').textContent !== ''"));
  };
  const record = async (modifiers, value) => {
    await click('open-settings');
    await evaluate("document.getElementById('restore-shortcut').focus()");
    const before = (await recent()).length;
    await key(popup.sessionId, modifiers);
    assert.equal(await evaluate("document.getElementById('restore-shortcut').value"), value);
    await click('save-restore-shortcut');
    await waitFor(async () => (await settings()).restoreShortcut === value);
    assert.equal((await recent()).length, before, '录入不应恢复记录');
    await click('back-to-list');
    await sleep(150); // 等待已打开网页收到 storage.onChanged。
  };
  const closeRestored = async (suffix) => {
    const tab = (await browser.targets()).find((target) => target.type === 'page' && target.url === site.origin + suffix);
    assert.ok(tab, `未找到恢复的 ${suffix}`);
    await browser.closeTarget(tab.targetId);
    await waitFor(async () => (await recent()).length === 1);
  };
  const focusSurface = async () => {
    await browser.browser.send('Page.bringToFront', {}, surface.sessionId);
    await browser.evaluate(surface.sessionId, 'document.activeElement?.blur(); window.focus()');
  };

  await readyPopup();
  await record(2, 'Ctrl+Z');
  pass('两键 Ctrl+Z 在插件设置页可直接保存');
  await click('open-settings');
  await evaluate("document.getElementById('restore-shortcut').focus()");
  const modifierEvent = (type, key, code, modifiers, windowsVirtualKeyCode) => browser.browser.send('Input.dispatchKeyEvent', {
    type, key, code, modifiers, windowsVirtualKeyCode,
  }, popup.sessionId);
  await modifierEvent('keyDown', 'Control', 'ControlLeft', 2, 17);
  assert.equal(await evaluate("document.getElementById('restore-shortcut').value"), 'Ctrl');
  await click('save-restore-shortcut');
  await waitFor(() => evaluate("!document.getElementById('shortcut-settings-error').hidden"));
  assert.match(await evaluate("document.getElementById('shortcut-settings-error').textContent"), /缺少主键/);
  assert.equal((await settings()).restoreShortcut, 'Ctrl+Z');
  await modifierEvent('keyDown', 'Alt', 'AltLeft', 3, 18);
  assert.equal(await evaluate("document.getElementById('restore-shortcut').value"), 'Ctrl+Alt');
  await modifierEvent('keyDown', 'z', 'KeyZ', 3, 90);
  assert.equal(await evaluate("document.getElementById('restore-shortcut').value"), 'Ctrl+Alt+Z');
  await modifierEvent('keyUp', 'z', 'KeyZ', 3, 90);
  await modifierEvent('keyUp', 'Alt', 'AltLeft', 2, 18);
  await modifierEvent('keyUp', 'Control', 'ControlLeft', 0, 17);
  assert.equal(await evaluate("document.getElementById('restore-shortcut').value"), 'Ctrl+Alt+Z');
  pass('Ctrl → Ctrl+Alt → Ctrl+Alt+Z 实时预览，松手保留；不完整组合说明缺少主键');
  await click('back-to-list');
  await record(1, 'Alt+Z');
  for (const suffix of ['/a', '/b']) {
    const tab = await browser.createTab(site.origin + suffix);
    await sleep(150);
    await browser.closeTarget(tab.targetId);
  }
  await waitFor(async () => (await recent()).length === 2);
  const surface = await browser.createTab(site.origin + '/surface');
  await sleep(300); // 内容脚本在 document_start 载入本地模块和设置。
  report.chrome = await browser.evaluate(surface.sessionId, 'navigator.userAgent');
  await browser.evaluate(surface.sessionId, 'window.addEventListener("keydown", event => { window.qaTrustedKey = event.isTrusted; }, true)');
  await focusSurface();
  await key(surface.sessionId, 1);
  await waitFor(async () => (await recent()).length === 1, { label: '两键恢复最新记录' });
  assert.equal((await recent())[0].url, site.origin + '/a');
  assert.ok((await browser.targets()).some((target) => target.url === site.origin + '/b'));
  pass('插件内录入 Alt+Z，真实网页按键恢复 B 并删除关闭记录');

  await record(3, 'Ctrl+Alt+Z');
  await browser.closeTarget(popup.targetId);
  await readyPopup();
  await click('open-settings');
  assert.equal(await evaluate("document.getElementById('restore-shortcut').value"), 'Ctrl+Alt+Z');
  await mkdir(path.join(root, '.tmp', 'screenshots'), { recursive: true });
  const shot = await browser.browser.send('Page.captureScreenshot', {
    format: 'png', clip: { x: 0, y: 0, width: 440, height: 580, scale: 1 },
  }, popup.sessionId);
  await writeFile(path.join(root, '.tmp', 'screenshots', 'shortcut-inline-settings.png'), Buffer.from(shot.data, 'base64'));
  await click('back-to-list');
  await focusSurface();
  await key(surface.sessionId, 1);
  await sleep(150);
  assert.equal((await recent()).length, 1, '旧两键仍在生效');
  await key(surface.sessionId, 3);
  await waitFor(async () => (await recent()).length === 0, { label: '三键恢复下一条记录' });
  assert.equal(await browser.evaluate(surface.sessionId, 'window.qaTrustedKey'), true);
  pass('插件内录入 Ctrl+Alt+Z，重开设置保留；已打开网页旧键失效、新三键恢复 A');

  await closeRestored('/a');
  await browser.evaluate(surface.sessionId, 'window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, altKey: true, bubbles: true }))');
  await sleep(150);
  assert.equal((await recent()).length, 1, '网页模拟事件触发了恢复');
  await focusSurface();
  await key(surface.sessionId, 3, true);
  await sleep(150);
  assert.equal((await recent()).length, 1, '长按重复触发了恢复');
  await browser.evaluate(surface.sessionId, 'document.getElementById("editor").focus()');
  await key(surface.sessionId, 3);
  await sleep(150);
  assert.equal((await recent()).length, 1, '输入框中触发了恢复');
  pass('网页伪造按键、长按重复和输入框按键均不触发恢复');

  await browser.evaluate(surface.sessionId, '(() => { const frame = document.getElementById("frame"); frame.contentWindow.focus(); frame.contentDocument.getElementById("focus").focus(); })()');
  assert.deepEqual(await browser.evaluate(surface.sessionId, '[document.activeElement.id, document.getElementById("frame").contentDocument.activeElement.id]'), ['frame', 'focus']);
  await key(surface.sessionId, 3);
  await waitFor(async () => (await recent()).length === 0, { label: 'iframe 三键恢复' });
  pass('真实 iframe 内三键触发，经当前文档核验后恢复并删除记录');

  await click('open-settings');
  await click('disable-restore-shortcut');
  await waitFor(async () => (await settings()).restoreShortcut === null);
  await closeRestored('/a');
  await focusSurface();
  await key(surface.sessionId, 3);
  await sleep(150);
  assert.equal((await recent()).length, 1, '停用后仍触发恢复');
  await click('reset-restore-shortcut');
  await waitFor(async () => (await settings()).restoreShortcut === 'Alt+Shift+Z');
  await sleep(150);
  await focusSurface();
  await key(surface.sessionId, 9);
  await waitFor(async () => (await recent()).length === 0, { label: '恢复默认三键' });
  pass('插件内停用立即生效，恢复默认 Alt+Shift+Z 后网页可恢复');

  await closeRestored('/a');
  await click('back-to-list');
  await evaluate("document.getElementById('search').blur()");
  await key(popup.sessionId, 9);
  await waitFor(async () => (await recent()).length === 0, { label: '插件列表快捷键恢复' });
  assert.equal((await browser.targets()).some((target) => target.url.startsWith('chrome://extensions/shortcuts')), false);
  pass('插件列表也可按键恢复，全流程不跳转 Chrome 快捷键页面');

  // 真实 popup DOM + 受控旧版响应，验证前后台更新不同步时的用户提示。
  for (const [name, stripContext, reply, expected] of [
    ['旧后台未加载快捷键功能时提示重新加载扩展', true, 'invalid-request', /后台.*未加载.*重新加载/],
    ['后台泛化拒绝时具体说明未识别参数及重新加载步骤', false, 'invalid-request', /后台未识别.*重新加载/],
    ['后台声称成功但未返回快捷键时不谎报保存成功', false, 'missing-value', /未保存该快捷键.*重新加载/],
  ]) {
    const legacy = await browser.createTab('about:blank');
    await browser.browser.send('Page.enable', {}, legacy.sessionId);
    await browser.browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      const originalSend = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = async (message) => {
        if (message.type === 'undoTab:updateSettings' && Object.hasOwn(message.patch || {}, 'restoreShortcut')) {
          if (${JSON.stringify(reply)} === 'invalid-request') return { ok: false, error: { code: 'invalid-request', message: '请求无效' } };
          const context = await originalSend({ type: 'undoTab:getContext', windowId: message.windowId });
          delete context.data.settings.restoreShortcut;
          return { ok: true, data: { settings: context.data.settings } };
        }
        const response = await originalSend(message);
        if (${stripContext} && message.type === 'undoTab:getContext' && response.ok) delete response.data.settings.restoreShortcut;
        return response;
      };
    ` }, legacy.sessionId);
    await browser.navigate(legacy.sessionId, popupUrl);
    const legacyEvaluate = (code) => browser.evaluate(legacy.sessionId, code);
    await waitFor(() => legacyEvaluate("!document.body.classList.contains('booting') && document.getElementById('counts').textContent !== ''"));
    await legacyEvaluate("document.getElementById('open-settings').click(); document.getElementById('restore-shortcut').focus()");
    await key(legacy.sessionId, 2);
    await legacyEvaluate("document.getElementById('save-restore-shortcut').click()");
    await waitFor(() => legacyEvaluate("!document.getElementById('shortcut-settings-error').hidden"));
    const errorText = await legacyEvaluate("document.getElementById('shortcut-settings-error').textContent");
    assert.match(errorText, expected);
    assert.equal(errorText.includes('请求无效'), false);
    assert.equal((await settings()).restoreShortcut, 'Alt+Shift+Z');
    await browser.closeTarget(legacy.targetId);
    pass(name);
  }
  report.ok = true;
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
  console.error(error);
} finally {
  await mkdir(path.join(root, '.tmp', 'reports'), { recursive: true });
  await writeFile(path.join(root, '.tmp', 'reports', 'shortcut-browser-report.json'), JSON.stringify(report, null, 2));
  if (browser && path.dirname(browser.profileDir) === path.join(root, '.tmp')) await browser.dispose();
  if (site) await site.close();
}
