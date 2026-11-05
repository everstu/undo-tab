import test from 'node:test';
import assert from 'node:assert/strict';

import { createUndoTabWorker } from '../background/worker.js';
import { createNormalStore } from '../background/normal-store.js';
import { createSettingsStore } from '../background/settings-store.js';
import { MESSAGES } from '../shared/constants.js';
import { createMockChrome } from './helpers/mock-chrome.js';

const windows = [{ id: 1, incognito: false, focused: true }, { id: 2, incognito: true, focused: false }];
const trigger = (incognito = false) => ({
  id: incognito ? 21 : 11, windowId: incognito ? 2 : 1, incognito,
  url: `https://${incognito ? 'incognito' : 'normal'}.test/trigger`,
});
const anchors = [trigger(), trigger(true)];
const logger = { warn() {} };

function closeEvent(id, incognito, time) {
  return {
    eventId: id, url: `https://${incognito ? 'incognito' : 'normal'}.example/${id}`,
    title: id, closedAt: time, order: time * 1000,
    originalWindowId: incognito ? 2 : 1, originalIndex: 0,
  };
}

async function setup() {
  const chrome = createMockChrome({ windows, tabs: anchors });
  const worker = createUndoTabWorker({ chrome, logger });
  // 专用消息监听器同步注册，内容脚本的首次按键可唤醒 worker。
  assert.equal(chrome.runtime.onMessage.count, 1);
  await worker.ensureReady();
  return { chrome, worker };
}

async function seed(worker, incognito, id, time) {
  const store = incognito ? worker.stores.incognitoSession : worker.stores.normalStore;
  await worker.runExclusive(() => store.recordClose(closeEvent(id, incognito, time), 100));
}

async function entries(worker, incognito) {
  return incognito
    ? (await worker.stores.incognitoSession.query('recent', '')).entries
    : worker.stores.normalStore.getEntries();
}

async function drain(worker) {
  await worker.queue(async () => {});
  // 恢复时产生的 onCreated 等浏览器事件也可能排在第一轮 drain 之后。
  await worker.queue(async () => {});
}

function restoredTabs(chrome) {
  return chrome.__test.tabs.filter((tab) => tab.id >= 1000);
}

function contentSender(chrome, tab = trigger(), extra = {}) {
  return {
    id: chrome.runtime.id, url: tab?.url, tab,
    frameId: 0, documentId: tab ? `mock-document-${tab.id}` : undefined, ...extra,
  };
}

function press(chrome, tab = trigger(), extraSender = {}, shortcut = 'Alt+Shift+Z') {
  chrome.runtime.onMessage.emit({ type: MESSAGES.restoreShortcut, shortcut }, contentSender(chrome, tab, extraSender), () => {});
}

function popupMessage(chrome, message) {
  return new Promise((resolve) => chrome.runtime.onMessage.emit(message,
    { id: chrome.runtime.id, url: chrome.runtime.getURL('popup/popup.html') }, resolve));
}

