export const DEFAULT_RESTORE_SHORTCUT = 'Alt+Shift+Z';

const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Meta'];
const EXTRA_KEYS = new Set([
  'Space', 'Enter', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
]);

function keyLabel(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-2])$/.test(code) || EXTRA_KEYS.has(code)) return code;
  return null;
}

export function validateShortcut(value) {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, reason: 'invalid-format' };
  if (!value.trim()) return { ok: false, reason: 'empty' };
  const parts = value.split('+').map((part) => part.trim());
  const modifier = (part) => MODIFIERS.find((mod) => mod.toLowerCase() === part.toLowerCase());
  const modifiers = parts.map(modifier).filter(Boolean);
  const primaryKeys = parts.filter((part) => !modifier(part));
  if (primaryKeys.length === 0) return { ok: false, reason: 'missing-key' };
  if (modifiers.length === 0) return { ok: false, reason: 'missing-modifier' };
  if (modifiers.length > 2) return { ok: false, reason: 'too-many-modifiers' };
  if (new Set(modifiers).size !== modifiers.length) return { ok: false, reason: 'duplicate-modifier' };
  if (primaryKeys.length > 1) return { ok: false, reason: 'multiple-keys' };
  const rawKey = parts.at(-1);
  if (rawKey !== primaryKeys[0]) return { ok: false, reason: 'invalid-format' };
  const key = /^[a-z0-9]$/i.test(rawKey) ? rawKey.toUpperCase()
    : [...EXTRA_KEYS, ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`)]
      .find((item) => item.toLowerCase() === rawKey.toLowerCase());
  if (!key) return { ok: false, reason: 'unsupported-key' };
  return { ok: true, value: [...MODIFIERS.filter((mod) => modifiers.includes(mod)), key].join('+') };
}

export function describeShortcutError(reason) {
  const messages = {
    empty: '尚未录入快捷键，请点击输入框并按下组合键。',
    'missing-key': '还缺少主键，请继续按下一个字母、数字、F1–F12 或导航键。',
    'missing-modifier': '缺少修饰键，请同时按住 Ctrl、Alt、Shift 或 Meta 中的至少一个。',
    'too-many-modifiers': '最多支持三个按键：一个主键搭配一到两个修饰键。',
    'duplicate-modifier': '同一修饰键不能重复，请重新录入。',
    'multiple-keys': '只能包含一个主键，请松开字母、数字等按键后重新录入。',
    'unsupported-key': '这个主键暂不支持，请使用字母、数字、F1–F12 或导航键。',
    composing: '输入法正在组合输入，请结束组合输入后重新录入快捷键。',
    altgraph: 'AltGr 用于输入特殊字符，请使用左侧 Ctrl、Alt 等修饰键录入快捷键。',
  };
  return messages[reason] || '快捷键格式有误，请点击输入框重新录入两键或三键组合。';
}

/** null 表示停用；undefined 表示无效。 */
export function normalizeShortcut(value) {
  const result = validateShortcut(value);
  return result.ok ? result.value : undefined;
}

function eventModifiers(event) {
  return [
    ...(event.ctrlKey ? ['Ctrl'] : []), ...(event.altKey ? ['Alt'] : []),
    ...(event.shiftKey ? ['Shift'] : []), ...(event.metaKey ? ['Meta'] : []),
  ];
}

export function shortcutFromEvent(event) {
  if (event.isComposing || event.getModifierState?.('AltGraph')) return undefined;
  const key = keyLabel(event.code || '');
  if (!key) return undefined;
  return normalizeShortcut([...eventModifiers(event), key].join('+'));
}

/** 录入时实时展示修饰键与仍按住的主键；松手后保留最后录入的组合。 */
export function createShortcutRecorder() {
  const heldKeys = new Map();
  return {
    keyDown(event) {
      const code = event.code || event.key;
      if (!/^(Control|Alt|Shift|Meta)(Left|Right)?$/.test(code)) {
        heldKeys.set(code, keyLabel(code) || event.key || code || '未知键');
      }
      const display = [...eventModifiers(event), ...heldKeys.values()].join('+');
      const validation = event.isComposing ? { ok: false, reason: 'composing' }
        : event.getModifierState?.('AltGraph') ? { ok: false, reason: 'altgraph' }
          : validateShortcut(display);
      return { ...validation, display };
    },
    keyUp(event) { heldKeys.delete(event.code || event.key); },
    reset() { heldKeys.clear(); },
  };
}

export function shortcutMatches(shortcut, event) {
  return typeof shortcut === 'string' && shortcutFromEvent(event) === shortcut;
}
