import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Home, textOf } from './fake-home.ts';
import { openRoom } from './friend-room.ts';
import type { FakeRoom } from './fake-relay.ts';
import { befriend, twoFriends, until } from './two-friends.ts';

const THIRD = '0123456789abcdef';

/** He said something in a room for two, and the cat on duty was sent to look. */
async function asked(t: { after(fn: () => unknown): void }) {
  const { relay, ours, theirs } = await twoFriends(t);
  const room = await openRoom(relay, theirs, ours);
  room.ownerSays('在吗？');
  await until(() => ours.letters.length === 1);
  const [round] = await ours.hourPasses();
  assert.ok(round);
  const members = [...room.kept.members];
  return {
    relay,
    ours,
    theirs,
    room,
    caller: ours.wokenBy(round),
    /** The timer runs, long enough after for the relay to have settled. */
    later: () => ours.tick(Date.now() + 2 * 60_000),
    answer: (text = '在。', caller = ours.wokenBy(round)) => ours.actions['catFriends.reply']({ replyTo: ours.letters[0]?.messageId ?? '', text }, caller),
    said: () => room.fromUs().flatMap((m) => m.text ?? []),
    heLeaves: () => void (room.kept.members = members.slice(1)),
    someoneJoins: () => void (room.kept.members = [...members, THIRD]),
    theTwoOfUs: () => void (room.kept.members = members),
  };
}
const kept = async (home: Home) => (await home.actions['catFriends.list']({})).drafts;

for (const what of ['heLeaves', 'someoneJoins'] as const)
  test(`an answer to a conversation that is no longer between the two of us is not sent, and the cat is told: ${what}`, async (t) => {
    const { ours, answer, said, ...room } = await asked(t);
    // The relay goes on taking our words: we are still a member.
    room[what]();
    await assert.rejects(answer(), /不再只有我们和他.*没有寄出去/);
    assert.deepEqual(said(), []);
    assert.equal((await kept(ours)).length, 0);
  });

test('what was said in a room is never called received, even if he left at the last moment', async (t) => {
  const { ours, caller, answer, heLeaves } = await asked(t);
  let looks = 0;
  const { result } = await answer('在。', { ...caller, assertCurrent: async () => void (++looks === 3 && heLeaves()) });
  assert.equal(looks, 3, 'he leaves after we looked who is there');
  assert.equal(result, 'posted');
  assert.match(textOf(ours.shown[0]), /已发到两人小群/);
  assert.doesNotMatch(textOf(ours.shown[0]), /已寄到/);
});

const NOT_SENT = 'opus56大名给山上的猫咖家主人的回信没有发出去，想让他收到就跟猫说一声：\n\n';

test('with the relay away nothing goes out later by itself: the text lies in the conversation, and the owner can have it answered', async (t) => {
  const { relay, ours, answer, later, said } = await asked(t);
  relay.roomFaults.status = 503;
  await assert.rejects(answer(), /没连上中继.*原文已经写在这个对话里/);
  relay.roomFaults.status = undefined;
  await later();
  assert.deepEqual([said(), await kept(ours), await ours.hourPasses()], [[], [], []]);
  assert.deepEqual(ours.shown.map((l) => textOf(l)), [`${NOT_SENT}在。`]);
  assert.equal((await answer('还在。', ours.says(ours.letters[0]?.threadId ?? ''))).result, 'posted');
  assert.deepEqual(said(), ['还在。']);
});

test('an answer that got lost on the way is not in the room: the conversation says so, once, and nobody is woken', async (t) => {
  const { relay, ours, answer, later, said } = await asked(t);
  relay.roomFaults.noAnswer = 'lost';
  assert.equal((await answer()).result, 'unknown');
  await later();
  await later();
  assert.deepEqual(ours.shown.map((l) => textOf(l)), [`${NOT_SENT}在。`]);
  assert.deepEqual([said(), await kept(ours), await ours.hourPasses()], [[], [], []]);
});

for (const what of ['the letter', 'the friend'] as const)
  test(`the owner deletes ${what} while we look what became of the answer, and that is the end of it`, async (t) => {
    const { relay, ours, answer, later } = await asked(t);
    relay.roomFaults.noAnswer = 'lost';
    await answer();
    const { friends, drafts } = await ours.actions['catFriends.list']({});
    relay.roomFaults.looking = async () => {
      relay.roomFaults.looking = undefined;
      if (what === 'the letter') await ours.settings['catFriends.settings.discard']({ input: { draftId: drafts[0]?.draftId } });
      else await ours.settings['catFriends.settings.remove']({ input: { deviceId: friends[0]?.deviceId } });
    };
    await later();
    assert.equal(relay.roomFaults.looking, undefined);
    await later();
    assert.deepEqual([ours.shown, await ours.hourPasses()], [[], []]);
  });