for (const incognito of [false, true]) {
  const label = incognito ? '无痕' : '普通';
  test(`快捷键：${label}只恢复本模式最新一条，成功后删除关闭记录并保留历史`, async () => {
    const { chrome, worker } = await setup();
    await seed(worker, incognito, 'older', 1000);
    await seed(worker, incognito, 'latest', 3000);
    await seed(worker, !incognito, 'other-mode', 5000);
    await worker.stores.incognitoSession.recordVisit({
      eventId: 'visit', url: 'https://incognito.example/latest', visitedAt: 6000, order: 6000000,
    }, 100);
    const historyBefore = await worker.stores.incognitoSession.query('history', '');

    press(chrome, trigger(incognito));
    await drain(worker);

    assert.equal(restoredTabs(chrome).length, 1);
    assert.equal(restoredTabs(chrome)[0].incognito, incognito);
    assert.equal(restoredTabs(chrome)[0].windowId, incognito ? 2 : 1);
    assert.equal(restoredTabs(chrome)[0].active, true);
    assert.equal(restoredTabs(chrome)[0].url, closeEvent('latest', incognito, 3000).url);
    assert.deepEqual((await entries(worker, incognito)).map((entry) => entry.title), ['older']);
    assert.equal((await entries(worker, !incognito))[0].title, 'other-mode');
    assert.deepEqual(await worker.stores.incognitoSession.query('history', ''), historyBefore);
    assert.equal(JSON.stringify(chrome.storage.local.data).includes('incognito.example'), false);
  });

  test(`快捷键：${label}连续触发逐条恢复，列表耗尽后不借用另一模式`, async () => {
    const { chrome, worker } = await setup();
    await seed(worker, incognito, 'first', 1000);
    await seed(worker, incognito, 'second', 2000);
    await seed(worker, !incognito, 'other-mode', 3000);
    press(chrome, trigger(incognito));
    press(chrome, trigger(incognito));
    press(chrome, trigger(incognito));
    await drain(worker);
    assert.deepEqual(restoredTabs(chrome).map((tab) => tab.url), [
      closeEvent('second', incognito, 2000).url, closeEvent('first', incognito, 1000).url,
    ]);
    assert.equal((await entries(worker, incognito)).length, 0);
    assert.equal((await entries(worker, !incognito)).length, 1);
  });

  test(`快捷键：${label}打开失败保留记录，之后可重试`, async () => {
    const { chrome, worker } = await setup();
    await seed(worker, incognito, 'retry', 1000);
    const createTab = chrome.tabs.create;
    chrome.tabs.create = async () => { throw new Error('tab creation failed'); };
    press(chrome, trigger(incognito));
    await drain(worker);
    assert.equal(restoredTabs(chrome).length, 0);
    assert.equal((await entries(worker, incognito)).length, 1);
    chrome.tabs.create = createTab;
    press(chrome, trigger(incognito));
    await drain(worker);
    assert.equal(restoredTabs(chrome).length, 1);
    assert.equal((await entries(worker, incognito)).length, 0);
  });
}

test('快捷键：触发窗口在排队时固定，之后切换焦点或修改 Tab 对象不改变模式', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, false, 'normal', 1000);
  await seed(worker, true, 'incognito', 2000);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  worker.runExclusive(() => gate);
  const tab = trigger();
  press(chrome, tab);
  Object.assign(tab, trigger(true));
  chrome.__test.setCurrentWindow(2);
  release();
  await drain(worker);
  assert.equal(restoredTabs(chrome)[0].windowId, 1);
  assert.equal((await entries(worker, false)).length, 0);
  assert.equal((await entries(worker, true)).length, 1);
});

test('快捷键：扩展弹窗无 sender.tab 时仍按明确窗口恢复，内容脚本缺少 Tab 则拒绝', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, false, 'normal', 1000);
  await seed(worker, true, 'incognito', 2000);
  const result = await popupMessage(chrome, { type: MESSAGES.restoreShortcut, windowId: 1, shortcut: 'Alt+Shift+Z' });
  assert.equal(result.ok, true);
  chrome.__test.setCurrentWindow(2);
  await drain(worker);
  assert.equal(restoredTabs(chrome)[0].windowId, 1);
  press(chrome, null);
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 1);
  assert.equal((await entries(worker, true)).length, 1);
});

test('快捷键：未知命令、无效窗口或模式不符时不打开也不删除', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, false, 'normal', 1000);
  chrome.runtime.onMessage.emit({ type: 'undoTab:queryView', windowId: 2, view: 'recent' }, contentSender(chrome), () => {});
  press(chrome, { windowId: 1 });
  press(chrome, { windowId: -1, incognito: false });
  press(chrome, { windowId: 999, incognito: false });
  press(chrome, { windowId: 1, incognito: true });
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 0);
  assert.equal((await entries(worker, false)).length, 1);
});

test('快捷键：触发无痕窗口消失后，不把旧命令应用到新会话或普通窗口', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, false, 'normal', 1000);
  await seed(worker, true, 'old-incognito', 2000);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  worker.runExclusive(() => gate);
  press(chrome, trigger(true));
  chrome.__test.closeWindow(2);
  chrome.windows.onRemoved.emit(2);
  chrome.windows.onCreated.emit(chrome.__test.addWindow({ incognito: true }));
  release();
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 0);
  assert.equal((await entries(worker, false)).length, 1);
  assert.equal((await entries(worker, true)).length, 0);
});

