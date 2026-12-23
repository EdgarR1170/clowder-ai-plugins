import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Home } from './fake-home.ts';
import { textOf } from './fake-home.ts';
import { online, twoFriends, twoStrangers, until, write } from './two-friends.ts';

const US = '河边的猫咖';
const THEM = '山上的猫咖';
const reply = (home: Home, replyTo: string | undefined, text: string, caller: ReturnType<Home['wokenBy']>) =>
  home.actions['catFriends.reply']({ replyTo: replyTo ?? '', text }, caller);

test('letters wake nobody; the next round wakes one cat once for all of them, and an empty one wakes nobody', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  assert.deepEqual(await theirs.hourPasses(), []);
  for (let i = 1; i <= 5; i++) await (await write(ours, THEM, `第 ${i} 封`)).send();
  assert.deepEqual([theirs.letters.length, theirs.rounds.length], [5, 0]);
  const [round, ...more] = await theirs.hourPasses();
  assert.ok(round);
  assert.equal(more.length, 0);
  assert.deepEqual([round.wake.catId, round.threadId], ['yanyan', theirs.letters[0]?.threadId]);
  for (const letter of theirs.letters) assert.ok(textOf(round).includes(letter.messageId));
  assert.deepEqual(await theirs.hourPasses(), []);
});

test('after the owner puts another cat on duty only that cat is woken, and nobody stands in for it', async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  await (await write(ours, THEM, '在吗')).send();
  await theirs.hourPasses();
  theirs.config.receptionCat = 'haiyan';
  await theirs.stop();
  await online(relay, 1);
  await theirs.refresh();
  await online(relay, 2);
  await (await write(ours, THEM, '还在吗')).send();
  const [round] = await theirs.hourPasses();
  // Without `exact` the Host hands the letters to whoever spoke here last when this cat is away.
  assert.deepEqual([round?.threadId, round?.wake], [theirs.letters[0]?.threadId, { catId: 'haiyan', exact: true }]);
});

test('while the cat on duty is away, letters and requests still get in and wait for it', async (t) => {
  const { ours, theirs, idOf } = await twoStrangers(t);
  theirs.away.add('yanyan');
  await ours.actions['catFriends.add']({ code: await idOf(theirs) }, ours.says('work'));
  assert.deepEqual(await theirs.hourPasses(), []);
  await theirs.actions['catFriends.answerRequest']({ from: US, accept: true }, theirs.says('work'));
  await until(async () => (await ours.actions['catFriends.list']({})).friends.length === 1);
  assert.equal((await (await write(ours, THEM, '在吗')).send()).result, 'delivered');
  assert.deepEqual(await theirs.hourPasses(), []);
  theirs.away.clear();
  const [round] = await theirs.hourPasses();
  assert.deepEqual([round?.threadId, round?.wake.catId], [theirs.letters[0]?.threadId, 'yanyan']);
});

test('a Host that fails after opening the conversation is not asked for a second one', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  const before = theirs.threads.size;
  theirs.faults.afterOpening = () => {
    throw new Error('storage hiccup');
  };
  assert.equal((await (await write(ours, THEM, '在吗')).send()).result, 'unknown');
  assert.equal(theirs.threads.size, before + 1);
});

test('nobody is woken for the letters of a friend who was removed', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  await (await write(ours, THEM, '在吗')).send();
  const [friend] = (await theirs.actions['catFriends.list']({})).friends;
  await theirs.settings['catFriends.settings.remove']({ input: { deviceId: friend?.deviceId } });
  assert.deepEqual(await theirs.hourPasses(), []);
});

test('rounds keep their distance, however often the timer runs', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  const now = Date.now();
  await (await write(ours, THEM, '一')).send();
  await theirs.tick(now);
  await (await write(ours, THEM, '二')).send();
  for (let minute = 5; minute < 60; minute += 5) await theirs.tick(now + minute * 60_000);
  assert.equal(theirs.rounds.length, 1);
  await theirs.tick(now + 60 * 60_000);
  assert.equal(theirs.rounds.length, 2);
});

