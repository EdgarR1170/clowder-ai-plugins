import type { CatFriendsHost } from './host.ts';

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