test('快捷键：排队前捕获的无痕会话已结束，不能消费新会话的记录', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, true, 'old-incognito', 1000);
  const session = worker.stores.incognitoSession;
  worker.queue(async () => {
    await session.endSession();
    await session.syncWindows([2]);
    await session.recordClose(closeEvent('new-session', true, 2000), 100);
  });
  press(chrome, trigger(true));
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 0);
  assert.equal((await entries(worker, true))[0].title, 'new-session');
});

test('快捷键：worker 冷启动时从 session 恢复上下文，再恢复无痕最近关闭', async () => {
  const initial = await setup();
  await seed(initial.worker, true, 'sleeping', 1000);
  const chrome = createMockChrome({ windows, tabs: anchors });
  Object.assign(chrome.storage.local.data, await initial.chrome.storage.local.get(null));
  Object.assign(chrome.storage.session.data, await initial.chrome.storage.session.get(null));
  const worker = createUndoTabWorker({ chrome, logger });
  assert.equal(worker.stores.incognitoSession.peekContext(), null);
  press(chrome, trigger(true));
  await drain(worker);
  assert.equal(restoredTabs(chrome)[0].incognito, true);
  assert.equal((await entries(worker, true)).length, 0);
});

test('快捷键：无痕权限查询失败时保留记录，确认撤销后清理且不回退普通', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, false, 'normal', 1000);
  await seed(worker, true, 'incognito', 2000);
  const checkAccess = chrome.extension.isAllowedIncognitoAccess;
  chrome.extension.isAllowedIncognitoAccess = async () => { throw new Error('access check failed'); };
  press(chrome, trigger(true));
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 0);
  assert.equal((await entries(worker, true)).length, 1);
  chrome.extension.isAllowedIncognitoAccess = checkAccess;
  chrome.__test.setIncognitoAllowed(false);
  press(chrome, trigger(true));
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 0);
  assert.equal((await entries(worker, true)).length, 0);
  assert.equal((await entries(worker, false)).length, 1);
});

test('快捷键：恢复产生的浏览器事件正常建档，再次关闭可生成新记录', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, false, 'reclose', 1000);
  const createTab = chrome.tabs.create;
  chrome.tabs.create = async (options) => {
    const tab = await createTab(options);
    chrome.tabs.onCreated.emit(tab);
    return tab;
  };
  press(chrome);
  await drain(worker);
  assert.equal((await entries(worker, false)).length, 0);
  chrome.__test.removeTab(restoredTabs(chrome)[0].id);
  await drain(worker);
  assert.equal((await entries(worker, false)).length, 1);
  assert.equal((await entries(worker, false))[0].url, closeEvent('reclose', false, 1000).url);
});

test('快捷键：成功恢复后即使 pending 清理失败，旧待补写也不能复活记录', async () => {
  const { chrome, worker } = await setup();
  const store = worker.stores.normalStore;
  chrome.storage.local.control.failWrites = true;
  await assert.rejects(store.recordClose(closeEvent('pending', false, 1000), 100));
  chrome.storage.local.control.failWrites = false;
  await store.recordClose({ ...closeEvent('pending', false, 2000), eventId: 'new-close' }, 100);
  assert.ok(await store.getPendingCount());
  chrome.storage.session.control.failWrites = true;
  press(chrome);
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 1);
  assert.equal((await entries(worker, false)).length, 0);
  chrome.storage.session.control.failWrites = false;
  const rebuilt = createNormalStore({ localArea: chrome.storage.local, sessionArea: chrome.storage.session });
  await rebuilt.retryPending(100);
  assert.equal((await rebuilt.getEntries()).length, 0);
});

