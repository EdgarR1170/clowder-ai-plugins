import assert from 'node:assert/strict';
import { test } from 'node:test';
import { friendIdOf, openCard, readFriendId, signCard } from '../src/protocol/card.ts';
import { Identity } from '../src/protocol/keys.ts';
import type { Home } from './fake-home.ts';
import { textOf } from './fake-home.ts';
import { online, twoStrangers, until, write } from './two-friends.ts';

const listed = (home: Home) => home.actions['catFriends.list']({});
const names = async (home: Home) => (await listed(home)).friends.map((f) => f.name);
const settle = async (home: Home, from: string, accept: boolean) => home.actions['catFriends.answerRequest']({ from, accept }, home.says('work'));

test('a friend ID is found in whatever people paste, and an old code is not mistaken for one', () => {
  const id = '1a2b3c4d5e6f7890';
  for (const text of ['1A2B-3C4D-5E6F-7890', `我的猫咖号：1A2B-3C4D-5E6F-7890，快来加我`, `clowder-id:${id}`, '1a2b 3c4d 5e6f 7890'])
    assert.equal(readFriendId(text), id, text);
  for (const text of ['CAT-7259-HYS9', '2026-12-22 14:54', `${id}ff`, '你好']) assert.equal(readFriendId(text), null, text);
  assert.equal(friendIdOf(id), '1A2B-3C4D-5E6F-7890');
});

test('only the key behind an ID can answer for it, and only the question asked', () => {
  const [us, them, liar] = [Identity.generate(), Identity.generate(), Identity.generate()];
  const asked = { deviceId: them.deviceId, nonce: 'n1' };
  assert.deepEqual(openCard(us, signCard(them, us.deviceId, 'card_reply', 'n1'), 'card_reply', asked).fromPublicKey, them.publicKey);
  const forged = { ...signCard(liar, us.deviceId, 'card_reply', 'n1'), fromDeviceId: them.deviceId };
  assert.throws(() => openCard(us, forged, 'card_reply', asked), /invalid sender/);
  assert.throws(() => openCard(us, signCard(liar, us.deviceId, 'card_reply', 'n1'), 'card_reply', asked), /another question/);
  assert.throws(() => openCard(us, signCard(them, us.deviceId, 'card_reply', 'n2'), 'card_reply', asked), /another question/);
  assert.throws(() => openCard(us, { ...signCard(them, us.deviceId, 'card_reply', 'n1'), nonce: 'n2' }, 'card_reply', asked), /signature/);
});

test('asking by ID makes friends once the other owner agrees, and both owners hear about it', async (t) => {
  const { ours, theirs, idOf } = await twoStrangers(t);
  const asked = await ours.actions['catFriends.add']({ code: `加我呀 ${await idOf(theirs)}`, note: '我是河边那家' }, ours.says('work'));
  assert.ok('requested' in asked);
  assert.deepEqual([await names(ours), await names(theirs)], [[], []]);

  const [knock] = await theirs.hourPasses();
  assert.ok(knock);
  assert.equal(theirs.threads.get(knock.threadId)?.title, '猫友 · 好友申请');
  assert.match(textOf(knock), /河边的猫咖.*我是河边那家/);
  assert.deepEqual(await theirs.hourPasses(), []);
  await assert.rejects(theirs.actions['catFriends.answerRequest']({ from: '河边的猫咖', accept: true }, theirs.wokenBy(knock)), /主人/);
  await settle(theirs, '河边的猫咖', true);
  assert.deepEqual([await names(ours), await names(theirs)], [['山上的猫咖'], ['河边的猫咖']]);

  const [news] = await ours.hourPasses();
  assert.ok(news);
  assert.deepEqual([news.threadId, news.wake.catId], ['work', 'opus56']);
  assert.match(textOf(news), /山上的猫咖同意了/);
  assert.deepEqual(await ours.hourPasses(), []);
  assert.equal((await (await write(ours, '山上的猫咖', '终于加上了')).send()).result, 'delivered');
});

test('a no, a change of mind, and two who ask each other', async (t) => {
  const { ours, theirs, idOf } = await twoStrangers(t);
  const [ourId, theirId] = [await idOf(ours), await idOf(theirs)];
  const ask = () => ours.actions['catFriends.add']({ code: theirId }, ours.says('work'));
  await ask();
  await settle(theirs, ourId, false);
  assert.match(textOf((await ours.hourPasses())[0]), /没有同意/);

  await ask();
  const waiting = (await ours.settings['catFriends.settings.list']()).data.rows.find((r) => r.key.startsWith('request:'));
  await ours.settings['catFriends.settings.withdraw']({ input: waiting?.actions?.[0]?.input });
  assert.deepEqual([(await listed(ours)).requests, (await listed(theirs)).requests], [[], []]);
  await assert.rejects(settle(theirs, ourId, true), /撤回/);

  await ask();
  assert.ok('added' in (await theirs.actions['catFriends.add']({ code: ourId }, theirs.says('work'))));
  assert.deepEqual([await names(ours), await names(theirs)], [['山上的猫咖'], ['河边的猫咖']]);
});

test('saying yes to someone who took it back meanwhile makes no friend on either side', async (t) => {
  const { relay, ours, theirs, idOf } = await twoStrangers(t);
  await ours.actions['catFriends.add']({ code: await idOf(theirs) }, ours.says('work'));
  // The withdrawal gets lost on the way.
  await theirs.stop();
  await online(relay, 1);
  const waiting = (await ours.settings['catFriends.settings.list']()).data.rows.find((r) => r.key.startsWith('request:'));
  await ours.settings['catFriends.settings.withdraw']({ input: waiting?.actions?.[0]?.input });
  await theirs.refresh();
  await online(relay, 2);
  await assert.rejects(settle(theirs, '河边的猫咖', true), /撤回/);
  assert.deepEqual([await names(ours), await names(theirs), (await listed(theirs)).requests], [[], [], []]);
});

test('a yes given while the asking home was away reaches it when it comes back', async (t) => {
  const { relay, ours, theirs, idOf } = await twoStrangers(t);
  await ours.actions['catFriends.add']({ code: await idOf(theirs) }, ours.says('work'));
  await ours.stop();
  await online(relay, 1);
  const row = (await theirs.settings['catFriends.settings.list']()).data.rows.find((r) => r.key.startsWith('request:'));
  await theirs.settings['catFriends.settings.accept']({ input: row?.actions?.[0]?.input });
  assert.deepEqual([await names(ours), await names(theirs)], [[], ['河边的猫咖']]);
  await ours.refresh();
  await until(async () => (await names(ours)).length === 1);
  assert.match(textOf((await ours.hourPasses())[0]), /同意了/);
});

test('with the door shut strangers learn nothing, and nobody stays on the relay for them', async (t) => {
  const { relay, ours, theirs, idOf } = await twoStrangers(t, {}, { openDoor: 'false' });
  const theirId = await idOf(theirs);
  await online(relay, 1);
  await assert.rejects(ours.actions['catFriends.add']({ code: theirId }, ours.says('work')), /不在线/);
  await theirs.actions['catFriends.invite'](null, theirs.says('work'));
  await online(relay, 2);
  await assert.rejects(ours.actions['catFriends.add']({ code: theirId }, ours.says('work')), /没让查/);
  assert.deepEqual((await listed(theirs)).requests, []);
  // Going first opens the door for the one we asked.
  await theirs.actions['catFriends.add']({ code: await idOf(ours) }, theirs.says('work'));
  assert.ok('added' in (await ours.actions['catFriends.add']({ code: theirId }, ours.says('work'))));
});
