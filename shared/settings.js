import { DEFAULT_SETTINGS, LIMITS, MODES, SCHEMA_VERSION, VIEWS } from './constants.js';
import { describeShortcutError, normalizeShortcut, validateShortcut } from './shortcut-keys.js';

const INTEGER_PATTERN = /^-?\d+$/;

/**
 * 把输入解析为整数；空值、小数、非法字符返回 null。
 * 接受数字或字符串（用于 input[type=number].value）。
 * 超出安全整数的数字串按符号返回 ±Infinity，交给范围收紧处理。
 */
export function parseIntegerInput(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!INTEGER_PATTERN.test(trimmed)) return null;
    const parsed = Number(trimmed);
    if (Number.isSafeInteger(parsed)) return parsed;
    return trimmed.startsWith('-') ? -Infinity : Infinity;
  }
  return null;
}

/**
 * 校验整数设置。空值、小数、非数字拒绝；越界整数收紧到边界并标记 clamped（'min' | 'max'），
 * 调用方据此提示“已按边界值保存”。
 */
function validateIntegerField(field, value) {
  const limits = LIMITS[field];
  if (value === undefined || value === null) return { ok: false, reason: 'empty' };
  if (typeof value === 'string' && value.trim() === '') return { ok: false, reason: 'empty' };
  const parsed = parseIntegerInput(value);
  if (parsed === null) return { ok: false, reason: 'not-integer' };
  if (parsed < limits.min) return { ok: true, value: limits.min, clamped: 'min' };
  if (parsed > limits.max) return { ok: true, value: limits.max, clamped: 'max' };
  return { ok: true, value: parsed };
}

export function validateMaxRecords(value) {
  return validateIntegerField('maxRecords', value);
}

export function validatePopupWidth(value) {
  return validateIntegerField('popupWidth', value);
}

/**
 * 读取已保存的条数。1–9（旧规则 1–10000 下合法）与超过上限的值收紧到当前范围；
 * 0、负数、非整数从未合法，视为损坏，交给旧值/默认值回退，
 * 避免 worker 初始化时据此把集合裁剪到最小值。用户输入仍按 validateMaxRecords 收紧。
 */
function validateStoredMaxRecords(value) {
  const parsed = parseIntegerInput(value);
  if (parsed === null || parsed < 1) return { ok: false, reason: 'invalid-stored' };
  return validateMaxRecords(parsed);
}

function normalizeMaxRecords(raw, legacyValue) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const current = validateStoredMaxRecords(source.maxRecords);
  if (current.ok) return current.value;
  const legacy = validateStoredMaxRecords(legacyValue);
  return legacy.ok ? legacy.value : DEFAULT_SETTINGS.normal.maxRecords;
}

function normalizeIncognito(raw, legacyValue) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const fallback = normalizeMaxRecords(source, legacyValue);
  const recent = validateStoredMaxRecords(source.recentMaxRecords);
  const history = validateStoredMaxRecords(source.historyMaxRecords);
  return {
    recentMaxRecords: recent.ok ? recent.value : fallback,
    historyMaxRecords: history.ok ? history.value : fallback,
  };
}

/**
 * 规范化为 schema 2 设置。旧版顶层 maxRecords 同时作为两种模式的初始值，
 * 旧普通/无痕 maxRecords 分别作为最近关闭与历史上限的初始值。
 * 已保存的越界正整数收紧到当前范围；0、负数、非整数视为损坏，回退到旧值或默认值 100。
 */
export function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const popupWidth = validatePopupWidth(source.popupWidth);
  const normalMax = normalizeMaxRecords(source.normal, source.maxRecords);
  const normalHistory = validateStoredMaxRecords(source.normal?.historyMaxRecords);
  const shortcut = normalizeShortcut(source.restoreShortcut);
  return {
    schemaVersion: SCHEMA_VERSION,
    popupWidth: popupWidth.ok ? popupWidth.value : DEFAULT_SETTINGS.popupWidth,
    restoreShortcut: shortcut === undefined ? DEFAULT_SETTINGS.restoreShortcut : shortcut,
    debugEnabled: source.debugEnabled === true,
    normal: { maxRecords: normalMax, historyMaxRecords: normalHistory.ok ? normalHistory.value : normalMax },
    incognito: normalizeIncognito(source.incognito, source.maxRecords),
  };
}

export function settingsEqual(a, b) {
  if (!a || !b) return false;
  return (
    a.schemaVersion === b.schemaVersion &&
    a.popupWidth === b.popupWidth &&
    a.restoreShortcut === b.restoreShortcut &&
    a.debugEnabled === b.debugEnabled &&
    a.normal?.maxRecords === b.normal?.maxRecords &&
    a.normal?.historyMaxRecords === b.normal?.historyMaxRecords &&
    a.incognito?.recentMaxRecords === b.incognito?.recentMaxRecords &&
    a.incognito?.historyMaxRecords === b.incognito?.historyMaxRecords
  );
}

