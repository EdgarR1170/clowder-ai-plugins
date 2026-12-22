import { type Home, openHome } from './fake-home.ts';
import { startRelay } from './fake-relay.ts';

export async function twoFriends(t: { after(fn: () => unknown): void }) {
  const relay = await startRelay();
  const ours = await openHome('河边的猫咖', 'opus56', relay.url);
  const theirs = await openHome('山上的猫咖', 'yanyan', relay.url);
  t.after(async () => {
    await ours.stop();
    await theirs.stop();
    relay.close();
  });
  const { code, added } = await befriend(ours, theirs);
  return { relay, ours, theirs, code, added };
}

export async function befriend(ours: Home, theirs: Home) {
  const { code } = await theirs.actions['catFriends.invite'](null, theirs.says('work'));
  const pasted = `喏，我家门牌号抄给你：${code}，明天这时候之前敲门都算数。`;
  return { code, added: await ours.actions['catFriends.add']({ invite: pasted }, ours.says('work')) };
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
