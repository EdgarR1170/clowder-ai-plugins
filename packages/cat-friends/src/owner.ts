import type { Caller, CatFriendsHost } from './host.ts';
import { Refusal } from './refusal.ts';

/**
 * The owner's own message must have started this very turn. A friend's letter, a timer or another cat never qualifies.
 * Same conditions as the Host's `ownerChat`, which direct tools cannot use. `messaging.get` already hides recalled,
 * deleted and unreadable messages, but not queued ones.
 */
export async function requireOwnerMessage(host: CatFriendsHost, caller: Caller) {
  await caller.assertCurrent();
  const message = caller.originTriggerMessageId ? await host.messaging.get(caller.originTriggerMessageId) : null;
  const thread = await host.threads.get(caller.threadId);
  const direct =
    message?.from?.kind === 'user' &&
    message.from.userId === caller.userId &&
    message.userId === caller.userId &&
    message.threadId === caller.threadId &&
    (message.deliveryStatus === undefined || message.deliveryStatus === 'delivered') &&
    thread?.createdBy === caller.userId &&
    caller.ownerAuthProvenance === 'strict' &&
    caller.toolExecutionPolicy === undefined &&
    caller.source?.kind !== 'adopted_hold';
  if (!direct) throw new Refusal('这一步要主人在这个对话里亲自开口才能做。先结束这一轮，等主人的下一句话');
  await caller.assertCurrent();
  return message;
}
