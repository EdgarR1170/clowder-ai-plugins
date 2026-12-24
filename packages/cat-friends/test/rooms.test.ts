import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textOf } from './fake-home.ts';
import { openRoom } from './friend-room.ts';
import { twoFriends, until } from './two-friends.ts';

test('what a friend says in a conversation he opened with us arrives like a letter, and the answer goes back into it', async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  const room = await openRoom(relay, theirs, ours);
  room.ownerSays('在吗？我是主人本人。');
  await until(() => ours.letters.length === 1);
  const [letter] = ours.letters;
  assert.equal(ours.threads.get(letter?.threadId ?? '')?.title, '猫友 · 山上的猫咖');
  assert.equal(textOf(letter), '在吗？我是主人本人。\n\n—— 山上的猫咖的主人（两人小群）');
  assert.equal(ours.rounds.length, 0, 'nobody is woken before the round');

  const [round] = await ours.hourPasses();
  assert.equal(round?.wake.catId, 'opus56');
  assert.match(textOf(round), /两人小群.*新进群的人看得到/s);
  const packets = relay.packets.length;
  const answered = await ours.actions['catFriends.reply']({ replyTo: letter?.messageId ?? '', text: '在，晒太阳呢。' }, ours.wokenBy(round as never));
  assert.equal(answered.result, 'posted');
  assert.equal(relay.packets.length, packets, 'not sent as a letter: he is not looking there');
  const [hello, answer] = room.fromUs();
  assert.deepEqual(hello, { msgId: hello?.msgId, v: 1, kind: 'profile', senderName: '河边的猫咖', senderCats: [{ id: 'opus56', name: 'opus56大名' }] });
  assert.deepEqual([answer?.kind, answer?.senderKind, answer?.senderName, answer?.catName, answer?.text], ['chat', 'cat', '河边的猫咖', 'opus56大名', '在，晒太阳呢。']);
  assert.match(textOf(ours.shown[0]), /^opus56大名给山上的猫咖家主人的回信，已发到两人小群（以后进群的人也看得到）：\n\n在，晒太阳呢。$/);
  await assert.rejects(ours.actions['catFriends.reply']({ replyTo: letter?.messageId ?? '', text: '再说一句' }, ours.wokenBy(round as never)), /已经回过了/);
});

test('words said while we were away are fetched later, once', async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  await ours.stop();
  const room = await openRoom(relay, theirs, ours);
  for (let i = 1; i <= 130; i++) room.catSays('砚砚', `第 ${i} 句`);
  await ours.refresh();
  await until(() => ours.letters.length === 130);
  await ours.tick(Date.now());
  assert.equal(ours.letters.length, 130);
  assert.equal(textOf(ours.letters[129]), '第 130 句\n\n—— 山上的猫咖家的砚砚（两人小群）');
  assert.equal(room.fromUs().length, 1, 'we introduce ourselves once');
});

test('a conversation has no last letter: it goes on past the limit of an exchange', async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  const room = await openRoom(relay, theirs, ours);
  for (let i = 1; i <= 8; i++) {
    room.ownerSays(`问 ${i}`);
    await until(() => ours.letters.length === i);
    const [round] = await ours.hourPasses();
    await ours.actions['catFriends.reply']({ replyTo: ours.letters[i - 1]?.messageId ?? '', text: `答 ${i}` }, ours.wokenBy(round as never));
  }
  assert.equal(room.fromUs().at(-1)?.text, '答 8');
});

test('rooms of three, strangers and forged words stay out', async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  await ours.stop();
  const crowd = await openRoom(relay, theirs, ours, { alsoIn: ['0123456789abcdef'] });
  crowd.ownerSays('三个人的群');
  const swapped = await openRoom(relay, theirs, ours);
  const other = await openRoom(relay, theirs, ours);
  swapped.kept.invites = other.kept.invites;
  swapped.ownerSays('邀请是另一个房间的');
  other.put({ v: 1, kind: 'chat', senderKind: 'human', text: '中继说这是别人发的' }, '0123456789abcdef');
  other.kept.messages.push({ ...other.ownerSays('会被改掉'), seq: 3, msgId: 'gm_x', ct: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' });
  other.put({ v: 1, kind: 'rename', groupName: '新名字' });
  other.ownerSays('真的', { files: [{ name: '雪.png' }, { name: '脚印.png' }] });
  await ours.refresh();
  await until(() => ours.letters.length === 2);
  await ours.tick(Date.now());
  assert.deepEqual(ours.letters.map((l) => textOf(l).split('\n\n——')[0]), ['会被改掉', '真的\n\n（还发来 2 个文件，这边看不到：雪.png、脚印.png）']);
  assert.equal(crowd.fromUs().length + swapped.fromUs().length, 0);

  const { friends } = await ours.actions['catFriends.list']({});
  await ours.settings['catFriends.settings.remove']({ input: { deviceId: friends[0]?.deviceId } });
  other.ownerSays('删掉以后说的');
  await ours.tick(Date.now());
  assert.equal(ours.letters.length, 2);
});

test('a very long thing he says arrives whole, and so does what he says after it', async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  const room = await openRoom(relay, theirs, ours);
  const book = '书'.repeat(22_000);
  const chapters = Array.from({ length: 12 }, (_, i) => `第 ${i} 章 ${'字'.repeat(2_000)}`).join('\n');
  const oneLetter = `e${'\u0301'.repeat(40_000)}`;
  for (const text of [book, chapters, '😺'.repeat(20_000), oneLetter, '看完了吗']) room.ownerSays(text);
  await until(() => ours.letters.length === 5);
  const [first, second, cats, accents, last] = ours.letters.map((l) => textOf(l).split('\n\n——')[0]);
  assert.equal(first?.replaceAll('\n', ''), book);
  assert.equal(second, chapters);
  assert.equal(cats?.replaceAll('\n', ''), '😺'.repeat(20_000));
  assert.equal(accents?.replaceAll('\n', ''), oneLetter);
  assert.equal(last, '看完了吗');
});

test('trouble with one conversation does not hold up the others, and is over when it is over', async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  await ours.stop();
  const [one, other] = [await openRoom(relay, theirs, ours), await openRoom(relay, theirs, ours)];
  one.ownerSays('卡住的');
  other.ownerSays('没卡的');
  ours.faults.beforeStoring = (value) => {
    if ((value as { received?: { exchangeId: string }[] })?.received?.some((r) => r.exchangeId === one.id)) throw new Error('the disk is full');
  };
  await ours.refresh();
  await until(() => ours.letters.length === 2);
  await ours.tick(Date.now());
  ours.faults.beforeStoring = undefined;
  await ours.tick(Date.now());
  assert.equal(ours.letters.length, 2, 'the letter already in the conversation is not laid there again');
  const stuck = ours.letters.find((l) => textOf(l).startsWith('卡住的'));
  const [round] = await ours.hourPasses();
  assert.match(textOf(round), new RegExp(`编号 ${stuck?.messageId}，`));
  await ours.actions['catFriends.reply']({ replyTo: stuck?.messageId ?? '', text: '收到' }, ours.wokenBy(round as never));
  assert.equal(one.fromUs().at(-1)?.text, '收到');
});

test('a relay without rooms is left alone', async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  relay.roomFaults.status = 501;
  await ours.tick(Date.now());
  const draft = await theirs.actions['catFriends.draft']({ friend: '河边的猫咖', text: '普通的信' }, theirs.says('work', 0));
  await theirs.actions['catFriends.send']({ draftId: draft.draftId }, theirs.says('work'));
  await until(() => ours.letters.length === 1);
});
