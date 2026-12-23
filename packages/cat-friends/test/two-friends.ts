import { type Home, openHome } from './fake-home.ts';
import { startRelay } from './fake-relay.ts';

export async function twoFriends(t: { after(fn: () => unknown): void }, theirOptions = {}) {
  const homes = await twoStrangers(t, {}, theirOptions);
  return { ...homes, ...(await befriend(homes.ours, homes.theirs)) };
}

export async function befriend(ours: Home, theirs: Home) {
  const { code } = await theirs.actions['catFriends.invite'](null, theirs.says('work'));
  const pasted = `喏，我家门牌号抄给你：${code}，明天这时候之前敲门都算数。`;
  const added = await ours.actions['catFriends.add']({ code: pasted }, ours.says('work'));
  if (!('added' in added)) throw new Error('an invite code makes friends at once');
  return { code, added };
}

/** Two homes that have not met. */
export async function twoStrangers(t: { after(fn: () => unknown): void }, ourOptions = {}, theirOptions = {}) {
  const relay = await startRelay();
  const ours = await openHome('河边的猫咖', 'opus56', relay.url, ourOptions);
  const theirs = await openHome('山上的猫咖', 'yanyan', relay.url, theirOptions);
  t.after(async () => {
    await ours.stop();
    await theirs.stop();
    relay.close();
  });
  await online(relay, [ourOptions, theirOptions].filter((o) => !('openDoor' in o)).length);
  const idOf = async (home: Home) => (await home.actions['catFriends.list']({})).ourFriendId ?? '';
  return { relay, ours, theirs, idOf };
}

/** Resolves once the relay sees exactly this many homes. */
export async function online(relay: { online(): number }, count: number) {
  for (let i = 0; i < 400 && relay.online() !== count; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  if (relay.online() !== count) throw new Error(`expected ${count} homes online`);
}

export async function write(home: Home, friend: string, text: string, threadId = 'work', caller = home.says(threadId, 0)) {
  const draft = await home.actions['catFriends.draft']({ friend, text }, caller);
  return { draft, send: (by = home.says(threadId)) => home.actions['catFriends.send']({ draftId: draft.draftId }, by) };
}

export async function until(ready: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 400; i++) {
    if (await ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('waited for something that never happened');
}
