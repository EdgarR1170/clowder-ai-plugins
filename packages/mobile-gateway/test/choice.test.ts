// Task 640 ⑤: choices the cat asks (`interactive` blocks) reach the phone as the host validates them, the answer can stay
// a whisper, and the answered state is saved through the host's block-state write. All ids and words are made up.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { blocksOf, mapBlock } from '../src/model/blocks.ts';
import { mapMessage, type UpstreamMessage } from '../src/model/messages.ts';
import { DeviceRegistry } from '../src/pairing/devices.ts';
import { ASK, bootAsk } from './ask-world.ts';
import { call } from './https-client.ts';
import { boot, MAIN, state } from './integration-world.ts';

const choice = (over: Record<string, unknown> = {}) => ({
  kind: 'interactive',
  v: 1,
  id: 'choice_demo_1',
  interactiveType: 'select',
  title: '示例：先做哪一件',
  description: '示例：选一个就好',
  options: [
    { id: 'a', label: '示例：先写', emoji: '✍️', description: '示例：今天写完' },
    { id: 'b', label: '示例：先审', icon: 'check', group: '示例组' },
    { id: 'c', label: '示例：别的', customInput: true, customInputPlaceholder: '示例：说说看' },
  ],
  ...over,
});

test('a valid choice passes through with the fields the host wrote; one the host would reject stays a placeholder', () => {
  assert.deepEqual(mapBlock(choice({ maxSelect: 2, allowRandom: true, messageTemplate: '示例：{selection}', autoGroup: false, futureField: 1 })), {
    kind: 'interactive',
    id: 'choice_demo_1',
    interactiveType: 'select',
    title: '示例：先做哪一件',
    description: '示例：选一个就好',
    options: [
      { id: 'a', label: '示例：先写', emoji: '✍️', description: '示例：今天写完' },
      { id: 'b', label: '示例：先审', icon: 'check', group: '示例组' },
      { id: 'c', label: '示例：别的', customInput: true, customInputPlaceholder: '示例：说说看' },
    ],
    maxSelect: 2,
    allowRandom: true,
    messageTemplate: '示例：{selection}',
    autoGroup: false,
  });
  const answered = mapBlock(choice({ disabled: true, selectedIds: ['b', 7], groupId: 'group_demo' }));
  assert.equal(answered?.kind, 'interactive');
  assert.deepEqual(answered && 'selectedIds' in answered ? [answered.disabled, answered.selectedIds, answered.groupId] : null, [true, ['b'], 'group_demo']);
  const callback = mapBlock(choice({ options: [{ id: 'x', label: '示例', action: { type: 'callback', endpoint: '/api/demo', payload: { a: 1 } } }] }));
  assert.deepEqual(callback && 'options' in callback ? callback.options : null, [{ id: 'x', label: '示例', action: { type: 'callback', endpoint: '/api/demo' } }]);

  for (const bad of [
    choice({ v: undefined }),
    choice({ id: '' }),
    choice({ interactiveType: 'slider' }),
    choice({ options: [] }),
    choice({ options: [{ id: 'a' }] }),
    choice({ options: [{ id: 'a', label: '示例', description: 3 }] }),
    choice({ maxSelect: 0 }),
    choice({ maxSelect: 1.5 }),
    choice({ allowRandom: 'yes' }),
    choice({ selectedIds: 'a' }),
    choice({ groupId: '' }),
    choice({ title: 5 }),
  ]) {
    assert.deepEqual(mapBlock(bad), { kind: 'unsupported', title: typeof bad.title === 'string' ? bad.title : '选择' }, JSON.stringify(bad));
  }
});

test('the choices of a message bound to a runtime conversation decision are read-only on the phone', () => {
  const bound = blocksOf({ rich: { blocks: [choice()] }, runtimeInteractionCard: { version: 1, interactionId: 'ri_demo', blockId: 'choice_demo_1', requestKind: 'conversation_decision' } });
  assert.equal(bound[0]?.kind === 'interactive' && bound[0].runtimeDecision, true);
  const plain = blocksOf({ rich: { blocks: [choice()] }, runtimeInteractionCard: { requestKind: 'approval' } });
  assert.equal(plain[0]?.kind === 'interactive' && 'runtimeDecision' in plain[0], false);
});

