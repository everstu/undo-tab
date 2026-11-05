import test from 'node:test';
import assert from 'node:assert/strict';
import { createShortcutDebug } from '../background/shortcut-debug.js';
import { createStorageArea } from './helpers/mock-chrome.js';

const normal = { event: 'matched', mode: 'normal', shortcut: 'Ctrl+Alt+Y', windowId: 1, tabId: 11 };
const privateEvent = { ...normal, mode: 'incognito', windowId: 2, tabId: 21, sessionId: 'session-one' };

test('调试日志默认关闭；开启后仅保存白名单字段和已配置组合', async () => {
  const area = createStorageArea();
  const log = createShortcutDebug({ sessionArea: area });
  await log.add(normal);
  assert.equal(area.control.writes, 0);
  log.setEnabled(true);
  await log.add({ ...normal, url: 'https://secret.invalid/', title: 'Secret title', input: 'secret', code: 'secret failure text' });
  await log.add({ ...normal, event: 'typed-secret' });
  const data = await log.read('normal');
  assert.equal(data.entries.length, 1);
  assert.equal(data.entries[0].code, null);
  assert.equal(data.entries[0].shortcut, normal.shortcut);
  assert.equal(JSON.stringify(area.data).includes('secret'), false);
  assert.equal('sessionId' in data.entries[0], false);
  log.setEnabled(false);
  await log.add(normal);
  assert.equal((await log.read('normal')).entries.length, 1);
});

test('日志最多保留 200 条，worker 重建可恢复普通日志，清空按模式隔离', async () => {
  const area = createStorageArea();
  const log = createShortcutDebug({ sessionArea: area });
  log.setEnabled(true);
  await log.syncSession({ active: true, sessionId: 'session-one' });
  for (let i = 1; i <= 201; i++) await log.add({ ...normal, at: i });
  await log.add(privateEvent);
  assert.equal((await log.read('normal')).entries.length, 199);
  assert.equal((await log.read('normal')).entries[0].at, 3);
  assert.equal((await log.read('incognito')).entries.length, 1);
  const rebuilt = createShortcutDebug({ sessionArea: area });
  await rebuilt.syncSession({ active: true, sessionId: 'session-one' });
  assert.equal((await rebuilt.read('normal')).entries.length, 199);
  await rebuilt.clear('normal');
  assert.equal((await rebuilt.read('normal')).entries.length, 0);
  assert.equal((await rebuilt.read('incognito')).entries.length, 1);
});

test('无痕日志只接受当前会话，结束后清空，清理失败恢复存储后继续重试', async () => {
  const area = createStorageArea();
  const log = createShortcutDebug({ sessionArea: area });
  log.setEnabled(true);
  await log.syncSession({ active: true, sessionId: 'session-one' });
  await log.add(normal);
  await log.add(privateEvent);
  await log.add({ ...privateEvent, sessionId: 'old-session' });
  assert.equal((await log.read('incognito')).entries.length, 1);
  area.control.failWrites = true;
  await log.syncSession({ active: false });
  assert.equal((await log.read('incognito')).entries.length, 0);
  assert.equal((await log.read('normal')).entries.length, 1);
  area.control.failWrites = false;
  await log.syncSession({ active: true, sessionId: 'session-two' });
  assert.equal(JSON.stringify(area.data).includes('session-one'), false);
  const rebuilt = createShortcutDebug({ sessionArea: area });
  await rebuilt.syncSession({ active: true, sessionId: 'session-two' });
  assert.equal((await rebuilt.read('incognito')).entries.length, 0);
});

test('日志存储失败不抛出异常，保留内存日志并明确报告存储问题', async () => {
  const area = createStorageArea();
  area.control.failReads = true;
  area.control.failWrites = true;
  const log = createShortcutDebug({ sessionArea: area });
  log.setEnabled(true);
  await log.add(normal);
  const result = await log.read('normal');
  assert.equal(result.storageError, true);
  assert.equal(result.entries.length, 1);
});

test('首次读取失败后恢复时合并暂存日志，不覆盖原有日志；读取失败不能谎报清空成功', async () => {
  const area = createStorageArea({ 'debug.shortcutLog': [{ ...normal, at: 1 }] });
  const log = createShortcutDebug({ sessionArea: area });
  log.setEnabled(true);
  area.control.failReads = true;
  await log.add({ ...normal, at: 2 });
  assert.equal(area.data['debug.shortcutLog'].length, 1);
  assert.equal((await log.clear('normal')).storageError, true);
  area.control.failReads = false;
  await log.syncSession({ active: false });
  assert.deepEqual((await log.read('normal')).entries.map((entry) => entry.at), [1, 2]);
  assert.equal(area.data['debug.shortcutLog'].length, 2);
});
