import { ERROR_CODES, MODES, VIEWS } from '../shared/constants.js';
import { normalizeShortcut } from '../shared/shortcut-keys.js';
import { isRestorableUrl } from '../shared/urls.js';
import { isTrustedSender } from './messenger.js';
import { openUrl } from './restore-service.js';

/** 只给内容脚本开放专用恢复信号，其他 RPC 仍仅允许扩展弹窗。 */
export function captureShortcutRequest(message, sender, chromeApi) {
  const shortcut = normalizeShortcut(message.shortcut);
  if (!shortcut || sender?.id !== chromeApi.runtime.id) return null;
  if (isTrustedSender(sender, chromeApi)) {
    return Number.isInteger(message.windowId) && message.windowId >= 0
      ? { kind: 'popup', windowId: message.windowId, shortcut }
      : null;
  }
  const tab = sender.tab;
  if (!tab || !Number.isInteger(tab.id) || tab.id < 0 || !Number.isInteger(tab.windowId) || tab.windowId < 0 ||
      typeof tab.incognito !== 'boolean' || !Number.isInteger(sender.frameId) || sender.frameId < 0 ||
      typeof sender.documentId !== 'string' || !sender.documentId || !isRestorableUrl(sender.url)) return null;
  return {
    kind: 'content', shortcut, tabId: tab.id, windowId: tab.windowId,
    mode: tab.incognito ? MODES.incognito : MODES.normal,
    frameId: sender.frameId, documentId: sender.documentId,
  };
}

/** 以当前 documentId 确认来源；同一文档的 SPA/hash 改址仍然有效。 */
export async function resolveShortcutContext(request, chromeApi) {
  try {
    if (request.kind === 'popup') {
      const win = await chromeApi.windows.get(request.windowId);
      if (!win || typeof win.incognito !== 'boolean') return null;
      return { windowId: win.id, mode: win.incognito ? MODES.incognito : MODES.normal };
    }
    const [tab, frame] = await Promise.all([
      chromeApi.tabs.get(request.tabId),
      chromeApi.webNavigation.getFrame({ tabId: request.tabId, frameId: request.frameId }),
    ]);
    const mode = tab.incognito ? MODES.incognito : MODES.normal;
    if (tab.windowId !== request.windowId || mode !== request.mode ||
        !frame || frame.documentId !== request.documentId || !isRestorableUrl(frame.url) ||
        frame.documentLifecycle !== 'active') return null;
    return { windowId: tab.windowId, mode };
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
