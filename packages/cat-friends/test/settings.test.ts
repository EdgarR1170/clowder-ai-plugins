import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { validateOperationRowsResult } from '@clowder-ai/plugin-contract';
import { parse } from 'yaml';
import type { Home } from './fake-home.ts';
import { online, twoFriends, write } from './two-friends.ts';

const manifest = parse(await readFile(new URL('../plugin.yaml', import.meta.url), 'utf8'));
type Method = keyof Home['settings'];

/** Calls a settings action and holds its answer to the validator the Host uses: one bad cell blanks the whole page. */
async function page(home: Home, method: Method, input?: Record<string, string>) {
  const operation = manifest.configuration.find((field: { actions?: { action: { method: string } }[] }) =>
    field.actions?.some((a) => a.action.method === method),
  );
  const { data } = await home.settings[method]({ input });
  const checked = validateOperationRowsResult(operation, data);
  assert.ok(checked.valid, JSON.stringify(checked).slice(0, 400));
  return data.rows as { key: string; label: string; detail: string; actions?: { action: string; input: Record<string, string> }[] }[];
}

test('a full letter box can still be opened and emptied, letter by letter', async (t) => {
  const { ours } = await twoFriends(t);
  for (let i = 0; i < 200; i++) await write(ours, '山上的猫咖', `${'喵'.repeat(79)}🐱第 ${i} 封，后面还有字`);
  const full = await page(ours, 'catFriends.settings.letters');
  assert.equal(full.length, 200);
  await page(ours, 'catFriends.settings.list');
  const [first] = full;
  const left = await page(ours, 'catFriends.settings.discard', first?.actions?.[0]?.input);
  assert.deepEqual([left.length, left.some((row) => row.key === first?.key)], [199, false]);
  await write(ours, '山上的猫咖', '腾出来的位置');
  const friend = (await page(ours, 'catFriends.settings.list')).find((row) => row.actions?.length);
  await page(ours, 'catFriends.settings.remove', friend?.actions?.[0]?.input);
  assert.match((await page(ours, 'catFriends.settings.letters'))[0]?.detail ?? '', /只能看/);
});

test('names and errors from outside cannot blank the settings page', async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  const [friend] = ((await theirs.host.storage.get('cat-friends.state.v1'))?.value as { friends: object[] }).friends;
  const cats = Array.from({ length: 50 }, (_, i) => ({ id: `${i}`, name: `${'长'.repeat(31)}🐱` }));
  await theirs.host.storage.set('cat-friends.state.v1', { friends: [{ ...friend, cats }] });
  await theirs.refresh();
  await page(theirs, 'catFriends.settings.list');
  await write(ours, '山上的猫咖', '半个表情\ud83d'.padEnd(90, '。'));
  await page(ours, 'catFriends.settings.letters');
  relay.close();
  await online(relay, 0);
  await page(ours, 'catFriends.settings.list');
});

test('a letter the owner deletes stays deleted, whatever its delivery comes to', async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  // Deleted before it leaves: it does not leave.
  const early = await write(ours, '山上的猫咖', '别发了');
  const caller = ours.says('work');
  let checks = 0;
  const assertCurrent = async () => {
    if (++checks === 3) await page(ours, 'catFriends.settings.discard', { draftId: early.draft.draftId });
  };
  await assert.rejects(early.send({ ...caller, assertCurrent }), /删掉了/);
  assert.equal(theirs.letters.length, 0);
  assert.deepEqual(await page(ours, 'catFriends.settings.letters'), []);

  // Deleted on its way to a friend who turns out to be offline.
  await theirs.stop();
  await online(relay, 1);
  const late = await write(ours, '山上的猫咖', '路上删的');
  relay.faults.onTheWay = async () => void (await page(ours, 'catFriends.settings.discard', { draftId: late.draft.draftId }));
  const outcome = await late.send();
  assert.equal(outcome.result, 'offline');
  assert.doesNotMatch(JSON.stringify(outcome), /草稿还在/);
  assert.deepEqual(await page(ours, 'catFriends.settings.letters'), []);
});