test('a whisper names its recipients on the message; an ordinary message does not', () => {
  const base: UpstreamMessage = {
    id: 'msg_demo_0501',
    type: 'assistant',
    from: { kind: 'agent', catId: 'opus55' },
    catId: 'opus55',
    content: '示例：悄悄问一句',
    timestamp: 1795960000000,
  };
  const cats = () => ({ name: '宪宪', model: 'Opus 5.5' });
  assert.deepEqual(mapMessage({ ...base, visibility: 'whisper', whisperTo: ['opus55', 7 as never, ''] }, MAIN, cats)?.whisperTo, ['opus55']);
  assert.equal(mapMessage({ ...base, whisperTo: ['opus55'] }, MAIN, cats)?.whisperTo, undefined);
});

test('an answer sent as a whisper reaches the host as one; whisperTo cannot go with expectTo or attachments', async (t) => {
  const g = await bootAsk();
  t.after(g.close);
  const clientId = randomUUID();
  const ok = await g.send({ clientId, text: '我选了：示例：先写（示例：先做哪一件）', replyTo: 'm20', mentions: ['opus55'], whisperTo: ['opus55'] });
  assert.equal(ok.status, 202);
  assert.deepEqual(g.upstream.posts.at(-1).body, {
    content: '我选了：示例：先写（示例：先做哪一件）',
    threadId: ASK,
    idempotencyKey: clientId,
    replyTo: 'm20',
    mentions: ['opus55'],
    visibility: 'whisper',
    whisperTo: ['opus55'],
  });
  const posts = g.upstream.posts.length;
  for (const body of [
    { whisperTo: [] },
    { whisperTo: 'opus55' },
    { whisperTo: ['opus55'], expectTo: ['opus55'] },
    { whisperTo: ['opus55'], images: [{ type: 'image/png', data: 'iVBORw0KGgo=' }] },
  ]) {
    const res = await g.send({ clientId: randomUUID(), text: '示例', ...body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal(g.upstream.posts.length, posts, 'refused sends never reach the host');
});

test('PATCH …/messages/:id/block-state saves the answer through the host with the owner’s id, as the web does', async () => {
  const s = state();
  s.todoRoute = ({ method, path, body }) => {
    if (method !== 'PATCH') return undefined;
    if (path === '/api/messages/msg_demo_0502/block-state') return { status: 200, body: { ok: true, echo: body } };
    if (path === '/api/messages/msg_demo_gone/block-state') return { status: 404, body: { error: 'Message not found' } };
    return undefined;
  };
  const g = await boot(s);
  try {
    const { code } = await new DeviceRegistry(g.storage).createPairCode();
    const paired = await call(g.port, 'POST', '/v1/pair', { body: { code, deviceName: 'Example Phone', platform: 'ios' } });
    const key = paired.body.deviceKey as string;
    const path = (conversation: string, message: string) => `/v1/conversations/${encodeURIComponent(conversation)}/messages/${encodeURIComponent(message)}/block-state`;

    const ok = await call(g.port, 'PATCH', path(MAIN, 'msg_demo_0502'), { key, body: { blockId: 'choice_demo_1', selectedIds: ['a', 'c'] } });
    assert.equal(ok.status, 200);
    const forwarded = g.upstream.todoCalls.at(-1)!;
    assert.deepEqual(forwarded.body, { userId: 'default-user', blockId: 'choice_demo_1', disabled: true, selectedIds: ['a', 'c'] });
    assert.ok(forwarded.origin, 'a state change carries the Hub origin');
    assert.equal((await call(g.port, 'PATCH', path(MAIN, 'msg_demo_gone'), { key, body: { blockId: 'b', selectedIds: ['a'] } })).status, 404);

    const calls = g.upstream.todoCalls.length;
    for (const body of [
      { selectedIds: ['a'] },
      { blockId: '', selectedIds: ['a'] },
      { blockId: 'b\nx', selectedIds: ['a'] },
      { blockId: 'b', selectedIds: [] },
      { blockId: 'b', selectedIds: ['a', 'a'] },
      { blockId: 'b', selectedIds: [1] },
      { blockId: 'b', selectedIds: 'a' },
    ]) {
      assert.equal((await call(g.port, 'PATCH', path(MAIN, 'msg_demo_0502'), { key, body })).status, 400, JSON.stringify(body));
    }
    assert.equal((await call(g.port, 'PATCH', path('thread_demo_missing', 'msg_demo_0502'), { key, body: { blockId: 'b', selectedIds: ['a'] } })).status, 404);
    assert.equal((await call(g.port, 'GET', path(MAIN, 'msg_demo_0502'), { key })).status, 405);
    assert.equal((await call(g.port, 'PATCH', path(MAIN, 'msg_demo_0502'), { body: { blockId: 'b', selectedIds: ['a'] } })).status, 401);
    assert.equal(g.upstream.todoCalls.length, calls, 'refused requests never reach the host');
  } finally {
    await g.close();
  }
});
