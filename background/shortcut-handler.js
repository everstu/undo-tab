import { ERROR_CODES, MODES, VIEWS } from '../shared/constants.js';
import { openUrl } from './restore-service.js';

/** 在命令入口固定窗口；排队期间切换焦点不能把恢复送进另一模式。 */
export async function captureCommandContext(tab, chromeApi) {
  try {
    // onCommand 的 tab 可省略；尽早查询真正聚焦的窗口，不在队列执行时重新猜测。
    const source = tab === undefined ? await chromeApi.windows.getLastFocused({ populate: false }) : tab;
    if (!source || (tab === undefined && source.focused !== true)) return null;
    const windowId = tab === undefined ? source.id : source.windowId;
    if (!Number.isInteger(windowId) || windowId < 0 || typeof source.incognito !== 'boolean') return null;
    return { windowId, mode: source.incognito ? MODES.incognito : MODES.normal };
  } catch (error) {
    return null;
  }
}

/** 查询、打开、删除须由 worker 的同一个串行任务执行，连续按键才能逐条消费。 */
export async function restoreRecentTab({ context, capturedSession, chromeApi, normalStore, incognitoSession }) {
  if (!context) return { ok: false, code: ERROR_CODES.contextLost };
  let win;
  try {
    win = await chromeApi.windows.get(context.windowId);
  } catch (error) {
    return { ok: false, code: ERROR_CODES.contextLost };
  }
  if (!win || win.id !== context.windowId || typeof win.incognito !== 'boolean') {
    return { ok: false, code: ERROR_CODES.contextLost };
  }
  const mode = win.incognito ? MODES.incognito : MODES.normal;
  if (mode !== context.mode) return { ok: false, code: ERROR_CODES.contextLost };

  let entry;
  if (mode === MODES.incognito) {
    const info = await incognitoSession.getInfo();
    if (!info.active || !info.windows.includes(win.id) ||
        (capturedSession?.active && capturedSession.sessionId !== info.sessionId)) {
      return { ok: false, code: ERROR_CODES.sessionEnded };
    }
    const recent = await incognitoSession.query(VIEWS.recent, '');
    entry = recent.entries[0];
  } else {
    entry = (await normalStore.getEntries())[0];
  }
  if (!entry) return { ok: false, code: ERROR_CODES.entryNotFound };

  const result = await openUrl({
    url: entry.url,
    mode,
    preferredWindowId: win.id,
    chromeApi,
    incognitoSession,
  });
  if (!result.ok) return result;

  const removed = mode === MODES.incognito
    ? await incognitoSession.deleteEntry(VIEWS.recent, entry.id)
    : await normalStore.deleteEntry(entry.id);
  return { ...result, removed: removed.removed };
}