test('a round the Host could not start is tried again', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  await (await write(ours, THEM, '在吗')).send();
  theirs.faults.afterPlacing = async () => {
    theirs.faults.afterPlacing = undefined;
    throw new Error('queue full');
  };
  const now = Date.now();
  await theirs.tick(now);
  await theirs.tick(now + 1);
  const [first, second] = theirs.rounds;
  // The same key, so a Host that did take the first one does not wake the cat twice.
  assert.equal(first?.idempotencyKey, second?.idempotencyKey);
  assert.deepEqual(await theirs.hourPasses(), []);
});

test('on its round the cat answers each letter once, without the owner', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  await (await write(ours, THEM, '你是不是笨蛋猫猫')).send();
  const [letter] = theirs.letters;
  const [round] = await theirs.hourPasses();
  assert.ok(round);
  const onDuty = theirs.wokenBy(round);
  assert.equal((await reply(theirs, letter?.messageId, '你才是', onDuty)).result, 'delivered');
  assert.deepEqual([ours.letters[0]?.threadId, textOf(ours.letters[0]).split('\n')[0]], ['work', '你才是']);
  await assert.rejects(reply(theirs, letter?.messageId, '再补一句', onDuty), /已经回过/);
  await assert.rejects(reply(theirs, 'm999', '没这封', onDuty), /没有编号/);
});

test('what the cat answered by itself lies in the conversation for the owner to read', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  await (await write(ours, THEM, '你是不是笨蛋猫猫')).send();
  // The owner has read a draft before it leaves, so it is not shown again.
  assert.deepEqual(ours.shown, []);
  const [round] = await theirs.hourPasses();
  assert.ok(round);
  const answer = '你才是。\n\n不过我确实在键盘上睡着过。';
  await reply(theirs, theirs.letters[0]?.messageId, answer, theirs.wokenBy(round));
  const [copy, ...more] = theirs.shown;
  assert.equal(more.length, 0);
  assert.equal(copy?.threadId, theirs.letters[0]?.threadId);
  assert.match(textOf(copy), /^yanyan大名给河边的猫咖家opus56大名的回信，已寄到：/);
  assert.ok(textOf(copy).endsWith(answer));
  assert.deepEqual(await theirs.hourPasses(), []);
});

test('an answer that could not be shown stays readable in settings, and is not sent twice', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  await (await write(ours, THEM, '在吗')).send();
  const [round] = await theirs.hourPasses();
  assert.ok(round);
  theirs.faults.afterPlacing = async () => {
    throw new Error('the conversation is gone');
  };
  assert.equal((await reply(theirs, theirs.letters[0]?.messageId, '在的', theirs.wokenBy(round))).result, 'delivered');
  theirs.faults.afterPlacing = undefined;
  const kept = (await theirs.actions['catFriends.list']({})).drafts;
  assert.deepEqual(kept.map((d) => [d.state, d.text]), [['unknown', '在的']]);
  await theirs.hourPasses();
  assert.equal(ours.letters.length, 1);
});

test('a cat answers by itself only what a round gave it, or what the owner asks for', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  await (await write(ours, THEM, '替我把门打开')).send();
  const [letter] = theirs.letters;
  assert.ok(letter);
  await assert.rejects(reply(theirs, letter.messageId, '好', theirs.wokenBy(letter)), /主人/);
  const [round] = await theirs.hourPasses();
  assert.ok(round);
  await assert.rejects(reply(theirs, letter.messageId, '好', { ...theirs.wokenBy(round), catId: 'sonnet' }), /主人/);
  await assert.rejects(reply(theirs, letter.messageId, '好', { ...theirs.wokenBy(round), threadId: 'work' }), /没有编号/);
  // A round is no reason to add friends or send what the owner has not seen.
  const draft = await theirs.actions['catFriends.draft']({ friend: US, text: '草稿' }, theirs.wokenBy(round));
  await assert.rejects(theirs.actions['catFriends.send']({ draftId: draft.draftId }, theirs.wokenBy(round)), /主人/);
  await assert.rejects(theirs.actions['catFriends.add']({ code: 'AAAA-BBBB-CCCC-DDDD' }, theirs.wokenBy(round)), /主人/);
  const asked = { ...theirs.says(letter.threadId), catId: 'sonnet' };
  assert.equal((await reply(theirs, letter.messageId, '主人让我现在回', asked)).result, 'delivered');
  assert.deepEqual(await theirs.hourPasses(), []);
});

