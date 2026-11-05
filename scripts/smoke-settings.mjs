/** 设置页排版与问号说明验收；只操作隔离 Chrome profile，产物保存在 .tmp/。 */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, waitFor } from './chrome-harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const report = { checks: [], ok: false };
let browser;
function pass(name) {
  report.checks.push(name);
  console.log(`✔ ${name}`);
}

try {
  browser = await launchChrome({ extensionPath: root });
  assert.ok(browser.id, browser.loadError);
  const popup = await browser.createTab(`chrome-extension://${browser.id}/popup/popup.html`);
  const evaluate = (code) => browser.evaluate(popup.sessionId, code);
  const click = (id) => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
  const help = (topic) => evaluate(`document.querySelector('[data-settings-help=${topic}]').click()`);
  const key = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) {
      await browser.browser.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers }, popup.sessionId);
    }
  };
  const shot = async (name, width) => {
    const screenshot = await browser.browser.send('Page.captureScreenshot', {
      format: 'png', clip: { x: 0, y: 0, width, height: 580, scale: 1 },
    }, popup.sessionId);
    const dir = path.join(root, '.tmp', 'screenshots');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, name), Buffer.from(screenshot.data, 'base64'));
  };
  await waitFor(() => evaluate("!document.body.classList.contains('booting') && document.getElementById('counts').textContent !== ''"));
  await click('open-settings');

  for (const width of [360, 440, 800]) {
    await evaluate(`(() => {
      const input = document.getElementById('popup-width');
      input.value = '${width}';
      document.getElementById('save-popup-width').click();
    })()`);
    await waitFor(() => evaluate(`document.body.getBoundingClientRect().width === ${width}`));
    await evaluate("document.querySelector('.settings-body').scrollTop = 0; document.getElementById('restore-shortcut').focus()");
    await key('z', 'KeyZ', 90, 2);
    await click('save-restore-shortcut');
    await waitFor(() => evaluate("!document.getElementById('shortcut-settings-status').hidden"));
    const layout = await evaluate(`(() => {
      const button = document.getElementById('save-restore-shortcut').getBoundingClientRect();
      const status = document.getElementById('shortcut-settings-status').getBoundingClientRect();
      return { right: status.left > button.right, aligned: Math.abs((status.top + status.bottom) / 2 - (button.top + button.bottom) / 2) < 2,
        inside: status.right <= ${width} && document.body.scrollWidth <= ${width},
        text: document.getElementById('shortcut-settings-status').textContent };
    })()`);
    assert.equal(layout.right, true, '保存提示未位于按钮右侧');
    assert.equal(layout.aligned, true, '保存提示未与按钮对齐');
    assert.equal(layout.inside, true, '保存行横向溢出');
    assert.equal(layout.text, '已保存 Ctrl+Z');
    await shot(`settings-${width}.png`, width);
    await help('shortcut');
    const bounds = await evaluate(`(() => {
      const dialog = document.getElementById('settings-help-dialog');
      const rect = dialog.getBoundingClientRect();
      return { open: dialog.open, inside: rect.left >= 0 && rect.right <= ${width} && rect.top >= 0 && rect.bottom <= 580,
        text: document.getElementById('settings-help-content').textContent };
    })()`);
    assert.equal(bounds.open, true);
    assert.equal(bounds.inside, true, '说明弹窗超出插件尺寸');
    assert.match(bounds.text, /输入框与编辑区不触发.*地址栏.*chrome:\/\//);
    assert.equal(/冲突|无已知/.test(bounds.text), false, '帮助中仍包含冲突检测说明');
    if (width === 440) await shot('settings-help.png', width);
    await click('settings-help-done');
    await waitFor(() => evaluate("document.activeElement.dataset.settingsHelp === 'shortcut'"));
    pass(`${width}px 下保存提示靠右同排、说明弹窗不溢出且关闭后焦点返回问号`);
  }

  for (const topic of ['limits', 'width', 'clear', 'privacy', 'debug']) {
    await help(topic);
    const text = await evaluate("document.getElementById('settings-help-content').textContent");
    assert.ok(text.length > 30, `缺少 ${topic} 说明`);
    if (topic === 'limits') assert.match(text, /展示上限不会删除 Chrome 历史/);
    if (topic === 'privacy') assert.match(text, /只读查询/);
    await click('settings-help-close');
    await waitFor(() => evaluate("!document.getElementById('settings-help-dialog').open"));
  }
  pass('各项问号显示对应说明，普通模式明确历史只读与展示上限');

  const saved = await evaluate("chrome.storage.local.get('settings').then(data => data.settings.restoreShortcut)");
  await evaluate("document.getElementById('restore-shortcut').focus()");
  await key('x', 'KeyX', 88, 1);
  await waitFor(() => evaluate("document.getElementById('restore-shortcut').value === 'Alt+X'"), { label: '未保存组合录入完成' });
  await help('shortcut');
  // 弹窗打开时背景不可聚焦；Esc 仅关闭说明，不返回列表，也不清除未保存输入。
  await evaluate("document.getElementById('max-records').focus()");
  assert.equal(await evaluate("document.getElementById('settings-help-dialog').contains(document.activeElement)"), true);
  await key('Escape', 'Escape', 27);
  await waitFor(() => evaluate("!document.getElementById('settings-help-dialog').open"));
  assert.equal(await evaluate("document.getElementById('settings-view').hidden"), false);
  assert.equal(await evaluate("document.getElementById('restore-shortcut').value"), 'Alt+X');
  assert.equal(await evaluate("chrome.storage.local.get('settings').then(data => data.settings.restoreShortcut)"), saved);
  await help('shortcut');
  for (const type of ['mousePressed', 'mouseReleased']) {
    await browser.browser.send('Input.dispatchMouseEvent', { type, x: 4, y: 4, button: 'left', clickCount: 1 }, popup.sessionId);
  }
  await waitFor(() => evaluate("!document.getElementById('settings-help-dialog').open"));
  pass('说明弹窗隔离背景操作，Esc 和空白处可关闭，未保存快捷键保持不变');

  await evaluate("document.getElementById('restore-shortcut').focus()");
  await key('z', 'KeyZ', 90);
  await click('save-restore-shortcut');
  await waitFor(() => evaluate("!document.getElementById('shortcut-settings-error').hidden"));
  assert.equal(await evaluate("document.getElementById('shortcut-settings-status').hidden"), true);
  assert.match(await evaluate("document.getElementById('shortcut-settings-error').textContent"), /缺少修饰键/);
  pass('具体保存错误始终直接可见，不混入说明或显示成功提示');
  report.ok = true;
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
  console.error(error);
} finally {
  const dir = path.join(root, '.tmp', 'reports');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'settings-ui-report.json'), JSON.stringify(report, null, 2));
  if (browser && path.dirname(browser.profileDir) === path.join(root, '.tmp')) await browser.dispose();
}
