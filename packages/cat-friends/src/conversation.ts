import type { CatFriendsHost } from './host.ts';
import type { Friend, StateStore } from './state.ts';

/**
 * The Host refuses to open a conversation with a cat that is away. A letter must still get in, and waits for it.
 * Only that refusal comes before anything is created; after any other error a second try could open a twin.
 */
export async function openConversation(host: CatFriendsHost, title: string, catId: string): Promise<string> {
  const { id } = await host.threads.create({ title, participants: [catId] }).catch((error: Error) => {
    if (!error.message.includes('unknown or unavailable cat')) throw error;
    return host.threads.create({ title });
  });
  return id;
}

/** The conversation, if it is still there. */
export async function existing(host: CatFriendsHost, threadId: string | undefined): Promise<string | undefined> {
  return threadId && (await host.threads.get(threadId)) ? threadId : undefined;
}

/** A friend's own conversation, opened when it is first needed or no longer there. */
export async function friendConversation(host: CatFriendsHost, state: StateStore, friend: Friend, catId: string): Promise<string> {
  const current = await existing(host, friend.threadId);
  if (current) return current;
  const id = await openConversation(host, `猫友 · ${friend.name}`, catId);
  await state.change((s) => {
    for (const f of s.friends) if (f.deviceId === friend.deviceId) f.threadId = id;
  });
  return id;
}
