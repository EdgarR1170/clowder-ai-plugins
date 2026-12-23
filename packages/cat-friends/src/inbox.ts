import { openConversation } from './conversation.ts';
import type { CatFriendsHost } from './host.ts';
import { keepExchange, MAX_HOPS } from './letters.ts';
import { clean } from './names.ts';
import { NOT_A_FRIEND, PacketError } from './protocol/packet.ts';
import type { Friend, StateStore } from './state.ts';

/** Puts letters from friends into the conversation they belong to. No cat is woken: the next round tells them. */
export class Inbox {
  readonly #host: CatFriendsHost;
  readonly #state: StateStore;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(host: CatFriendsHost, state: StateStore) {
    this.#host = host;
    this.#state = state;
  }

  /** Letters are placed one at a time, so a retry never races its first copy. */
  place(deviceId: string, body: Record<string, unknown>, receptionCat: string): Promise<void> {
    const placed = this.#tail.then(() => this.#place(deviceId, body, receptionCat));
    this.#tail = placed.catch(() => {});
    return placed;
  }

  async #place(deviceId: string, body: Record<string, unknown>, receptionCat: string): Promise<void> {
    const text = String(body.text ?? '').trim();
    const reqId = String(body.reqId ?? '');
    const exchangeId = String(body.threadId ?? '');
    const hop = Number(body.hop);
    if (!text || !reqId || !/^[A-Za-z0-9_-]{1,64}$/.test(exchangeId) || !(hop >= 1 && hop <= MAX_HOPS)) throw new PacketError('invalid letter');
    const state = await this.#state.read();
    const friend = state.friends.find((f) => f.deviceId === deviceId);
    if (!friend) throw new PacketError(NOT_A_FRIEND);
    const receipt = `${deviceId}:${reqId}`;
    if (state.received.some((r) => r.receipt === receipt)) return;
    const known =
      state.exchanges.find((e) => e.id === exchangeId && e.deviceId === deviceId) ??
      (await this.#state.letters()).find((l) => l.sentAs?.id === exchangeId && l.deviceId === deviceId);
    const threadId = (known && (await this.#existing(known.threadId))) ?? (await this.#friendThread(friend, receptionCat));
    const fromCat = clean(body.fromCatName, 48);
    const writer = body.fromHuman === true ? `${friend.name}的主人` : `${friend.name}家的${fromCat || '一只猫'}`;
    // An answer to a letter written elsewhere goes to the cat that wrote it, not to the one on duty.
    const catId = known?.threadId === threadId && threadId !== friend.threadId ? known.catId : undefined;
    await this.#state.change((s) => keepExchange(s, { id: exchangeId, deviceId, threadId, hop, at: Date.now(), heard: true, ...(catId ? { catId } : {}) }));
    const { messageId } = await this.#host.messaging.send({
      threadId,
      idempotencyKey: `cat-friends:${receipt}`,
      identity: 'cat-friends',
      sender: { id: deviceId, name: writer },
      payload: {
        provenance: { epistemicStatus: 'observation' },
        elements: [{ elementId: reqId, kind: 'text', payload: { text: `${text}\n\n—— ${writer}` } }],
      },
    });
    // The letter is in the conversation now. Reporting a failure here would make the friend send it twice.
    await this.#state
      .change((s) => void s.received.push({ receipt, messageId, deviceId, threadId, exchangeId, hop, fromCat, at: Date.now(), waiting: true, ...(catId ? { catId } : {}) }))
      .catch((error) => this.#host.log('error', 'cat friends: could not note a letter that arrived', { error: String(error) }));
  }

  async #existing(threadId: string | undefined): Promise<string | undefined> {
    return threadId && (await this.#host.threads.get(threadId)) ? threadId : undefined;
  }

  async #friendThread(friend: Friend, receptionCat: string): Promise<string> {
    const current = await this.#existing(friend.threadId);
    if (current) return current;
    const id = await openConversation(this.#host, `猫友 · ${friend.name}`, receptionCat);
    await this.#state.change((s) => {
      for (const f of s.friends) if (f.deviceId === friend.deviceId) f.threadId = id;
    });
    return id;
  }
}
