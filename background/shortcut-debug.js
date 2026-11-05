import { ERROR_CODES, MODES } from '../shared/constants.js';
import { createQueue } from '../shared/queue.js';
import { normalizeShortcut } from '../shared/shortcut-keys.js';

const KEY = 'debug.shortcutLog';
const MAX_ENTRIES = 200;
export const SHORTCUT_DEBUG_EVENTS = new Set([
  'debug-enabled', 'shortcut-saved', 'listener-ready',
  'matched', 'ignored-editable', 'ignored-repeat', 'shortcut-received', 'restore-result',
  'page-ready', 'page-injected', 'page-unavailable',
]);
const CODES = new Set([...Object.values(ERROR_CODES), 'invalid-shortcut',
  'ready', 'restored', 'missing', 'loading', 'failed', 'restricted', 'popup', 'disabled', 'unavailable', 'page-changed']);

function clean(entry) {
  if (!entry || !SHORTCUT_DEBUG_EVENTS.has(entry.event) || !Object.values(MODES).includes(entry.mode)) return null;
  return {
    at: Number.isFinite(entry.at) && entry.at > 0 ? entry.at : Date.now(),
    event: entry.event, mode: entry.mode,
    code: CODES.has(entry.code) ? entry.code : null,
    windowId: Number.isInteger(entry.windowId) ? entry.windowId : null,
    tabId: Number.isInteger(entry.tabId) ? entry.tabId : null,
    shortcut: normalizeShortcut(entry.shortcut) || null,
    sessionId: entry.mode === MODES.incognito && /^[A-Za-z0-9_.:-]{1,128}$/.test(entry.sessionId || '') ? entry.sessionId : null,
  };
}

/** 日志默认关闭，仅 session/内存保存白名单字段，不接受网址、标题或任意错误文本。 */
export function createShortcutDebug({ sessionArea }) {
  const queue = createQueue();
  let enabled = false;
  let entries = null;
  let loaded = false;
  let sessionId = null;
  let storageError = false;
  let dirty = false;
  async function load() {
    if (loaded) return true;
    try {
      const data = await sessionArea.get(KEY);
      const saved = (Array.isArray(data[KEY]) ? data[KEY] : []).map(clean).filter(Boolean);
      entries = [...saved, ...(entries || [])].sort((a, b) => a.at - b.at).slice(-MAX_ENTRIES);
      loaded = true;
      if (!dirty) storageError = false;
      return true;
    } catch (error) { entries ||= []; storageError = true; return false; }
  }
  async function persist() {
    // 未读到已有日志时只暂存，恢复读取后合并，不能用空数组覆盖未知数据。
    if (!loaded) { storageError = true; dirty = true; return; }
    try { await sessionArea.set({ [KEY]: entries }); storageError = false; dirty = false; }
    catch (error) { storageError = true; dirty = true; }
  }
  return {
    setEnabled(value) { enabled = value === true; },
    isEnabled: () => enabled,
    syncSession(context) {
      return queue(async () => {
        await load();
        sessionId = context?.active ? context.sessionId : null;
        const kept = entries.filter((entry) => entry.mode !== MODES.incognito || (sessionId && entry.sessionId === sessionId));
        if (kept.length !== entries.length || dirty) { entries = kept; await persist(); }
      });
    },
    add(raw) {
      return queue(async () => {
        if (!enabled) return;
        await load();
        const entry = clean(raw);
        if (!entry || (entry.mode === MODES.incognito && (!sessionId || entry.sessionId !== sessionId))) return;
        entries.push(entry);
        entries = entries.slice(-MAX_ENTRIES);
        await persist();
      });
    },
    read(mode) {
      return queue(async () => {
        await load();
        const visible = entries.filter((entry) => entry.mode === mode && (mode !== MODES.incognito || entry.sessionId === sessionId));
        return { enabled, storageError, entries: visible.map(({ sessionId: ignored, ...entry }) => ({ ...entry })) };
      });
    },
    clear(mode) {
      return queue(async () => {
        if (!await load()) return { storageError: true };
        entries = entries.filter((entry) => entry.mode !== mode);
        await persist();
        return { storageError };
      });
    },
  };
}
