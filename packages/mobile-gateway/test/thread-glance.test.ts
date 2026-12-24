import assert from 'node:assert/strict';
import test from 'node:test';
import type { CatRef } from '../src/model/protocol.ts';
import { glanceFromHost, parseGlanceIds } from '../src/model/thread-glance.ts';
import { DeviceRegistry } from '../src/pairing/devices.ts';
import { call, until } from './https-client.ts';
import { boot, CHILD, msg, state } from './integration-world.ts';

// All ids, names and words here are made up (the repository is public).
const REF = `work:${'a'.repeat(64)}`;
const cat = (catId: string): CatRef => ({ id: catId, name: `示例-${catId}`, model: null, avatarUrl: `/v1/avatars/${catId}` });
const line = { catId: 'opus55', text: '示例：条子接上了。', at: 1795960000100, messageId: 'msg_demo_l1' };
const saved = {
  kind: 'reference',
  title: '示例海报',
  reference: { contentRef: REF, ownerRevision: 2 },
  mediaType: 'text/html',
  messageId: 'msg_demo_w1',
  at: 1795960000200,
};
const carried = { kind: 'artifact', artifact: { id: 'art_demo_1', name: '示例截图.png', kind: 'image' }, messageId: 'msg_demo_w2', at: 1795960000300 };

test('a glance names its cat as the phone does and opens a saved work as the work block a message carries', () => {
  const [item] = glanceFromHost({ items: [{ threadId: 'thread_demo_a', line, work: saved }] }, cat);
  assert.deepEqual(item, {
    conversationId: 'thread_demo_a',
    line: { cat: cat('opus55'), text: line.text, at: line.at, messageId: 'msg_demo_l1' },
    work: {
      title: '示例海报',
      messageId: 'msg_demo_w1',
      at: 1795960000200,
      block: { kind: 'work', contentRef: REF, ownerRevision: 2, title: '示例海报', mediaKind: 'html', mime: 'text/html' },
    },
  });
});

test('a work the message itself carries keeps its name and opens at its message; nothing said is null', () => {
  const [item] = glanceFromHost({ items: [{ threadId: 'thread_demo_b', line: null, work: carried }] }, cat);
  assert.deepEqual(item, { conversationId: 'thread_demo_b', line: null, work: { title: '示例截图.png', messageId: 'msg_demo_w2', at: 1795960000300 } });
});

test('what the gateway cannot read is left out, not guessed', () => {
  const broken = glanceFromHost(
    {
      items: [
        { threadId: 'thread_demo_c', line: { ...line, text: '' }, work: { ...saved, messageId: undefined } },
        { threadId: 'thread_demo_d', line: { ...line, catId: 'ghost' }, work: { ...saved, kind: 'later' } },
        { line, work: saved },
        'not an item',
      ],
    },
    (catId) => (catId === 'ghost' ? null : cat(catId)),
  );
  assert.deepEqual(broken, [
    { conversationId: 'thread_demo_c', line: null, work: null },
    { conversationId: 'thread_demo_d', line: null, work: null },
  ]);
  // A saved work whose reference the phone cannot open still says its name and opens at its message.
  const [loose] = glanceFromHost({ items: [{ threadId: 'thread_demo_e', line: null, work: { ...saved, reference: { contentRef: 'work:bad', ownerRevision: 2 } } }] }, cat);
  assert.deepEqual(loose?.work, { title: '示例海报', messageId: 'msg_demo_w1', at: 1795960000200 });
  assert.deepEqual(glanceFromHost(null, cat), []);
  assert.deepEqual(glanceFromHost({ items: 'none' }, cat), []);
});

test('glance ids are 1–24 distinct conversation ids', () => {
  assert.deepEqual(parseGlanceIds('a,b,a'), ['a', 'b']);
  assert.equal(parseGlanceIds(''), null);
  assert.equal(parseGlanceIds(null), null);
  assert.equal(parseGlanceIds('a,,b'), null);
  assert.equal(parseGlanceIds('a/b'), null);
  assert.equal(parseGlanceIds(Array.from({ length: 25 }, (_, i) => `t${i}`).join(',')), null);
  assert.equal(parseGlanceIds(Array.from({ length: 24 }, (_, i) => `t${i}`).join(','))?.length, 24);
});

