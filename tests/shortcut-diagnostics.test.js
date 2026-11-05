import test from 'node:test';
import assert from 'node:assert/strict';
import { createUndoTabWorker } from '../background/worker.js';
import { MESSAGES } from '../shared/constants.js';
import { createMockChrome } from './helpers/mock-chrome.js';

const status = { version: 1, ready: true, phase: 'ready', shortcut: 'Ctrl+Z', focus: 'body' };
function send(chrome, message, sender = { id: chrome.runtime.id, url: chrome.runtime.getURL('popup/popup.html') }) {
  return new Promise((resolve) => chrome.runtime.onMessage.emit(message, sender, resolve));
}
const check = (chrome, windowId = 1, extra = {}) => send(chrome, { type: MESSAGES.getShortcutDiagnostics, windowId, ...extra });

async function setup() {
  const chrome = createMockChrome({
    windows: [{ id: 1, incognito: false }, { id: 2, incognito: true }],
    tabs: [
      { id: 11, windowId: 1, incognito: false, active: true, url: 'https://normal.example/page' },
      { id: 21, windowId: 2, incognito: true, active: true, url: 'https://private.example/page' },
    ],
  });
  chrome.storage.local.data.settings = { restoreShortcut: 'Ctrl+Z' };
  const worker = createUndoTabWorker({ chrome, logger: { warn() {} } });
  await worker.ensureReady();
  await worker.runExclusive(async () => {
    for (let i = 0; i < 2; i += 1) await worker.stores.normalStore.recordClose({ eventId: `n${i}`, url: `https://normal.example/${i}`, closedAt: i + 1, order: i + 1 }, 100);
    for (let i = 0; i < 3; i += 1) await worker.stores.incognitoSession.recordClose({ eventId: `i${i}`, url: `https://private.example/${i}`, closedAt: i + 1, order: i + 1 }, 100);
  });
  chrome.__test.setContentStatus(11, status);
  chrome.__test.setContentStatus(21, { ...status, focus: 'editable' });
  return { chrome, worker };
}

test('诊断只返回当前模式计数、监听状态及结果，不预测冲突、不返回网址标题或消费记录', async () => {
  const { chrome, worker } = await setup();
  const before = await chrome.storage.local.get(null);
  const normal = await check(chrome);
  assert.equal(normal.ok, true);
  assert.equal(normal.data.mode, 'normal');
  assert.equal(normal.data.recentCount, 2);
  assert.equal(normal.data.page.state, 'ready');
  assert.equal('conflict' in normal.data, false);
  const incognito = await check(chrome, 2);
  assert.equal(incognito.data.recentCount, 3);
  assert.equal(incognito.data.page.focus, 'editable');
  assert.equal(incognito.data.mode, 'incognito');
  assert.equal(JSON.stringify(incognito).includes('private.example'), false);
  assert.equal(JSON.stringify(normal).includes('normal.example'), false);
  assert.deepEqual(await chrome.storage.local.get(null), before);
  assert.equal((await worker.stores.incognitoSession.query('recent', '')).total, 3);
});

test('诊断只读取已保存的组合，忽略候选参数并正确返回停用状态', async () => {
  const { chrome } = await setup();
  const candidate = await check(chrome, 1, { shortcut: 'Ctrl+L' });
  assert.equal(candidate.data.shortcut, 'Ctrl+Z');
  assert.equal(candidate.data.page.state, 'ready');
  assert.equal('conflict' in candidate.data, false);
  assert.equal(chrome.storage.local.data.settings.restoreShortcut, 'Ctrl+Z');
  await send(chrome, { type: MESSAGES.updateSettings, windowId: 1, patch: { restoreShortcut: null } });
  const disabled = await check(chrome);
  assert.equal(disabled.data.page.state, 'disabled');
  assert.equal(chrome.storage.local.data.settings.restoreShortcut, null);
});

