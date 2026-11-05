// 内容脚本只读取快捷键偏好，并发送恢复信号；诊断只返回状态，不读取输入内容。
(() => {
  try { globalThis.__undoTabShortcutController?.dispose(); } catch (error) {}
  const status = { version: 2, ready: false, phase: 'loading', shortcut: null };
  let disposed = false;
  let removeListener = null;
  let storageListener = null;
  let debugEnabled = false;
  const report = (event) => {
    if (!debugEnabled || disposed || !status.shortcut) return;
    chrome.runtime.sendMessage({ type: 'undoTab:debugShortcutEvent', event, shortcut: status.shortcut }).catch(() => {});
  };
  const messageListener = (message, sender, sendResponse) => {
    if (message?.type !== 'undoTab:shortcutStatus' || sender?.id !== chrome.runtime.id) return false;
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    const focus = element?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(element?.tagName || '')
      ? 'editable' : /^(IFRAME|FRAME)$/.test(element?.tagName || '') ? 'frame' : 'body';
    sendResponse({ ...status, focus });
    return false;
  };
  chrome.runtime.onMessage.addListener(messageListener);
  const controller = {
    dispose() {
      disposed = true;
      removeListener?.();
      try { chrome.runtime.onMessage.removeListener(messageListener); } catch (error) {}
      if (storageListener) {
        try { chrome.storage.onChanged.removeListener(storageListener); } catch (error) {}
      }
    },
  };
  globalThis.__undoTabShortcutController = controller;
  (async () => {
    const [{ DEFAULT_RESTORE_SHORTCUT, normalizeShortcut }, { installShortcutListener }] = await Promise.all([
      import(chrome.runtime.getURL('shared/shortcut-keys.js')),
      import(chrome.runtime.getURL('shared/shortcut-listener.js')),
    ]);
    if (disposed) return;
    let settingsVersion = 0;
    let installed = false;
    const apply = (settings) => {
      if (disposed) return;
      const value = normalizeShortcut(settings?.restoreShortcut);
      status.shortcut = value === undefined ? DEFAULT_RESTORE_SHORTCUT : value;
      const debugStarted = !debugEnabled && settings?.debugEnabled === true;
      debugEnabled = settings?.debugEnabled === true;
      if (!installed) {
        removeListener = installShortcutListener({
          target: window,
          getShortcut: () => status.shortcut,
          isAvailable: () => {
            try { return !disposed && Boolean(chrome.runtime.id); }
            catch (error) { return false; }
          },
          onEvent: report,
          onTrigger: (binding) => chrome.runtime.sendMessage({ type: 'undoTab:restoreShortcut', shortcut: binding }),
        });
        installed = true;
      }
      status.ready = true;
      status.phase = 'ready';
      if (debugStarted) report('listener-ready');
    };
    storageListener = (changes, areaName) => {
      if (areaName !== 'local' || !changes.settings) return;
      settingsVersion += 1;
      apply(changes.settings.newValue);
    };
    chrome.storage.onChanged.addListener(storageListener);
    const version = settingsVersion;
    const data = await chrome.storage.local.get('settings');
    if (version === settingsVersion) apply(data.settings);
  })().catch(() => {
    if (!status.ready) status.phase = 'failed';
  });
})();
