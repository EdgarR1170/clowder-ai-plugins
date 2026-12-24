// Task 640 ④: HTML widgets reach the phone as the host validates them, without their HTML, and the phone reads one
// widget's page through the gateway when it shows it. All ids and words are made up.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mapBlock } from '../src/model/blocks.ts';
import { DeviceRegistry } from '../src/pairing/devices.ts';
import { call } from './https-client.ts';
import { boot, MAIN, state } from './integration-world.ts';

const widget = (over: Record<string, unknown> = {}) => ({
  kind: 'html_widget',
  v: 1,
  id: 'widget_demo_1',
  title: '示例：今天的进度',
  height: 420,
  html: '<!doctype html><p>示例</p>',
  ...over,
});

test('a valid widget passes through without its HTML; one the host would reject stays a placeholder', () => {
  assert.deepEqual(mapBlock(widget({ home: true, futureField: 1 })), {
    kind: 'html_widget',
    id: 'widget_demo_1',
    title: '示例：今天的进度',
    height: 420,
  });
  assert.deepEqual(mapBlock(widget({ title: undefined, height: undefined })), { kind: 'html_widget', id: 'widget_demo_1' });
  assert.deepEqual(mapBlock(widget({ html: 'x'.repeat(500_000) })), {
    kind: 'html_widget',
    id: 'widget_demo_1',
    title: '示例：今天的进度',
    height: 420,
  });
  for (const over of [
    { v: 2 },
    { id: '' },
    { html: '' },
    { html: 42 },
    { html: 'x'.repeat(500_001) },
    { height: 49 },
    { height: 2001 },
    { height: 300.5 },
    { height: '300' },
  ]) {
    assert.deepEqual(mapBlock(widget(over)), { kind: 'unsupported', title: '示例：今天的进度' }, JSON.stringify(over).slice(0, 80));
  }
  assert.deepEqual(mapBlock(widget({ title: 7 })), { kind: 'unsupported', title: '小工具' });
});

test('GET …/messages/:id/widgets/:blockId reads the page through the host’s block route and passes its answer through', async () => {
  const s = state();
  const page = { threadId: MAIN, messageId: 'msg_demo_0601', block: { id: 'widget_demo_1', kind: 'html_widget', v: 1, html: '<p>示例</p>', height: 420 } };
  s.todoRoute = ({ method, path }) => {
    if (method !== 'GET') return undefined;
    if (path === `/api/threads/${MAIN}/artifacts/msg_demo_0601/blocks/widget_demo_1`) return { status: 200, body: page };
    if (path === `/api/threads/${MAIN}/artifacts/msg_demo_0601/blocks/widget_demo_gone`) {
      return { status: 404, body: { error: 'widget_block_unavailable' } };
    }
    return undefined;
  };
  const g = await boot(s);
  try {
    const { code } = await new DeviceRegistry(g.storage).createPairCode();
    const paired = await call(g.port, 'POST', '/v1/pair', { body: { code, deviceName: 'Example Phone', platform: 'ios' } });
    const key = paired.body.deviceKey as string;
    const path = (conversation: string, message: string, block: string) =>
      `/v1/conversations/${encodeURIComponent(conversation)}/messages/${encodeURIComponent(message)}/widgets/${encodeURIComponent(block)}`;

    const ok = await call(g.port, 'GET', path(MAIN, 'msg_demo_0601', 'widget_demo_1'), { key });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, page);
    const gone = await call(g.port, 'GET', path(MAIN, 'msg_demo_0601', 'widget_demo_gone'), { key });
    assert.equal(gone.status, 404);
    assert.deepEqual(gone.body, { error: 'widget_block_unavailable' });

    const calls = g.upstream.todoCalls.length;
    assert.equal((await call(g.port, 'GET', path(MAIN, 'msg_demo_0601', 'a\nb'), { key })).status, 400);
    assert.equal((await call(g.port, 'GET', path(MAIN, 'a\nb', 'widget_demo_1'), { key })).status, 400);
    assert.equal((await call(g.port, 'GET', path('thread_demo_missing', 'msg_demo_0601', 'widget_demo_1'), { key })).status, 404);
    assert.equal((await call(g.port, 'POST', path(MAIN, 'msg_demo_0601', 'widget_demo_1'), { key, body: {} })).status, 405);
    assert.equal((await call(g.port, 'GET', path(MAIN, 'msg_demo_0601', 'widget_demo_1'))).status, 401);
    assert.equal(g.upstream.todoCalls.length, calls, 'refused requests never reach the host');
  } finally {
    await g.close();
  }
});
