import { openConversation } from './conversation.ts';
import type { CatFriendsHost } from './host.ts';
import { keepExchange, MAX_HOPS } from './letters.ts';
import type { Mailbox } from './mail.ts';
import { clean } from './names.ts';
import { NOT_A_FRIEND, PacketError } from './protocol/packet.ts';
import type { Friend, Link, StateStore } from './state.ts';

const MAX_ELEMENT_BYTES = 64 * 1024;

/** A letter as it reached us, whichever way it came. */
export interface Incoming {
  id: string;
  text: string;
  exchange: Link;
  /** Empty when the friend himself wrote. */
  fromCat: string;
  fromHuman: boolean;
  /** Our cat it is meant for, if it says so. */
  toCat: string;
}

export function readLetter(body: Record<string, unknown>): Incoming {
  const text = String(body.text ?? '').trim();
  const id = String(body.reqId ?? '');
  const exchange = { id: String(body.threadId ?? ''), hop: Number(body.hop) };
  if (!text || !id || !/^[A-Za-z0-9_-]{1,64}$/.test(exchange.id) || !(exchange.hop >= 1 && exchange.hop <= MAX_HOPS)) throw new PacketError('invalid letter');
  return { id, text, exchange, fromCat: clean(body.fromCatName, 48), fromHuman: body.fromHuman === true, toCat: clean(body.toCatName, 48) };
}

/** The Host takes 64 KiB per element and shows one under the other, so a long text is best parted where a line ends. */
export function elementsOf(id: string, text: string) {
  const elements = [];
  for (let rest = text; rest; ) {
    let end = rest.length;
    while (Buffer.byteLength(JSON.stringify({ text: rest.slice(0, end) })) > MAX_ELEMENT_BYTES) end = Math.floor(end * 0.9);
    const line = end < rest.length ? rest.lastIndexOf('\n', end) : -1;
    if (line > 0) end = line;
    else if (end < rest.length && (rest.codePointAt(end - 1) ?? 0) > 0xffff) end--;
    elements.push({ elementId: elements.length ? `${id}.${elements.length}` : id, kind: 'text' as const, payload: { text: rest.slice(0, end) } });
    rest = rest.slice(line > 0 ? end + 1 : end);
  }
  return elements;
}

/** Puts letters from friends into the conversation they belong to. No cat is woken: the next round tells them. */
export class Inbox {
  readonly #host: CatFriendsHost;
  readonly #state: StateStore;
  readonly #mail: Mailbox;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(host: CatFriendsHost, state: StateStore, mail: Mailbox) {
    this.#host = host;
    this.#state = state;
    this.#mail = mail;
  }

  /** Letters are placed one at a time, so a retry never races its first copy. */
  place(deviceId: string, letter: Incoming, receptionCat: string): Promise<void> {
    const placed = this.#tail.then(() => this.#place(deviceId, letter, receptionCat));
    this.#tail = placed.catch(() => {});
    return placed;
  }

  async #place(deviceId: string, { id, text, exchange, fromCat, fromHuman, toCat }: Incoming, receptionCat: string): Promise<void> {
    const state = await this.#state.read();
    const friend = state.friends.find((f) => f.deviceId === deviceId);
    if (!friend) throw new PacketError(NOT_A_FRIEND);
    const receipt = `${deviceId}:${id}`;
    if (state.received.some((r) => r.receipt === receipt)) return;
    const known =
      state.exchanges.find((e) => e.id === exchange.id && e.deviceId === deviceId) ??
      (await this.#state.letters()).find((l) => l.sentAs?.id === exchange.id && l.deviceId === deviceId);
    const threadId = (known && (await this.#existing(known.threadId))) ?? (await this.#friendThread(friend, receptionCat));
    const writer = fromHuman ? `${friend.name}的主人` : `${friend.name}家的${fromCat || '一只猫'}`;
    // An answer to a letter written elsewhere goes to the cat that wrote it, not to the one on duty.
    const catId = known?.threadId === threadId && threadId !== friend.threadId ? known.catId : undefined;
    await this.#state.change((s) => keepExchange(s, { ...exchange, deviceId, threadId, at: Date.now(), heard: true, ...(catId ? { catId } : {}) }));
    const { messageId } = await this.#host.messaging.send({
      threadId,
      idempotencyKey: `cat-friends:${receipt}`,
      identity: 'cat-friends',
      sender: { id: deviceId, name: writer },
      payload: {
        provenance: { epistemicStatus: 'observation' },
        elements: elementsOf(id, `${text}\n\n—— ${writer}${exchange.room ? '（两人小群）' : ''}`),
      },
    });
    // The letter is in the conversation now. Reporting a failure here would make the friend send it twice; what was said
    // in a room we fetch again ourselves, and the Host does not lay it there a second time.
    await this.#state
      .change((s) => void s.received.push({ receipt, messageId, deviceId, threadId, exchangeId: exchange.id, hop: exchange.hop, ...(exchange.room ? { room: true } : {}), fromCat, at: Date.now(), waiting: true, ...(catId ? { catId } : {}) }))
      .catch((error) => {
        if (exchange.room) throw error;
        this.#host.log('error', 'cat friends: could not note a letter that arrived', { error: String(error) });
      });
    await this.#mail
      .keep(deviceId, { id, mine: false, from: fromHuman ? '' : fromCat, to: toCat, text, at: Date.now(), ...(exchange.room ? { room: true } : {}) })
      .catch((error) => this.#host.log('error', 'cat friends: a letter is missing from the page', { error: String(error) }));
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
