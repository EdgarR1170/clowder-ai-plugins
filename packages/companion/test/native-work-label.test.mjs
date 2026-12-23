import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeWorkLabel } from '../src/native-work-label.mjs';

const work = (...active) => ({ scopeId: '0123456789abcdef', revision: 4, active, recent: [] });
const entry = (kind, expiresAt = 10_000) => ({ taskId: kind, nativeTurnId: 'turn', kind, startedAt: 10, expiresAt });

test('the most telling work that is still running is named', () => {
  assert.equal(nativeWorkLabel(work(entry('reasoning'), entry('tool'), entry('screen_read')), 'none', 1_000), '正在查看共享画面');
  assert.equal(nativeWorkLabel(work(entry('reasoning'), entry('workspace_fetch')), 'none', 1_000), '正在处理家里的事务');
});

test('expired, unknown or finished work names nothing', () => {
  assert.equal(nativeWorkLabel(work(entry('tool')), 'tool_running', 10_000), '');
  assert.equal(nativeWorkLabel(work(entry('something_new')), 'none', 1_000), '');
  assert.equal(nativeWorkLabel(work(), 'reasoning', 1_000), '', 'the snapshot decides once the Host sends one');
});

test('a Host without the snapshot still names its coarse activity', () => {
  assert.equal(nativeWorkLabel(undefined, 'reasoning'), '正在思考');
  assert.equal(nativeWorkLabel(null, 'tool_running'), '正在处理');
  assert.equal(nativeWorkLabel(null), '');
});
