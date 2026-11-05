import { shortcutMatches } from './shortcut-keys.js';

/** 只处理真实按键，不读取输入内容；编辑控件、输入法合成和长按重复均不触发。 */
export function installShortcutListener({ target, getShortcut, onTrigger, shouldIgnore = () => false,
  isAvailable = () => true, onEvent = () => {} }) {
  const report = (name) => Promise.resolve().then(() => onEvent(name)).catch(() => {});
  const listener = (event) => {
    const shortcut = getShortcut();
    if (!isAvailable() || !event.isTrusted || shouldIgnore() || !shortcutMatches(shortcut, event)) return;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    if (path.some((node) => node?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(node?.tagName || ''))) {
      report('ignored-editable');
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) { report('ignored-repeat'); return; }
    report('matched');
    Promise.resolve().then(() => onTrigger(shortcut)).catch(() => {});
  };
  target.addEventListener('keydown', listener, true);
  return () => target.removeEventListener('keydown', listener, true);
}
