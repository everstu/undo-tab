import test from 'node:test';
import assert from 'node:assert/strict';
import { createShortcutRecorder, describeShortcutError, normalizeShortcut, shortcutFromEvent, shortcutMatches, validateShortcut } from '../shared/shortcut-keys.js';
import { installShortcutListener } from '../shared/shortcut-listener.js';

function event(extra = {}) {
  return {
    code: 'KeyZ', key: 'z', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false,
    isTrusted: true, repeat: false, isComposing: false,
    target: { tagName: 'BODY' },
    preventDefault() { this.prevented = true; }, stopImmediatePropagation() {}, ...extra,
  };
}

test('录入两键与三键组合，修饰键顺序和大小写规范化', () => {
  assert.equal(normalizeShortcut('alt+z'), 'Alt+Z');
  assert.equal(normalizeShortcut('Shift+ctrl+z'), 'Ctrl+Shift+Z');
  assert.equal(normalizeShortcut('Alt+Ctrl+Z'), 'Ctrl+Alt+Z');
  assert.equal(normalizeShortcut('Meta+1'), 'Meta+1');
  assert.equal(normalizeShortcut('Shift+F2'), 'Shift+F2');
  assert.equal(shortcutFromEvent(event({ ctrlKey: true })), 'Ctrl+Alt+Z');
  assert.equal(shortcutFromEvent(event({ altKey: false, ctrlKey: true, shiftKey: true })), 'Ctrl+Shift+Z');
});

test('拒绝单键、纯修饰键、四键、重复修饰键和无效主键，null 专用于停用', () => {
  for (const value of ['', 'Z', 'Ctrl+Alt', 'Ctrl+Alt+Shift+Z', 'Ctrl+Ctrl+Z', 'Ctrl+Unknown', {}, 2]) {
    assert.equal(normalizeShortcut(value), undefined);
  }
  assert.equal(normalizeShortcut(null), null);
  assert.equal(shortcutMatches(null, event()), false);
  assert.equal(shortcutMatches('Alt+Z', event({ ctrlKey: true })), false);
});

test('按物理键码匹配，不把输入法合成或 AltGr 当作恢复操作', () => {
  assert.equal(shortcutMatches('Alt+Z', event({ key: 'я' })), true);
  assert.equal(shortcutFromEvent(event({ isComposing: true })), undefined);
  assert.equal(shortcutFromEvent(event({ getModifierState: () => true })), undefined);
});

test('网页监听只响应真实匹配事件，长按/模拟事件/输入控件均不触发', async () => {
  let listener;
  let shortcut = 'Alt+Z';
  const fired = [];
  const target = { addEventListener(type, handler) { listener = handler; }, removeEventListener() {} };
  installShortcutListener({ target, getShortcut: () => shortcut, onTrigger: (value) => fired.push(value) });
  const real = event();
  listener(real);
  assert.equal(real.prevented, true);
  listener(event({ repeat: true }));
  listener(event({ isTrusted: false }));
  listener(event({ target: { tagName: 'INPUT' } }));
  listener(event({ composedPath: () => [{ isContentEditable: true }, target] }));
  listener(event({ ctrlKey: true }));
  await Promise.resolve();
  assert.deepEqual(fired, ['Alt+Z']);
  shortcut = 'Ctrl+Alt+Z';
  listener(event());
  listener(event({ ctrlKey: true }));
  await Promise.resolve();
  assert.deepEqual(fired, ['Alt+Z', 'Ctrl+Alt+Z']);
  shortcut = null;
  listener(event({ ctrlKey: true }));
  assert.equal(fired.length, 2);
});

test('无效快捷键返回具体原因：缺主键、缺修饰键、键太多、多个主键或不支持的键', () => {
  for (const [value, reason, text] of [
    ['', 'empty', /尚未录入/], ['Ctrl', 'missing-key', /缺少主键/],
    ['Z', 'missing-modifier', /缺少修饰键/], ['Ctrl+Alt+Shift+Z', 'too-many-modifiers', /最多支持三个/],
    ['Ctrl+Z+X', 'multiple-keys', /一个主键/], ['Ctrl+Ctrl+Z', 'duplicate-modifier', /不能重复/],
    ['Ctrl+Unknown', 'unsupported-key', /主键暂不支持/],
  ]) {
    const result = validateShortcut(value);
    assert.equal(result.ok, false);
    assert.equal(result.reason, reason);
    assert.match(describeShortcutError(result.reason), text);
  }
  assert.deepEqual(validateShortcut('Ctrl+Z'), { ok: true, value: 'Ctrl+Z' });
});

test('录入时 Ctrl → Ctrl+Alt → Ctrl+Alt+Z 实时显示，按键释放后可开始新组合', () => {
  const recorder = createShortcutRecorder();
  const control = event({ code: 'ControlLeft', key: 'Control', ctrlKey: true, altKey: false });
  assert.deepEqual(recorder.keyDown(control), { ok: false, reason: 'missing-key', display: 'Ctrl' });
  const alt = event({ code: 'AltLeft', key: 'Alt', ctrlKey: true });
  assert.equal(recorder.keyDown(alt).display, 'Ctrl+Alt');
  const z = event({ ctrlKey: true });
  assert.deepEqual(recorder.keyDown(z), { ok: true, value: 'Ctrl+Alt+Z', display: 'Ctrl+Alt+Z' });
  recorder.keyUp(z);
  recorder.keyUp(alt);
  recorder.keyUp(control);
  assert.equal(recorder.keyDown(event({ code: 'AltLeft', key: 'Alt' })).display, 'Alt');
  assert.equal(recorder.keyDown(event({ code: 'KeyX', key: 'x' })).value, 'Alt+X');
});

test('先按主键再补修饰键也更新预览，多个主键会报错，取消或失焦可重置', () => {
  const recorder = createShortcutRecorder();
  assert.equal(recorder.keyDown(event({ altKey: false })).reason, 'missing-modifier');
  assert.equal(recorder.keyDown(event({ code: 'ControlLeft', key: 'Control', ctrlKey: true, altKey: false })).value, 'Ctrl+Z');
  const extra = recorder.keyDown(event({ code: 'KeyX', key: 'x', ctrlKey: true, altKey: false }));
  assert.equal(extra.display, 'Ctrl+Z+X');
  assert.equal(extra.reason, 'multiple-keys');
  recorder.reset();
  assert.equal(recorder.keyDown(event({ ctrlKey: true, altKey: false })).value, 'Ctrl+Z');
});
