import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createUndoTabWorker } from '../background/worker.js';
import { createNormalStore } from '../background/normal-store.js';
import { MESSAGES, RESTORE_COMMAND } from '../shared/constants.js';
import { createMockChrome } from './helpers/mock-chrome.js';

const windows = [{ id: 1, incognito: false, focused: true }, { id: 2, incognito: true, focused: false }];
const trigger = (incognito = false) => ({
  id: incognito ? 21 : 11, windowId: incognito ? 2 : 1, incognito,
  url: 'chrome://newtab/',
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
  assert.equal(chrome.commands.onCommand.count, 1);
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
  await worker.queue(async () => {});
}

const restoredTabs = (chrome) => chrome.__test.tabs.filter((tab) => tab.id >= 1000);
const press = (chrome, tab = trigger()) => chrome.commands.onCommand.emit(RESTORE_COMMAND, tab);
function popupMessage(chrome, message) {
  return new Promise((resolve) => chrome.runtime.onMessage.emit(message,
    { id: chrome.runtime.id, url: chrome.runtime.getURL('popup/popup.html') }, resolve));
}

test('原生命令声明与 worker 同步监听一致，不再要求网页脚本或主机权限', async () => {
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.commands[RESTORE_COMMAND].suggested_key.default, 'Alt+Shift+Z');
  assert.equal(manifest.commands[RESTORE_COMMAND].global, undefined);
  assert.equal(manifest.incognito, 'spanning');
  for (const field of ['content_scripts', 'web_accessible_resources', 'host_permissions']) assert.equal(field in manifest, false);
  assert.equal(manifest.permissions.includes('scripting'), false);
});

for (const incognito of [false, true]) {
  const label = incognito ? '无痕' : '普通';
  test(`原生快捷键：${label}恢复最新一条，成功删除关闭记录并保留历史`, async () => {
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
    assert.equal('debug.shortcutLog' in chrome.storage.session.data, false);
  });

  test(`原生快捷键：${label}连续触发逐条恢复，耗尽后不借用另一模式`, async () => {
    const { chrome, worker } = await setup();
    await seed(worker, incognito, 'first', 1000);
    await seed(worker, incognito, 'second', 2000);
    await seed(worker, !incognito, 'other-mode', 3000);
    for (let i = 0; i < 3; i++) press(chrome, trigger(incognito));
    await drain(worker);
    assert.deepEqual(restoredTabs(chrome).map((tab) => tab.url), [
      closeEvent('second', incognito, 2000).url, closeEvent('first', incognito, 1000).url,
    ]);
    assert.equal((await entries(worker, incognito)).length, 0);
    assert.equal((await entries(worker, !incognito)).length, 1);
  });

  test(`原生快捷键：${label}打开失败保留记录，之后可重试`, async () => {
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

test('命令入口固定窗口，排队后切换焦点或修改 Tab 对象不改变模式', async () => {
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
  assert.equal((await entries(worker, true)).length, 1);
});

test('onCommand 无 tab 时立即查询聚焦窗口，排队后焦点变化不改目标', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, false, 'normal', 1000);
  await seed(worker, true, 'incognito', 2000);
  let calls = 0;
  chrome.windows.getLastFocused = async () => {
    calls += 1;
    return { id: 2, incognito: true, focused: true };
  };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  worker.runExclusive(() => gate);
  chrome.commands.onCommand.emit(RESTORE_COMMAND);
  assert.equal(calls, 1);
  chrome.windows.getLastFocused = async () => ({ id: 1, incognito: false, focused: true });
  release();
  await drain(worker);
  assert.equal(restoredTabs(chrome)[0].windowId, 2);
  assert.equal((await entries(worker, false)).length, 1);
});

test('未知命令、异常窗口或未知焦点不能恢复或跨模式回退', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, false, 'normal', 1000);
  chrome.commands.onCommand.emit('unknown-command', trigger());
  for (const tab of [null, { windowId: 1 }, { windowId: -1, incognito: false },
    { windowId: 999, incognito: false }, { windowId: 1, incognito: true }]) press(chrome, tab);
  for (const source of [null, { id: 1, incognito: false, focused: false }, { id: 1, focused: true }]) {
    chrome.windows.getLastFocused = async () => source;
    chrome.commands.onCommand.emit(RESTORE_COMMAND);
  }
  chrome.windows.getLastFocused = async () => { throw new Error('query failed'); };
  chrome.commands.onCommand.emit(RESTORE_COMMAND);
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 0);
  assert.equal((await entries(worker, false)).length, 1);
});

test('无痕窗口消失后，旧命令不应用到新会话或普通窗口', async () => {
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

test('排队前捕获的无痕会话已结束，不能消费新会话记录', async () => {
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

test('worker 冷启动时命令唤醒初始化，从 session 恢复无痕记录', async () => {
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

test('无痕权限未知时保留记录，确认撤销后清理且不回退普通', async () => {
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

test('原生恢复产生的浏览器事件正常建档，再次关闭可生成新记录', async () => {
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
  assert.equal((await entries(worker, false))[0].url, closeEvent('reclose', false, 1000).url);
});

test('成功恢复后 pending 清理失败，worker 重建也不能复活已消费记录', async () => {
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

test('旧网页消息和日志 RPC 不再触发恢复，旧设置保存请求明确拒绝', async () => {
  const { chrome, worker } = await setup();
  await seed(worker, false, 'keep', 1000);
  for (const type of ['undoTab:restoreShortcut', 'undoTab:debugShortcutEvent', 'undoTab:getDebugLog',
    'undoTab:clearDebugLog', 'undoTab:getShortcutDiagnostics']) {
    let replied = false;
    chrome.runtime.onMessage.emit({ type, windowId: 1, shortcut: 'Alt+Shift+Z' },
      { id: chrome.runtime.id, url: 'https://normal.example/', tab: trigger() }, () => { replied = true; });
    assert.equal(replied, false);
    assert.equal((await popupMessage(chrome, { type, windowId: 1 })).ok, false);
  }
  const saved = await popupMessage(chrome, { type: MESSAGES.updateSettings, windowId: 1,
    patch: { restoreShortcut: 'Ctrl+Z', debugEnabled: true } });
  assert.equal(saved.ok, false);
  assert.match(saved.error.message, /Chrome 管理/);
  await drain(worker);
  assert.equal(restoredTabs(chrome).length, 0);
  assert.equal((await entries(worker, false)).length, 1);
  assert.equal('restoreShortcut' in chrome.storage.local.data.settings, false);
  assert.equal('debug.shortcutLog' in chrome.storage.session.data, false);
});
