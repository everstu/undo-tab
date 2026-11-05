import { MESSAGES, MODES } from '../shared/constants.js';
import { isRestorableUrl } from '../shared/urls.js';

/** 为已打开/重新激活的网页补上监听，不刷新页面、不操作浏览记录。 */
export function createShortcutRuntime({ chromeApi, getSettings, getSession, debugLog }) {
  const pending = new Map();
  const eligible = (url) => isRestorableUrl(url) &&
    !/^https:\/\/(chromewebstore\.google\.com(?:\/|$)|chrome\.google\.com\/webstore(?:\/|$))/.test(url);
  async function activate(candidate) {
    if (!candidate || !candidate.active || !eligible(candidate.url)) return { state: 'restricted' };
    const mode = candidate.incognito ? MODES.incognito : MODES.normal;
    const session = getSession();
    if (mode === MODES.incognito && (!session?.active || !session.windows.includes(candidate.windowId))) return { state: 'unavailable' };
    const settings = await getSettings();
    const event = (name, code) => debugLog?.add({ event: name, code, mode, windowId: candidate.windowId,
      tabId: candidate.id, sessionId: session?.sessionId, shortcut: settings.restoreShortcut });
    if (!settings.restoreShortcut) return { state: 'disabled' };
    let frame;
    try { frame = await chromeApi.webNavigation.getFrame({ tabId: candidate.id, frameId: 0 }); }
    catch (error) { return { state: 'unavailable' }; }
    if (!frame?.documentId || frame.documentLifecycle !== 'active') return { state: 'unavailable' };
    const isCurrent = async () => {
      const [tab, current] = await Promise.all([
        chromeApi.tabs.get(candidate.id), chromeApi.webNavigation.getFrame({ tabId: candidate.id, frameId: 0 }),
      ]);
      return tab.active && tab.windowId === candidate.windowId && tab.incognito === candidate.incognito &&
        current?.documentId === frame.documentId && current.documentLifecycle === 'active';
    };
    let timer;
    const deadline = Date.now() + 1200;
    const status = async () => {
      try {
        return await Promise.race([
          chromeApi.tabs.sendMessage(candidate.id, { type: MESSAGES.shortcutStatus }, { frameId: 0, documentId: frame.documentId }),
          new Promise((resolve) => { timer = setTimeout(() => resolve(null), Math.max(1, Math.min(200, deadline - Date.now()))); }),
        ]);
      } catch (error) { return null; }
      finally { clearTimeout(timer); }
    };
    try {
      let current = await status();
      if (!await isCurrent()) return { state: 'page-changed' };
      if (current?.version === 2 && current.ready && current.shortcut === settings.restoreShortcut) return { state: 'ready' };
      if (!chromeApi.scripting?.executeScript) return { state: 'unavailable' };
      await chromeApi.scripting.executeScript({ target: { tabId: candidate.id, frameIds: [0] }, files: ['content/shortcut.js'] });
      // 旧页面中已有的子框架不会因扩展启用而自动获得静态内容脚本。
      // 分别注入，单个子框架无网站权限时不能影响主页面。
      try {
        const frames = await chromeApi.webNavigation.getAllFrames({ tabId: candidate.id });
        await Promise.allSettled((frames || []).filter((child) => child.frameId > 0 && eligible(child.url) &&
          (!child.documentLifecycle || child.documentLifecycle === 'active')).map((child) =>
          chromeApi.scripting.executeScript({ target: { tabId: candidate.id, frameIds: [child.frameId] }, files: ['content/shortcut.js'] })));
      } catch (error) {}
      await event('page-injected', null);
      for (let attempt = 0; attempt < 10 && Date.now() < deadline; attempt += 1) {
        current = await status();
        if (!await isCurrent()) return { state: 'page-changed' };
        if (current?.version === 2 && current.ready && current.shortcut === settings.restoreShortcut) {
          await event('page-ready', 'ready');
          return { state: 'ready' };
        }
        if (current?.phase === 'failed') break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } catch (error) {}
    await event('page-unavailable', 'failed');
    return { state: 'failed' };
  }
  function activateTab(candidate) {
    const id = candidate?.id;
    const previous = pending.get(id) || Promise.resolve();
    const task = previous.catch(() => {}).then(() => activate(candidate)).finally(() => {
      if (pending.get(id) === task) pending.delete(id);
    });
    pending.set(id, task);
    return task;
  }
  return {
    activateTab,
    async whenIdle() {
      while (pending.size) await Promise.allSettled([...pending.values()]);
    },
    async activateWindow(context) {
      const [tab] = await chromeApi.tabs.query({ windowId: context.windowId, active: true });
      if (!tab || (tab.incognito ? MODES.incognito : MODES.normal) !== context.mode) return { state: 'unavailable' };
      return activateTab(tab);
    },
    async activateOpenTabs() {
      const tabs = await chromeApi.tabs.query({ active: true });
      await Promise.allSettled(tabs.map(activateTab));
    },
  };
}
