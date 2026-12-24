import assert from 'node:assert/strict';
import test from 'node:test';
import { mapBlock } from '../src/model/blocks.ts';
import { mapMessage, type UpstreamMessage } from '../src/model/messages.ts';
import { DeviceRegistry } from '../src/pairing/devices.ts';
import { call } from './https-client.ts';
import { boot, MAIN, state } from './integration-world.ts';

// All ids, names and words here are made up (the repository is public).
const cats = () => ({ name: '宪宪', model: 'Opus 5.5' });

const reply = (over: Partial<UpstreamMessage> = {}): UpstreamMessage => ({
  id: 'msg_demo_0301',
  type: 'assistant',
  from: { kind: 'agent', catId: 'opus55' },
  catId: 'opus55',
  content: '示例：记下来了。',
  timestamp: 1795960000000,
  lifecycle: { kind: 'response', status: 'completed', invocationId: 'inv_demo_0301' },
  ...over,
});

/** A receipt as the host writes it after a matter write: one card, its rows in `meta.memoryGroup`. */
const receiptCard = {
  kind: 'card',
  v: 1,
  id: 'remember-demo-0302',
  title: '这次记忆提交结果',
  meta: {
    kind: 'memory_group',
    memoryGroup: {
      v: 1,
      groupId: 'group_demo_1',
      turnInvocationId: 'inv_demo_0301',
      rows: [
        {
          itemId: 'item_demo_1',
          target: 'matter',
          statusCode: 200,
          status: 'applied',
          resultRef: 'matter_demo_1',
          matterWriteRef: { actorKey: 'agent:opus55', requestId: 'req_demo_1', revision: 3, operation: 'append' },
          turnInvocationId: 'inv_demo_0301',
        },
      ],
    },
  },
};

test('a memory receipt card keeps its meta as written, rows included', () => {
  assert.deepEqual(mapBlock(receiptCard), { kind: 'card', title: '这次记忆提交结果', body: '', meta: receiptCard.meta });
  assert.equal(mapBlock({ ...receiptCard, meta: ['not', 'an', 'object'] })?.kind, 'card');
  assert.equal((mapBlock({ ...receiptCard, meta: ['not', 'an', 'object'] }) as { meta?: unknown }).meta, undefined);
});

test('a cat reply names its turn the way the web does, and whether it can carry the turn’s memory receipts', () => {
  const turn = (over: Partial<UpstreamMessage>) => mapMessage(reply(over), MAIN, cats)?.replyTurn;
  // The turn's response, showing words and nothing but display blocks: it carries the fold.
  assert.deepEqual(turn({}), { invocationId: 'inv_demo_0301', response: true, canHostMemory: true });
  assert.deepEqual(turn({ extra: { rich: { v: 1, blocks: [{ kind: 'html_widget', title: '示例' }, { kind: 'file', fileName: 'a.md' }] } } }), {
    invocationId: 'inv_demo_0301',
    response: true,
    canHostMemory: true,
  });
  // A card or a choice of its own keeps the receipts away.
  assert.equal(turn({ extra: { rich: { v: 1, blocks: [{ kind: 'card', title: '示例' }] } } })?.canHostMemory, false);
  assert.equal(turn({ extra: { rich: { v: 1, blocks: [{ kind: 'interactive', title: '示例' }] } } })?.canHostMemory, false);
  // No words: nothing on screen to sit under.
  assert.equal(turn({ content: '   ', extra: { rich: { v: 1, blocks: [{ kind: 'html_widget', title: '示例' }] } } })?.canHostMemory, false);
  // Without a lifecycle the stream names the turn, and the message is not the turn's response.
  assert.deepEqual(turn({ lifecycle: undefined, extra: { stream: { turnInvocationId: 'inv_demo_0302', invocationId: 'inv_other' } } }), {
    invocationId: 'inv_demo_0302',
    response: false,
    canHostMemory: true,
  });
  assert.equal(turn({ lifecycle: undefined, extra: { stream: { invocationId: 'inv_demo_0303' } } })?.invocationId, 'inv_demo_0303');
  // A lifecycle other than the response, a cross-thread letter and an owner message answer no turn.
  assert.equal(turn({ lifecycle: { kind: 'tool', invocationId: 'inv_demo_0301' } }), undefined);
  assert.equal(turn({ extra: { crossPost: { sourceThreadId: 'thread_demo_other' } } }), undefined);
  assert.equal(turn({ lifecycle: undefined }), undefined);
  const owner = mapMessage(
    { id: 'msg_demo_0300', type: 'user', from: { kind: 'user', userId: 'default-user' }, content: '示例', timestamp: 1, extra: { stream: { invocationId: 'x' } } },
    MAIN,
    cats,
  );
  assert.equal(owner?.replyTurn, undefined);
});

test('GET /v1/memory/matters/:id/write-receipt forwards the two receipt keys and returns the host’s answer as it is', async () => {
  const s = state();
  const snapshot = {
    operation: 'append',
    matter: { matterId: 'matter_demo_1', title: '示例事情页', revision: 3 },
    recordedAt: 1795960000000,
    entries: [{ entryId: 'entry_demo_1', status: 'active', source: { threadId: MAIN, messageId: 'msg_demo_0301' }, sourceStatus: 'current', summary: '示例：记下的一句。', attribution: 'author' }],
    futureField: { kept: true },
  };
  s.todoRoute = ({ method, path, query }) => {
    if (method !== 'GET') return undefined;
    if (path === '/api/memory/matters/matter_demo_1/write-receipt') {
      return query.get('requestId') === 'req_demo_1' ? { status: 200, body: snapshot } : { status: 404, body: { error: 'not found' } };
    }
    if (path === '/api/memory/matters/matter_demo_gone/write-receipt') return { status: 403, body: { error: 'forbidden' } };
    return undefined;
  };
  const g = await boot(s);
  try {
    const { code } = await new DeviceRegistry(g.storage).createPairCode();
    const paired = await call(g.port, 'POST', '/v1/pair', { body: { code, deviceName: 'Example Phone', platform: 'ios' } });
    const key = paired.body.deviceKey as string;
    const path = (id: string, qs: string) => `/v1/memory/matters/${encodeURIComponent(id)}/write-receipt${qs}`;

    const ok = await call(g.port, 'GET', path('matter_demo_1', '?actorKey=agent%3Aopus55&requestId=req_demo_1'), { key });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, snapshot);
    const forwarded = g.upstream.todoCalls.at(-1)!;
    assert.equal(forwarded.path, '/api/memory/matters/matter_demo_1/write-receipt');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(forwarded.search)), { actorKey: 'agent:opus55', requestId: 'req_demo_1' });

    assert.equal((await call(g.port, 'GET', path('matter_demo_1', '?actorKey=a&requestId=other'), { key })).status, 404);
    assert.equal((await call(g.port, 'GET', path('matter_demo_gone', '?actorKey=a&requestId=b'), { key })).status, 403);
    const calls = g.upstream.todoCalls.length;
    for (const qs of ['?actorKey=a', '?requestId=b', '?actorKey=a&requestId=b&limit=5', '']) {
      assert.equal((await call(g.port, 'GET', path('matter_demo_1', qs), { key })).status, 400, qs);
    }
    assert.equal((await call(g.port, 'GET', path('matter\ndemo', '?actorKey=a&requestId=b'), { key })).status, 400);
    assert.equal((await call(g.port, 'GET', path('matter_demo_1', '?actorKey=a&requestId=b'))).status, 401);
    assert.equal(g.upstream.todoCalls.length, calls, 'refused requests never reach the host');
  } finally {
    await g.close();
  }
});
