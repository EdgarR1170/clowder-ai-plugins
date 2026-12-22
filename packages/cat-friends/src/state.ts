import type { CatFriendsHost } from './host.ts';
import { Refusal } from './refusal.ts';

export interface RemoteCat {
  id: string;
  name: string;
  isDefault?: boolean;
}

export interface Friend {
  deviceId: string;
  publicKey: string;
  name: string;
  cats: RemoteCat[];
  addedAt: number;
  /** The conversation that receives this friend's unprompted letters. */
  threadId?: string;
}

/** One exchange with a friend. Replies follow it back to the conversation it belongs to. */
export interface Exchange {
  id: string;
  deviceId: string;
  threadId: string;
  hop: number;
  at: number;
  /** The friend has written in it, so there may be something to answer. */
  heard?: boolean;
  /** We had the last word it allows. It only remains to place letters that were still on their way. */
  spent?: boolean;
}

/** A letter that reached one of our conversations: recognises repeats, and tells which exchange an answer belongs to. */
export interface Received {
  receipt: string;
  messageId: string;
  deviceId: string;
  threadId: string;
  exchangeId: string;
  hop: number;
  fromCat: string;
  at: number;
}

/**
 * A letter of ours that is not known to have arrived. `unknown` means it may have: it stays readable and is never sent again.
 * The ID also travels as the packet's request ID, so both homes recognise a repeat of the same letter.
 */
export interface Letter {
  id: string;
  state: 'draft' | 'unknown';
  deviceId: string;
  to: string;
  toCat: string;
  threadId: string;
  catId: string;
  text: string;
  at: number;
  /** The exchange it continues, settled when it was written. Null starts a new one. */
  exchange: { id: string; hop: number } | null;
  /** Where an `unknown` letter went. An answer can arrive before we hear that the letter did. */
  sentAs?: { id: string; hop: number };
}

export interface State {
  friends: Friend[];
  exchanges: Exchange[];
  received: Received[];
  invite: { ticket: string; expiresAt: number } | null;
}

const KEY = 'cat-friends.state.v1';
/** Letters have a key each: a Host value holds at most 1 MiB, and saving one must never rewrite another. */
const LETTER = 'cat-friends.letter.v1.';
const LIMITS = { exchanges: 200, received: 500, letters: 200 };
const EMPTY: State = { friends: [], exchanges: [], received: [], invite: null };

/** Serializes every read-change-write; the plugin has one running instance. */
export class StateStore {
  #tail: Promise<unknown> = Promise.resolve();
  readonly #storage: CatFriendsHost['storage'];

  constructor(storage: CatFriendsHost['storage']) {
    this.#storage = storage;
  }

  async read(): Promise<State> {
    const saved = (await this.#storage.get(KEY))?.value as Partial<State> | undefined;
    return structuredClone({ ...EMPTY, ...saved });
  }

  change<T>(edit: (state: State) => T | Promise<T>): Promise<T> {
    return this.#exclusive(async () => {
      const state = await this.read();
      const result = await edit(state);
      await this.#write(state);
      return result;
    });
  }

  async letters(): Promise<Letter[]> {
    const entries = Object.entries(await this.#storage.list());
    return entries
      .filter(([key]) => key.startsWith(LETTER))
      .map(([, entry]) => structuredClone(entry.value) as Letter)
      .sort((a, b) => a.at - b.at);
  }

  async letter(id: string): Promise<Letter | null> {
    return structuredClone(((await this.#storage.get(LETTER + id))?.value as Letter | undefined) ?? null);
  }

  addLetter(letter: Letter): Promise<void> {
    return this.#exclusive(async () => {
      if ((await this.letters()).length >= LIMITS.letters)
        throw new Refusal(`没发出的信已经满了 ${LIMITS.letters} 封，这封没有存。请主人到「猫猫好友」设置页删掉不要的`);
      await this.#storage.set(LETTER + letter.id, letter);
    });
  }

  /**
   * Marks a draft as possibly sent before it leaves, so neither a second call nor a crash can send it twice.
   * Nothing else changes yet: a letter that turns out not to have left must leave no trace.
   */
  claim<T extends { sentAs: { id: string; hop: number } }>(id: string, plan: (state: State, letter: Letter) => T): Promise<T> {
    return this.#exclusive(async () => {
      const letter = await this.letter(id);
      if (!letter) throw new Refusal('没有这份草稿，或者已经发过了');
      if (letter.state === 'unknown') throw new Refusal('这封信正在发，或者可能已经送到了，不能再发。请先问问对方收到没有');
      const result = plan(await this.read(), letter);
      await this.#storage.set(LETTER + id, { ...letter, state: 'unknown', sentAs: result.sentAs });
      return result;
    });
  }

  /** Only for a letter that certainly never left this home. False if the owner deleted it in the meantime. */
  release(letter: Letter): Promise<boolean> {
    return this.#exclusive(async () => {
      if ((await this.letter(letter.id))?.state !== 'unknown') return false;
      await this.#storage.set(LETTER + letter.id, letter);
      return true;
    });
  }

  deleteLetter(id: string): Promise<unknown> {
    return this.#exclusive(() => this.#storage.delete(LETTER + id));
  }

  async #write(state: State): Promise<void> {
    state.exchanges = state.exchanges.slice(-LIMITS.exchanges);
    state.received = state.received.slice(-LIMITS.received);
    await this.#storage.set(KEY, state);
  }

  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(work);
    this.#tail = run.catch(() => {});
    return run;
  }
}