test('未加载、初始化失败、尚在载入和旧绑定分别报告实际状态', async () => {
  const { chrome } = await setup();
  for (const [reply, expected] of [
    [new Error('Receiving end does not exist'), 'missing'],
    [{ ...status, ready: false, phase: 'failed' }, 'failed'],
    [{ ...status, ready: false, phase: 'loading' }, 'loading'],
    [{ ...status, shortcut: 'Alt+Z' }, 'stale-binding'],
  ]) {
    chrome.__test.setContentStatus(11, reply);
    assert.equal((await check(chrome)).data.page.state, expected);
  }
});

test('内部页和应用商店报告受限，插件页给出自身使用范围', async () => {
  const { chrome } = await setup();
  for (const url of ['chrome://newtab/', 'https://chromewebstore.google.com/detail/example']) {
    chrome.__test.updateTab(11, { url });
    assert.equal((await check(chrome)).data.page.state, 'restricted');
  }
  chrome.__test.updateTab(11, { url: chrome.runtime.getURL('popup/popup.html') });
  assert.equal((await check(chrome)).data.page.state, 'popup');
});

test('诊断时更换文档或活动标签，不误报旧页面就绪', async () => {
  const { chrome } = await setup();
  chrome.__test.setContentStatus(11, () => {
    chrome.__test.setFrame(11, 0, { documentId: 'changed', documentLifecycle: 'active', url: 'https://normal.example/new' });
    return status;
  });
  assert.equal((await check(chrome)).data.page.state, 'unavailable');
  chrome.webNavigation.getFrame = async () => { throw new Error('frame query failed'); };
  assert.equal((await check(chrome)).data.page.state, 'unavailable');
});

test('监听探测因导航或切换标签而拒绝时，不能误报页面未加载监听', async () => {
  for (const change of ['navigation', 'activation']) {
    const { chrome } = await setup();
    chrome.__test.setContentStatus(11, () => {
      if (change === 'navigation') {
        chrome.__test.setFrame(11, 0, { documentId: 'new-document', documentLifecycle: 'active', url: 'https://normal.example/new' });
      } else {
        chrome.__test.updateTab(11, { active: false });
      }
      throw new Error('Message port closed during navigation');
    });
    assert.equal((await check(chrome)).data.page.state, 'unavailable');
  }
});

test('最近一次按键结果只在当前窗口及当前无痕会话可见，而且不持久化', async () => {
  const { chrome, worker } = await setup();
  const trigger = (incognito) => {
    const tab = chrome.__test.tabs.find((item) => item.id === (incognito ? 21 : 11));
    return send(chrome, { type: MESSAGES.restoreShortcut, shortcut: 'Ctrl+Z' }, {
      id: chrome.runtime.id, tab, url: tab.url, frameId: 0, documentId: `mock-document-${tab.id}`,
    });
  };
  assert.equal((await trigger(true)).ok, true);
  chrome.__test.updateTab(21, { active: true });
  const result = await check(chrome, 2);
  assert.equal(result.data.last.ok, true);
  assert.equal((await check(chrome)).data.last, null);
  await worker.runExclusive(async () => {
    await worker.stores.incognitoSession.endSession();
    await worker.stores.incognitoSession.syncWindows([2]);
  });
  assert.equal((await check(chrome, 2)).data.last, null);
  await send(chrome, { type: MESSAGES.clearView, windowId: 1, view: 'recent', confirm: true });
  assert.equal((await trigger(false)).code, 'entry-not-found');
  assert.equal((await check(chrome)).data.last.code, 'entry-not-found');
  assert.equal(JSON.stringify(await chrome.storage.local.get(null)).includes('entry-not-found'), false);
});

test('内容脚本不能调用诊断接口读取任何模式的计数', async () => {
  const { chrome, worker } = await setup();
  let replied = false;
  chrome.runtime.onMessage.emit({ type: MESSAGES.getShortcutDiagnostics, windowId: 2 }, {
    id: chrome.runtime.id, url: 'https://normal.example/page', tab: chrome.__test.tabs[0], frameId: 0,
  }, () => { replied = true; });
  await worker.queue(async () => {});
  assert.equal(replied, false);
});