/**
 * 合并设置补丁：
 *   { popupWidth?, normal?: { maxRecords?, historyMaxRecords? }, incognito?: { recentMaxRecords?, historyMaxRecords? } }
 * 非法字段保留原值并返回错误；单独修改一个模式不会覆盖另一个模式。
 */
export function mergeSettings(current, patch) {
  const base = normalizeSettings(current);
  const next = {
    schemaVersion: SCHEMA_VERSION,
    popupWidth: base.popupWidth,
    restoreShortcut: base.restoreShortcut,
    debugEnabled: base.debugEnabled,
    normal: { ...base.normal },
    incognito: { ...base.incognito },
  };
  const errors = [];

  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { settings: next, errors: [{ field: 'patch', reason: 'invalid' }], changed: false };
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'popupWidth')) {
    const result = validatePopupWidth(patch.popupWidth);
    if (result.ok) next.popupWidth = result.value;
    else errors.push({ field: 'popupWidth', reason: result.reason });
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'restoreShortcut')) {
    const shortcut = validateShortcut(patch.restoreShortcut);
    if (shortcut.ok) next.restoreShortcut = shortcut.value;
    else errors.push({ field: 'restoreShortcut', reason: shortcut.reason });
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'debugEnabled')) {
    if (typeof patch.debugEnabled === 'boolean') next.debugEnabled = patch.debugEnabled;
    else errors.push({ field: 'debugEnabled', reason: 'invalid-boolean' });
  }

  for (const mode of [MODES.normal, MODES.incognito]) {
    const modePatch = patch[mode];
    if (!modePatch || typeof modePatch !== 'object' || Array.isArray(modePatch)) continue;
    const fields = mode === MODES.normal ? ['maxRecords', 'historyMaxRecords'] : ['recentMaxRecords', 'historyMaxRecords'];
    for (const field of fields) {
      if (!Object.prototype.hasOwnProperty.call(modePatch, field)) continue;
      const result = validateMaxRecords(modePatch[field]);
      if (result.ok) next[mode][field] = result.value;
      else errors.push({ field: `${mode}.${field}`, reason: result.reason });
    }
  }

  return { settings: next, errors, changed: !settingsEqual(base, next) };
}

export function modeMaxRecords(settings, mode, view = VIEWS.recent) {
  const normalized = normalizeSettings(settings);
  if (mode !== MODES.incognito) {
    return view === VIEWS.history ? normalized.normal.historyMaxRecords : normalized.normal.maxRecords;
  }
  return view === VIEWS.history
    ? normalized.incognito.historyMaxRecords
    : normalized.incognito.recentMaxRecords;
}

/**
 * 越界输入被收紧时的提示。pending 为 true 表示尚未保存（用于确认框）。
 */
export function describeClampNotice(field, clamped, { pending = false } = {}) {
  const isWidth = field === 'popupWidth';
  const limits = LIMITS[isWidth ? 'popupWidth' : 'maxRecords'];
  const bound = clamped === 'min' ? limits.min : limits.max;
  const word = clamped === 'min' ? '最小' : '最大';
  const verb = pending ? '将按' : '已按';
  return isWidth
    ? `弹窗宽度${word}为 ${bound}px，${verb} ${bound}px 保存`
    : `记录条数${word}为 ${bound}，${verb} ${bound} 条保存`;
}

/** 供界面显示的中文错误文案。 */
export function describeFieldError(field, reason) {
  if (field === 'debugEnabled') return '调试日志开关格式不正确，请重新操作';
  if (field === 'restoreShortcut') return describeShortcutError(reason);
  if (['popupWidth', 'normal.maxRecords', 'normal.historyMaxRecords', 'incognito.maxRecords', 'incognito.recentMaxRecords', 'incognito.historyMaxRecords'].includes(field)) {
    const isWidth = field === 'popupWidth';
    const limits = LIMITS[isWidth ? 'popupWidth' : 'maxRecords'];
    const range = `${limits.min}–${limits.max}`;
    if (isWidth) {
      if (reason === 'empty') return `请输入弹窗宽度（${range} 之间的整数）`;
      if (reason === 'not-integer') return '弹窗宽度必须是整数';
      return `弹窗宽度需在 ${range}px 之间`;
    }
    if (reason === 'empty') return `请输入记录条数（${range} 之间的整数）`;
    if (reason === 'not-integer') return '记录条数必须是整数';
    return `记录条数需在 ${range} 之间`;
  }
  return '设置参数无效';
}