test('快捷键：设置页直接保存两键/三键并持久化，旧按键和停用后的信号不再生效', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, false, 'normal', 1000);
  await seed(worker, true, 'incognito', 2000);
  for (const [windowId, shortcut] of [[1, 'Alt+Z'], [2, 'Ctrl+Alt+Z']]) {
    const saved = await popupMessage(chrome, { type: MESSAGES.updateSettings, windowId, patch: { restoreShortcut: shortcut } });
    assert.equal(saved.ok, true);
    assert.equal(saved.data.settings.restoreShortcut, shortcut);
    assert.equal((await entries(worker, false)).length, 1);
    assert.equal((await entries(worker, true)).length, 1);
    assert.equal((await createSettingsStore({ localArea: chrome.storage.local }).get()).restoreShortcut, shortcut);
  }
  press(chrome); // 旧默认键不得在更新后继续触发。
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 0);
  press(chrome, trigger(), {}, 'Ctrl+Alt+Z');
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 1);
  await popupMessage(chrome, { type: MESSAGES.updateSettings, windowId: 2, patch: { restoreShortcut: null } });
  press(chrome, trigger(true), {}, 'Ctrl+Alt+Z');
  await drain(worker);
  assert.equal((await entries(worker, true)).length, 1);
  assert.equal((await createSettingsStore({ localArea: chrome.storage.local }).get()).restoreShortcut, null);
  const invalid = await popupMessage(chrome, { type: MESSAGES.updateSettings, windowId: 1, patch: { restoreShortcut: 'Ctrl+Alt+Shift+Z' } });
  assert.equal(invalid.ok, false);
  assert.equal(chrome.storage.local.data.settings.restoreShortcut, null);
});

test('快捷键：拒绝伪造来源、缺失文档身份、受限页面，内容脚本不能修改设置', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, false, 'normal', 1000);
  for (const senderPatch of [
    { id: 'other-extension' }, { documentId: '' }, { documentId: 'old-document' },
    { frameId: -1 }, { url: 'chrome://settings/' },
  ]) press(chrome, trigger(), senderPatch);
  chrome.runtime.onMessage.emit({ type: MESSAGES.updateSettings, windowId: 1, patch: { restoreShortcut: 'Alt+X' } }, contentSender(chrome), () => {});
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 0);
  assert.equal((await entries(worker, false)).length, 1);
  assert.equal(chrome.storage.local.data.settings.restoreShortcut, 'Alt+Shift+Z');
});

for (const change of ['reload', 'move', 'cached', 'close']) {
  test(`快捷键：排队期间来源文档发生 ${change}，丢弃迟到信号`, async () => {
    const { chrome, worker } = await setup();
    await seed(worker, false, 'normal', 1000);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    worker.runExclusive(() => gate);
    press(chrome);
    if (change === 'reload') chrome.__test.updateTab(11, { documentId: 'reloaded-document' });
    if (change === 'move') {
      const win = chrome.__test.addWindow({ incognito: false });
      chrome.__test.moveTab(11, { windowId: win.id, toIndex: 0 });
    }
    if (change === 'cached') chrome.__test.setFrame(11, 0, { documentId: 'mock-document-11', documentLifecycle: 'cached', url: trigger().url });
    if (change === 'close') chrome.__test.removeTab(11);
    release();
    await drain(worker);
    assert.equal(restoredTabs(chrome).length, 0);
    assert.ok((await entries(worker, false)).some((entry) => entry.title === 'normal'));
  });
}

test('快捷键：在网页 iframe 中触发时核验子文档，仍按所属标签窗口分域', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, true, 'incognito', 1000);
  const frame = { documentId: 'iframe-document', documentLifecycle: 'active', url: 'https://frame.example/editor' };
  chrome.__test.setFrame(21, 7, frame);
  press(chrome, trigger(true), { frameId: 7, documentId: frame.documentId, url: frame.url });
  await drain(worker);
  assert.equal(restoredTabs(chrome)[0].incognito, true);
  assert.equal((await entries(worker, true)).length, 0);
});

for (const url of ['https://normal.test/route', 'https://normal.test/trigger#section']) {
  test(`快捷键：同文档改为 ${new URL(url).pathname}${new URL(url).hash} 后仍可恢复`, async () => {
    const { chrome, worker } = await setup();
    await seed(worker, false, 'normal', 1000);
    chrome.__test.updateTab(11, { url });
    // Chrome sender.url 保留文档初始 URL，但 documentId 没有变化。
    press(chrome);
    await drain(worker);
    assert.equal(restoredTabs(chrome).length, 1);
    assert.equal((await entries(worker, false)).length, 0);
  });
}