test('GET /v1/glance reads the host once for all ids and answers in the phone’s words', async () => {
  const s = state();
  let answer: { status: number; body: unknown } = {
    status: 200,
    body: { items: [{ threadId: CHILD, line: { ...line, catId: 'gemini-neon' }, work: saved }] },
  };
  s.todoRoute = ({ method, path }) => (method === 'GET' && path === '/api/threads/glance' ? answer : undefined);
  const g = await boot(s);
  try {
    const { code } = await new DeviceRegistry(g.storage).createPairCode();
    const paired = await call(g.port, 'POST', '/v1/pair', { body: { code, deviceName: 'Example Phone', platform: 'ios' } });
    const key = paired.body.deviceKey as string;

    const ok = await call(g.port, 'GET', `/v1/glance?ids=${CHILD},thread_demo_gone`, { key });
    assert.equal(ok.status, 200);
    const forwarded = g.upstream.todoCalls.at(-1)!;
    assert.equal(forwarded.path, '/api/threads/glance');
    assert.equal(new URLSearchParams(forwarded.search).get('ids'), `${CHILD},thread_demo_gone`);
    const [item] = ok.body.items as Array<{ conversationId: string; line: { cat: CatRef } | null; work: { block?: { contentRef: string } } }>;
    assert.equal(ok.body.items.length, 1, 'a conversation the host left out stays out');
    assert.equal(item?.conversationId, CHILD);
    assert.equal(item?.line?.cat.id, 'gemini-neon');
    assert.equal(item?.line?.cat.name, '奶盖', 'the cat is named as everywhere else on the phone');
    assert.equal(item?.work.block?.contentRef, REF);

    // A host without the read: the slips stay, without words.
    answer = { status: 404, body: { error: 'not found' } };
    const old = await call(g.port, 'GET', `/v1/glance?ids=${CHILD}`, { key });
    assert.equal(old.status, 200);
    assert.deepEqual(old.body, { items: [] });
    answer = { status: 500, body: { error: 'boom' } };
    assert.equal((await call(g.port, 'GET', `/v1/glance?ids=${CHILD}`, { key })).status, 502);

    const calls = g.upstream.todoCalls.length;
    for (const qs of ['', '?ids=', '?ids=a%2Fb', `?ids=${CHILD}&limit=3`, `?ids=${Array.from({ length: 25 }, (_, i) => `t${i}`).join(',')}`]) {
      assert.equal((await call(g.port, 'GET', `/v1/glance${qs}`, { key })).status, 400, qs);
    }
    assert.equal((await call(g.port, 'GET', `/v1/glance?ids=${CHILD}`)).status, 401);
    assert.equal(g.upstream.todoCalls.length, calls, 'refused requests never reach the host');
  } finally {
    await g.close();
  }
});

test('a cat speaking in a conversation opened from a home star reads home again, so its slip and moon move with it', async () => {
  // CHILD is a moon of MAIN, not a star itself; home data is otherwise read once a minute.
  const g = await boot(state());
  try {
    const { code } = await new DeviceRegistry(g.storage).createPairCode();
    const paired = await call(g.port, 'POST', '/v1/pair', { body: { code, deviceName: 'Example Phone', platform: 'ios' } });
    const key = paired.body.deviceKey as string;
    await call(g.port, 'GET', '/v1/home', { key });
    await new Promise((resolve) => setTimeout(resolve, 1200)); // reads at boot settle
    const reads = g.upstream.constellationReads.length;
    const said = Date.now();
    g.upstream.state.messages.set(CHILD, [...(g.upstream.state.messages.get(CHILD) ?? []), msg(CHILD, 'opus55', said, { content: '示例：第二句。' })]);
    g.upstream.io.to(`thread:${CHILD}`).emit('agent_message', { type: 'done', catId: 'opus55', threadId: CHILD, isFinal: true });
    await until(() => g.upstream.constellationReads.length > reads, 2000);
  } finally {
    await g.close();
  }
});
