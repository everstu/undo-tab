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
  const binding = await evaluate("chrome.commands.getAll().then(items => items.find(item => item.name === 'restore-recent-tab')?.shortcut)");
  assert.equal(typeof binding, 'string');

  for (const width of [360, 440, 800]) {
    await evaluate(`(() => {
      const input = document.getElementById('popup-width');
      input.value = '${width}';
      document.getElementById('save-popup-width').click();
    })()`);
    await waitFor(() => evaluate(`document.body.getBoundingClientRect().width === ${width}`));
    await evaluate("document.querySelector('.settings-body').scrollTop = 0");
    await click('refresh-shortcut');
    await waitFor(() => evaluate(`document.getElementById('restore-shortcut').textContent === ${JSON.stringify(binding || '未设置')}`));
    const layout = await evaluate(`(() => {
      const value = document.getElementById('restore-shortcut').getBoundingClientRect();
      const button = document.getElementById('open-shortcut-settings').getBoundingClientRect();
      const label = document.querySelector('label[for="restore-shortcut"]').getBoundingClientRect();
      return { right: value.left > label.right, aligned: Math.abs((value.top + value.bottom) / 2 - (label.top + label.bottom) / 2) < 2,
        inside: value.right <= ${width} && button.right <= ${width} && document.body.scrollWidth <= ${width} };
    })()`);
    assert.equal(layout.right, true, '快捷键未位于标签右侧');
    assert.equal(layout.aligned, true, '快捷键未与标签对齐');
    assert.equal(layout.inside, true, '快捷键与设置按钮横向溢出');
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
    assert.match(bounds.text, /Chrome 直接处理.*地址栏.*输入框时也会执行/);
    assert.match(bounds.text, /旧版.*不会自动.*重新设置/);
    if (width === 440) await shot('settings-help.png', width);
    await click('settings-help-done');
    await waitFor(() => evaluate("document.activeElement.dataset.settingsHelp === 'shortcut'"));
    pass(`${width}px 下原生绑定与设置入口不溢出、说明关闭后焦点返回问号`);
  }

  for (const topic of ['limits', 'width', 'clear', 'privacy']) {
    await help(topic);
    const text = await evaluate("document.getElementById('settings-help-content').textContent");
    assert.ok(text.length > 30, `缺少 ${topic} 说明`);
    if (topic === 'limits') assert.match(text, /展示上限不会删除 Chrome 历史/);
    if (topic === 'privacy') assert.match(text, /只读查询/);
    await click('settings-help-close');
    await waitFor(() => evaluate("!document.getElementById('settings-help-dialog').open"));
  }
  pass('各项问号显示对应说明，普通模式明确历史只读与展示上限');

  await evaluate("document.getElementById('max-records').value = '321'");
  await help('shortcut');
  // 弹窗打开时背景不可聚焦；Esc 仅关闭说明，不返回列表，也不清除条数草稿。
  await evaluate("document.getElementById('max-records').focus()");
  assert.equal(await evaluate("document.getElementById('settings-help-dialog').contains(document.activeElement)"), true);
  await key('Escape', 'Escape', 27);
  await waitFor(() => evaluate("!document.getElementById('settings-help-dialog').open"));
  assert.equal(await evaluate("document.getElementById('settings-view').hidden"), false);
  assert.equal(await evaluate("document.getElementById('max-records').value"), '321');
  await help('shortcut');
  for (const type of ['mousePressed', 'mouseReleased']) {
    await browser.browser.send('Input.dispatchMouseEvent', { type, x: 4, y: 4, button: 'left', clickCount: 1 }, popup.sessionId);
  }
  await waitFor(() => evaluate("!document.getElementById('settings-help-dialog').open"));
  pass('说明弹窗隔离背景操作，Esc 和空白处可关闭，条数草稿保持不变');

  await evaluate("chrome.commands.getAll = async () => { throw new Error('read failed'); }");
  await click('refresh-shortcut');
  await waitFor(() => evaluate("!document.getElementById('shortcut-settings-error').hidden"));
  assert.equal(await evaluate("document.getElementById('restore-shortcut').textContent"), '读取失败');
  assert.match(await evaluate("document.getElementById('shortcut-settings-error').textContent"), /无法读取 Chrome 快捷键/);
  pass('快捷键读取错误直接可见，不误显示为未设置');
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