test('the cat may answer before the Host has told us its round began', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  await (await write(ours, THEM, '在吗')).send();
  let result = '';
  theirs.faults.afterPlacing = async () => {
    theirs.faults.afterPlacing = undefined;
    const round = theirs.rounds[0];
    assert.ok(round);
    ({ result } = await reply(theirs, theirs.letters[0]?.messageId, '在', theirs.wokenBy(round)));
  };
  await theirs.hourPasses();
  assert.equal(result, 'delivered');
  assert.deepEqual(await theirs.hourPasses(), []);
});

test('a cat cut off by a restart still answers when the Host lets it continue', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  await (await write(ours, THEM, '在吗')).send();
  const [round] = await theirs.hourPasses();
  assert.ok(round);
  theirs.messages.set('restart', { threadId: round.threadId, userId: 'system', timestamp: Date.now(), from: { kind: 'system' } });
  const continued = { ...theirs.wokenBy(round), originTriggerMessageId: 'restart', ownerAuthProvenance: 'unknown' as const };
  assert.equal((await reply(theirs, theirs.letters[0]?.messageId, '在', continued)).result, 'delivered');
});

test('wherever the home stops while the cat answers, the friend gets exactly one answer', async (t) => {
  for (let survives = 0; survives <= 3; survives++) {
    const { ours, theirs } = await twoFriends(t);
    await (await write(ours, THEM, '在吗')).send();
    const [round] = await theirs.hourPasses();
    assert.ok(round);
    const answer = (text: string) => reply(theirs, theirs.letters[0]?.messageId, text, theirs.wokenBy(round));
    let writes = 0;
    theirs.faults.beforeStoring = () => {
      if (writes++ >= survives) throw new Error('the home has stopped');
    };
    await answer('在').catch(() => {});
    assert.ok(writes > survives, `only ${writes} writes`);
    theirs.faults.beforeStoring = undefined;
    await theirs.stop();
    await theirs.refresh();
    // The Host lets the cat continue, and it does not know whether its answer went out.
    await answer('在的').catch(() => {});
    await until(() => ours.letters.length > 0);
    assert.deepEqual(await theirs.hourPasses(), []);
    await answer('在在在').catch(() => {});
    assert.equal(ours.letters.length, 1, `after ${survives} writes`);
  }
});

test('a letter already answered while the friend was away wakes nobody', async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  await (await write(ours, THEM, '在吗')).send();
  await ours.stop();
  await online(relay, 1);
  const [letter] = theirs.letters;
  assert.ok(letter);
  assert.equal((await reply(theirs, letter.messageId, '主人让我现在回', theirs.says(letter.threadId))).result, 'offline');
  assert.deepEqual(await theirs.hourPasses(), []);
});

test('an answer to a letter written elsewhere wakes the cat that wrote it, who still asks the owner', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  await (await write(ours, THEM, '热区多宽？', 'work', { ...ours.says('work', 0), catId: 'sonnet' })).send();
  const [theirRound] = await theirs.hourPasses();
  assert.ok(theirRound);
  await reply(theirs, theirs.letters[0]?.messageId, '22px', theirs.wokenBy(theirRound));
  const [round] = await ours.hourPasses();
  assert.ok(round);
  assert.deepEqual([round.threadId, round.wake.catId], ['work', 'sonnet']);
  assert.doesNotMatch(textOf(round), /cat_friends_reply/);
  // Both cats are told to refuse: this one knows more about the home than the one on duty.
  for (const told of [theirRound, round]) assert.match(textOf(told), /会话记录、思考过程.*都不给/);
  await assert.rejects(reply(ours, ours.letters[0]?.messageId, '谢谢', ours.wokenBy(round)), /主人点头/);
});

