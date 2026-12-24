import type { CatFriendsHost } from './host.ts';
import type { RoomKey } from './protocol/rooms.ts';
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
  /** What the owner wants our cats to keep in mind with this friend. It never leaves this home. */
  note?: string;
  /** The owner has seen, on the page, what arrived until then. */
  seenAt?: number;
}

/** Where the next letter goes: an exchange of letters, or the room with this ID, which has no last hop. */
export interface Link {
  id: string;
  hop: number;
  room?: true;
}

/** A room for two that a friend opened. */
export interface Room extends RoomKey {
  deviceId: string;
  /** The last thing said there that we have read. */
  seq: number;
}

/** One exchange with a friend. Replies follow it back to the conversation it belongs to. */
export interface Exchange extends Link {
  deviceId: string;
  threadId: string;
  at: number;
  /** The friend has written in it, so there may be something to answer. */
  heard?: boolean;
  /** Our cat that last wrote in it, so an answer goes to the one who asked. */
  catId?: string;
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
  room?: true;
  fromCat: string;
  at: number;
  /** No cat has been told about it yet; the next round does. */
  waiting?: boolean;
  /** The cat to tell, when it is not simply whoever is on duty. */
  catId?: string;
  /** The cat a round gave it to, noted before that cat is woken. It may answer without asking the owner. */
  givenTo?: string;
  /** The cat on duty answered it on its own and the answer left. Until then the answer itself says so: `Letter.answers`. */
  answered?: boolean;
}

/** What the owner told a cat, on the page, to write to a friend. It lets that cat send one letter without showing it first. */
export interface Ask {
  id: string;
  deviceId: string;
  threadId: string;
  catId: string;
  /** Shortened: the whole of it lies in the conversation. */
  text: string;
  at: number;
  /** The letter it asked for has left. Until then the letter itself says so: `Letter.answers`. */
  done?: boolean;
}

/** Someone who asked to be our friend, or whom we asked. */
export interface Request {
  deviceId: string;
  publicKey: string;
  name: string;
  note: string;
  cats: RemoteCat[];
  at: number;
  by: 'them' | 'us';
  /** Ours only: where the owner asked for it. The outcome is reported there. */
  askedIn?: { threadId: string; catId: string };
  outcome?: 'accepted' | 'rejected';
  /** Theirs only: a cat has already passed it on to the owner. */
  told?: boolean;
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
  /** The cat that wrote it. Empty when the owner did. */
  catId: string;
  text: string;
  at: number;
  /** The exchange it continues, settled when it was written. Null starts a new one. */
  exchange: Link | null;
  /** Cleared to leave, but it has not: the friend was offline, or this home stopped. It goes out by itself. */
  queued?: boolean;
  /** What it answers without the owner's go-ahead, by message ID, or the owner's `Ask`. While it is kept, nobody answers that one again. */
  answers?: string;
  /** Where an `unknown` letter went. An answer can arrive before we hear that the letter did. */
  sentAs?: Link;
  /** When it was put in a room, and the last thing we had read there. Gone once we know what became of it, or never will. */
  tried?: { at: number; after: number };
}

export interface State {
  friends: Friend[];
  exchanges: Exchange[];
  received: Received[];
  asks: Ask[];
  invite: { ticket: string; expiresAt: number } | null;
  requests: Request[];
  rooms: Room[];
  lastRoundAt: number;
  /** The conversation where new requests are announced. */
  doorThreadId?: string;
}

const KEY = 'cat-friends.state.v1';
/** Letters have a key each: a Host value holds at most 1 MiB, and saving one must never rewrite another. */
const LETTER = 'cat-friends.letter.v1.';
const LIMITS = { exchanges: 200, received: 500, asks: 100, letters: 200, requests: 50, rooms: 200 };
const EMPTY: State = { friends: [], exchanges: [], received: [], asks: [], invite: null, requests: [], rooms: [], lastRoundAt: 0 };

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

  /** Whatever decides about the new letter sees everything stored before it, and nothing else gets in between. */
  addLetter(write: (state: State, letters: Letter[]) => Letter | Promise<Letter>): Promise<Letter> {
    return this.#exclusive(async () => {
      const letters = await this.letters();
      const letter = await write(await this.read(), letters);
      if (letters.length >= LIMITS.letters)
        throw new Refusal(`没发出的信已经满了 ${LIMITS.letters} 封，这封没有存。请主人到「猫猫好友」设置页删掉不要的`);
      await this.#storage.set(LETTER + letter.id, letter);
      return letter;
    });
  }

  /**
   * Marks a draft as possibly sent before it leaves, so neither a second call nor a crash can send it twice.
   * Nothing else changes yet: a letter that turns out not to have left must leave no trace.
   */
  claim<T extends { sentAs: Link; tried?: Letter['tried'] }>(id: string, plan: (state: State, letter: Letter) => T): Promise<T> {
    return this.#exclusive(async () => {
      const letter = await this.letter(id);
      if (!letter) throw new Refusal('没有这份草稿，或者已经发过了');
      if (letter.state === 'unknown') throw new Refusal('这封信正在发，或者可能已经送到了，不能再发。请先问问对方收到没有');
      const result = plan(await this.read(), letter);
      await this.#storage.set(LETTER + id, { ...letter, state: 'unknown', sentAs: result.sentAs, ...(result.tried ? { tried: result.tried } : {}) });
      return result;
    });
  }

  /**
   * Only for a letter that certainly never left this home. `queued` lets it go by itself once the friend is online.
   * False if the owner deleted it in the meantime.
   */
  release(letter: Letter, queued: boolean): Promise<boolean> {
    return this.#exclusive(async () => {
      if ((await this.letter(letter.id))?.state !== 'unknown') return false;
      await this.#storage.set(LETTER + letter.id, queued ? { ...letter, queued } : letter);
      return true;
    });
  }

  deleteLetter(id: string): Promise<unknown> {
    return this.#exclusive(() => this.#storage.delete(LETTER + id));
  }

  async #write(state: State): Promise<void> {
    state.exchanges = state.exchanges.slice(-LIMITS.exchanges);
    state.received = state.received.slice(-LIMITS.received);
    state.asks = state.asks.slice(-LIMITS.asks);
    state.requests = state.requests.slice(-LIMITS.requests);
    state.rooms = state.rooms.slice(-LIMITS.rooms);
    await this.#storage.set(KEY, state);
  }

  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(work);
    this.#tail = run.catch(() => {});
    return run;
  }
}
