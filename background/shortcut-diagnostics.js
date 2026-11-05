import { MESSAGES, MODES } from '../shared/constants.js';
import { isRestorableUrl } from '../shared/urls.js';

/** 只返回状态和计数，不将网页地址、标题或记录内容带给诊断界面。 */
export async function inspectShortcutPage({ chromeApi, context, shortcut }) {
  const result = {
    shortcut,
    page: { state: 'no-tab', focus: null },
  };
  if (shortcut === null) return { ...result, page: { state: 'disabled', focus: null } };
  let tab;
  try {
    [tab] = await chromeApi.tabs.query({ windowId: context.windowId, active: true });
  } catch (error) {
    return { ...result, page: { state: 'unavailable', focus: null } };
  }
  if (!tab) return result;
  if (tab.windowId !== context.windowId || typeof tab.incognito !== 'boolean' ||
      (tab.incognito ? MODES.incognito : MODES.normal) !== context.mode) {
    return { ...result, page: { state: 'unavailable', focus: null } };
  }
  if (tab.url?.startsWith(chromeApi.runtime.getURL('popup/'))) {
    return { ...result, page: { state: 'popup', focus: null } };
  }
  const restricted = /^https:\/\/(chromewebstore\.google\.com(?:\/|$)|chrome\.google\.com\/webstore(?:\/|$))/.test(tab.url || '');
  if (!isRestorableUrl(tab.url) || restricted) return { ...result, page: { state: 'restricted', focus: null } };
  let timer;
  let phase = 'frame';
  let frame;
  const isCurrent = async () => {
    const [current, currentTab] = await Promise.all([
      chromeApi.webNavigation.getFrame({ tabId: tab.id, frameId: 0 }), chromeApi.tabs.get(tab.id),
    ]);
    return current?.documentId === frame?.documentId && current?.documentLifecycle === 'active' &&
      currentTab.windowId === context.windowId && currentTab.active === true && currentTab.incognito === tab.incognito;
  };
  try {
    frame = await chromeApi.webNavigation.getFrame({ tabId: tab.id, frameId: 0 });
    if (!frame?.documentId || frame.documentLifecycle !== 'active') {
      return { ...result, page: { state: 'unavailable', focus: null } };
    }
    phase = 'listener';
    const status = await Promise.race([
      chromeApi.tabs.sendMessage(tab.id, { type: MESSAGES.shortcutStatus }, { documentId: frame.documentId, frameId: 0 }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('status-timeout')), 1500); }),
    ]);
    phase = 'verify';
    if (!await isCurrent()) {
      return { ...result, page: { state: 'unavailable', focus: null } };
    }
    let state = 'missing';
    if (status?.version === 1 || status?.version === 2) {
      state = status.ready ? (status.shortcut === shortcut ? 'ready' : 'stale-binding')
        : status.phase === 'loading' ? 'loading' : 'failed';
    }
    const focus = ['body', 'editable', 'frame'].includes(status?.focus) ? status.focus : null;
    return { ...result, page: { state, focus } };
  } catch (error) {
    if (phase === 'listener') {
      try {
        if (await isCurrent()) return { ...result, page: { state: 'missing', focus: null } };
      } catch (verificationError) {}
    }
    return { ...result, page: { state: 'unavailable', focus: null } };
  } finally {
    clearTimeout(timer);
  }
}