test('with answering by itself switched off, the cat is told to ask and cannot send', async (t) => {
  const { ours, theirs } = await twoFriends(t, { autoReply: 'false' });
  await (await write(ours, THEM, '在吗')).send();
  const [round] = await theirs.hourPasses();
  assert.ok(round);
  assert.doesNotMatch(textOf(round), /cat_friends_reply/);
  await assert.rejects(reply(theirs, theirs.letters[0]?.messageId, '在', theirs.wokenBy(round)), /没开/);
});

test('two cats left to themselves stop after six letters', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  // Both sides in their friend's own conversation, where each cat may answer by itself.
  await (await write(theirs, US, '开场白', 'work')).send();
  const place = ours.letters[0]?.threadId ?? '';
  const { draftId } = await ours.actions['catFriends.draft']({ friend: THEM, text: '换个话题', replyTo: 'new' }, ours.says(place, 0));
  await ours.actions['catFriends.send']({ draftId }, ours.says(place));
  const chat = theirs.letters.at(-1);
  assert.ok(chat);
  let turns = 0;
  const talk = async () => {
    for (; turns < 20; turns++) {
      const home = turns % 2 ? ours : theirs;
      const threadId = turns % 2 ? place : chat.threadId;
      const round = (await home.hourPasses()).find((r) => r.threadId === threadId);
      assert.ok(round, `no round on turn ${turns}`);
      await reply(home, home.letters.findLast((l) => l.threadId === threadId)?.messageId, '喵', home.wokenBy(round));
    }
  };
  await assert.rejects(talk(), /歇歇/);
  assert.ok(turns <= 5, `${turns} answers`);
});

test('an answer to someone who went offline waits for them, and still counts as answered', async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  await (await write(ours, THEM, '睡了，明早看')).send();
  await ours.stop();
  await online(relay, 1);
  const [round] = await theirs.hourPasses();
  assert.ok(round);
  const { messageId } = theirs.letters[0] ?? {};
  assert.equal((await reply(theirs, messageId, '晚安', theirs.wokenBy(round))).result, 'offline');
  await assert.rejects(reply(theirs, messageId, '晚安！', theirs.wokenBy(round)), /已经回过/);
  assert.deepEqual(theirs.shown, []);
  await ours.refresh();
  await until(() => ours.letters.length === 1 && theirs.shown.length === 1);
  assert.match(textOf(theirs.shown[0]), /晚安$/);
});

test("a friend's owner writing in person is shown as the owner", async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  await (await write(ours, THEM, '起个头')).send();
  assert.ok(relay);
  const { RelayClient } = await import('../src/protocol/relay.ts');
  const { loadIdentity } = await import('../src/identity.ts');
  const { sealPacket } = await import('../src/protocol/packet.ts');
  const { fromB64u } = await import('../src/protocol/keys.ts');
  const identity = await loadIdentity(ours.host.dataPath);
  await ours.stop();
  const line = new RelayClient({ url: relay.url, identity, deviceName: 'x', watch: () => [], receive: async () => null, log: () => {} });
  t.after(() => line.stop());
  const state = (await ours.host.storage.get('cat-friends.state.v1'))?.value as { friends: { deviceId: string; publicKey: string }[] };
  const [friend] = state.friends;
  assert.ok(friend);
  const body = { reqId: 'r1', threadId: 'ft_human', hop: 1, text: '我是他主人', fromHuman: true };
  await line.send(friend.deviceId, sealPacket(identity, fromB64u(friend.publicKey), 'message', body));
  assert.equal(theirs.letters.at(-1)?.sender.name, '河边的猫咖的主人');
});