test('保存失败说明快捷键不完整或超出三键限制，并保留原设置', async () => {
  const { chrome } = await setup();
  for (const [shortcut, expected] of [
    ['Ctrl', /缺少主键/], ['Z', /缺少修饰键/], ['Ctrl+Alt+Shift+Z', /最多支持三个/],
    ['Ctrl+Unknown', /主键暂不支持/],
  ]) {
    const response = await popupMessage(chrome, { type: MESSAGES.updateSettings, windowId: 1, patch: { restoreShortcut: shortcut } });
    assert.equal(response.ok, false);
    assert.match(response.error.message, expected);
    assert.equal(chrome.storage.local.data.settings.restoreShortcut, 'Alt+Shift+Z');
  }
});

test('语法合法的组合可直接保存，不根据常用组合表拒绝或推测冲突', async () => {
  const { chrome } = await setup();
  for (const shortcut of ['Ctrl+Z', 'Ctrl+Shift+Z', 'Ctrl+L', 'Alt+F4', 'Meta+Z']) {
    const saved = await popupMessage(chrome, { type: MESSAGES.updateSettings, windowId: 1, patch: { restoreShortcut: shortcut } });
    assert.equal(saved.ok, true, shortcut);
    assert.equal(saved.data.settings.restoreShortcut, shortcut);
    assert.equal(chrome.storage.local.data.settings.restoreShortcut, shortcut);
    assert.equal('conflict' in saved.data, false);
  }
});

for (const problem of ['quota', 'read', 'write']) {
  test(`保存快捷键遇到 ${problem} 故障时说明具体原因，不谎报保存成功`, async () => {
    const { chrome } = await setup();
    if (problem === 'quota') chrome.storage.local.control.failWrites = true;
    if (problem === 'read') chrome.storage.local.control.failReads = true;
    if (problem === 'write') chrome.storage.local.set = async () => { throw new Error('write denied'); };
    const response = await popupMessage(chrome, { type: MESSAGES.updateSettings, windowId: 1, patch: { restoreShortcut: 'Ctrl+Alt+Y' } });
    assert.equal(response.ok, false);
    assert.match(response.error.message, { quota: /空间已满/, read: /无法读取/, write: /无法写入/ }[problem]);
    assert.equal(chrome.storage.local.data.settings.restoreShortcut, 'Alt+Shift+Z');
  });
}

test('调试事件不执行恢复，日志按模式/会话隔离且不持久化网页内容', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, false, 'normal-private-text', 1000);
  await seed(worker, true, 'incognito-private-text', 2000);
  assert.equal((await worker.stores.debugLog.read('normal')).entries.length, 0);
  const enabled = await popupMessage(chrome, { type: MESSAGES.updateSettings, windowId: 1, patch: { debugEnabled: true } });
  assert.equal(enabled.ok, true);
  chrome.runtime.onMessage.emit({ type: MESSAGES.debugShortcutEvent, event: 'matched', shortcut: 'Alt+Shift+Z',
    url: 'https://do-not-log.invalid/', title: 'do-not-log' }, contentSender(chrome), () => {});
  chrome.runtime.onMessage.emit({ type: MESSAGES.debugShortcutEvent, shortcut: 'Alt+Shift+Z' }, contentSender(chrome), () => {});
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 0);
  press(chrome);
  press(chrome, trigger(true));
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 2);
  const normalLog = await popupMessage(chrome, { type: MESSAGES.getDebugLog, windowId: 1 });
  const incognitoLog = await popupMessage(chrome, { type: MESSAGES.getDebugLog, windowId: 2 });
  assert.ok(normalLog.data.entries.some((entry) => entry.event === 'matched'));
  assert.ok(normalLog.data.entries.some((entry) => entry.code === 'restored'));
  assert.ok(normalLog.data.entries.every((entry) => entry.mode === 'normal'));
  assert.ok(incognitoLog.data.entries.some((entry) => entry.mode === 'incognito' && entry.code === 'restored'));
  for (const data of [normalLog, incognitoLog, chrome.storage.session.data['debug.shortcutLog']]) {
    assert.equal(/https?:|private-text|do-not-log/.test(JSON.stringify(data)), false);
  }
  assert.equal('debug.shortcutLog' in chrome.storage.local.data, false);
  await popupMessage(chrome, { type: MESSAGES.clearDebugLog, windowId: 1 });
  assert.equal((await worker.stores.debugLog.read('normal')).entries.length, 0);
  assert.ok((await worker.stores.debugLog.read('incognito')).entries.length > 0);
  chrome.__test.closeWindow(2);
  chrome.windows.onRemoved.emit(2);
  await drain(worker);
  assert.equal(chrome.storage.session.data['debug.shortcutLog'].some((entry) => entry.mode === 'incognito'), false);
});