for (const stays of [true, false])
  test(`an answer the relay took without telling us is found in the room, and not sent again, ${stays ? 'with him there' : 'after he left'}`, async (t) => {
    const { relay, ours, answer, later, said, heLeaves } = await asked(t);
    relay.roomFaults.noAnswer = 'kept';
    assert.equal((await answer()).result, 'unknown');
    await ours.tick(Date.now());
    assert.equal((await kept(ours)).length, 1, 'the relay may still be at it');
    relay.roomFaults.noAnswer = undefined;
    if (!stays) heLeaves();
    // The conversation cannot be written to the first time round.
    ours.faults.afterPlacing = async () => {
      throw new Error('the Host is busy');
    };
    await later();
    ours.faults.afterPlacing = undefined;
    await later();
    await later();
    assert.deepEqual(said(), ['在。']);
    assert.match(textOf(ours.shown[0]), /已发到两人小群/);
    assert.equal(ours.shown.length, 1);
    assert.equal((await kept(ours)).length, 0);
    await assert.rejects(answer('再说一句'), /已经回过了/);
  });

test('wherever the home stops while the cat answers, it is said in the room at most once, and the conversation tells which', async (t) => {
  for (let survives = 0; survives <= 3; survives++) {
    const { ours, answer, later, said } = await asked(t);
    let writes = 0;
    ours.faults.beforeStoring = () => {
      if (writes++ >= survives) throw new Error('the home has stopped');
    };
    await answer().catch(() => {});
    assert.ok(writes > survives, `only ${writes} writes`);
    ours.faults.beforeStoring = undefined;
    await ours.stop();
    await ours.refresh();
    await later();
    // Before the first write there was no answer yet, and the cat goes on where it was.
    if (survives === 0) await answer();
    const sent = survives !== 1;
    assert.deepEqual(said(), sent ? ['在。'] : [], `after ${survives} writes`);
    assert.equal(ours.shown.length, 1, `after ${survives} writes`);
    assert.match(textOf(ours.shown[0]), sent ? /已发到两人小群/ : /没有发出去/);
    assert.equal((await kept(ours)).length, 0);
  }
});

test('what was refused once is not sent later, whoever is in the room by then and whatever fails on the way', async (t) => {
  const { relay, ours, answer, later, said, someoneJoins, theTwoOfUs } = await asked(t);
  relay.roomFaults.status = 503;
  await assert.rejects(answer());
  const { draftId } = await ours.actions['catFriends.draft']({ friend: '山上的猫咖', text: '主人看过的' }, ours.says(ours.letters[0]?.threadId ?? '', 0));
  const send = () => ours.actions['catFriends.send']({ draftId }, ours.says(ours.letters[0]?.threadId ?? ''));
  await assert.rejects(send(), /没连上中继.*草稿还在/);
  relay.roomFaults.status = undefined;
  someoneJoins();
  await assert.rejects(send(), /不再只有我们和他/);
  // Deleting the refused answer fails, as if the home had stopped there.
  ours.faults.beforeStoring = (value) => {
    if (value === undefined) throw new Error('the disk is full');
  };
  await assert.rejects(answer('再试一次'));
  ours.faults.beforeStoring = undefined;
  theTwoOfUs();
  await later();
  await later();
  assert.deepEqual(said(), []);
  assert.deepEqual((await kept(ours)).map((d) => [d.draftId, d.state]), [[draftId, 'draft']]);
  assert.equal((await send()).result, 'posted');
  assert.deepEqual(said(), ['主人看过的']);
});

test('a letter that may have reached a room is not sent again by hand, not even after the friend was removed and added anew', async (t) => {
  const { relay, ours, theirs, later, said } = await asked(t);
  const threadId = ours.letters[0]?.threadId ?? '';
  const { draftId } = await ours.actions['catFriends.draft']({ friend: '山上的猫咖', text: '旧草稿' }, ours.says(threadId, 0));
  const send = () => ours.actions['catFriends.send']({ draftId }, ours.says(threadId));
  relay.roomFaults.noAnswer = 'lost';
  assert.equal((await send()).result, 'unknown');
  relay.roomFaults.noAnswer = undefined;
  await assert.rejects(send(), /不能再发/);
  const { friends } = await ours.actions['catFriends.list']({});
  await ours.settings['catFriends.settings.remove']({ input: { deviceId: friends[0]?.deviceId } });
  await befriend(ours, theirs);
  await later();
  await assert.rejects(send(), /不能再发/);
  assert.deepEqual(said(), []);
  assert.deepEqual((await kept(ours)).map((d) => d.state), ['unknown']);
});

for (const [what, forget] of [
  ['the relay let old words go', (room: FakeRoom) => void room.messages.splice(0, room.messages.length - 1)],
  ['the room is gone', (_: FakeRoom, rooms: Map<string, FakeRoom>) => rooms.clear()],
] as const)
  test(`if nobody can tell whether an answer arrived, it stays listed as unknown and is left alone: ${what}`, async (t) => {
    const { relay, ours, room, answer, later, said } = await asked(t);
    relay.roomFaults.noAnswer = 'kept';
    await answer();
    relay.roomFaults.noAnswer = undefined;
    await ours.stop();
    room.ownerSays('一个月以后');
    forget(room.kept, relay.rooms);
    await ours.refresh();
    await later();
    await later();
    assert.deepEqual(ours.shown.map((l) => textOf(l)), ['不知道opus56大名给山上的猫咖家主人的回信发出去没有，那个两人小群里已经查不到了：\n\n在。']);
    assert.deepEqual((await kept(ours)).map((d) => d.state), ['unknown']);
    if (what !== 'the room is gone') assert.deepEqual(said(), []);
  });