test('Ctrl+Z 可与其他合法设置一起保存，记录按明确请求的新上限裁剪', async () => {
  const { chrome, worker } = await setup();
  for (let i = 0; i < 12; i++) await seed(worker, false, `record-${i}`, 1000 + i);
  const saved = await popupMessage(chrome, { type: MESSAGES.updateSettings, windowId: 1,
    patch: { restoreShortcut: 'Ctrl+Z', maxRecords: 10, popupWidth: 600, debugEnabled: true } });
  assert.equal(saved.ok, true);
  assert.equal(saved.data.settings.restoreShortcut, 'Ctrl+Z');
  assert.equal(saved.data.settings.normal.maxRecords, 10);
  assert.equal(saved.data.settings.popupWidth, 600);
  assert.equal(saved.data.settings.debugEnabled, true);
  assert.equal((await entries(worker, false)).length, 10);
});

test('启动、激活旧网页及保存新组合时自动补监听，重复激活不重复注入或消费记录', async () => {
  const chrome = createMockChrome({ windows, tabs: [{ ...trigger(), active: true }] });
  const injections = [];
  chrome.scripting = { async executeScript(options) {
    injections.push(options);
    chrome.__test.setContentStatus(11, { version: 2, ready: true, phase: 'ready', shortcut: chrome.storage.local.data.settings.restoreShortcut });
  } };
  const worker = createUndoTabWorker({ chrome, logger });
  assert.equal(chrome.tabs.onActivated.count, 1);
  await worker.ensureReady();
  await worker.stores.shortcutRuntime.whenIdle();
  assert.equal(injections.length, 1);
  await seed(worker, false, 'keep-until-pressed', 1000);
  chrome.tabs.onActivated.emit({ tabId: 11, windowId: 1 });
  await drain(worker);
  await worker.stores.shortcutRuntime.whenIdle();
  assert.equal(injections.length, 1);
  const saved = await popupMessage(chrome, { type: MESSAGES.updateSettings, windowId: 1,
    patch: { restoreShortcut: 'Ctrl+Alt+Y', maxRecords: 10, debugEnabled: true } });
  assert.equal(saved.data.activation.state, 'ready');
  assert.equal(saved.data.settings.normal.maxRecords, 10);
  assert.equal(injections.length, 2);
  assert.equal((await entries(worker, false)).length, 1);
  assert.equal(restoredTabs(chrome).length, 0);
  press(chrome, trigger(), {}, 'Ctrl+Alt+Y');
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 1);
});

test('网站拒绝注入时日志给出失败状态，不影响设置保存和关闭记录', async () => {
  const chrome = createMockChrome({ windows, tabs: [{ ...trigger(), active: true }] });
  chrome.scripting = { async executeScript() { throw new Error('denied at https://must-not-log.invalid/'); } };
  const worker = createUndoTabWorker({ chrome, logger });
  await worker.ensureReady();
  await seed(worker, false, 'keep', 1000);
  const saved = await popupMessage(chrome, { type: MESSAGES.updateSettings, windowId: 1, patch: { debugEnabled: true } });
  assert.equal(saved.ok, true);
  assert.equal(saved.data.activation.state, 'failed');
  const log = await popupMessage(chrome, { type: MESSAGES.getDebugLog, windowId: 1 });
  assert.ok(log.data.entries.some((entry) => entry.event === 'page-unavailable' && entry.code === 'failed'));
  assert.equal(JSON.stringify(log).includes('must-not-log'), false);
  assert.equal((await entries(worker, false)).length, 1);
});
