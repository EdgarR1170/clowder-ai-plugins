import type { Home } from './home.ts';
import type { Inbox } from './inbox.ts';
import { clean } from './names.ts';
import { fromB64u } from './protocol/keys.ts';
import { FriendOfflineError } from './protocol/relay.ts';
import { type ListedRoom, listRooms, openInvitation, openWords, readRoom, sayInRoom, type SealedWords } from './protocol/rooms.ts';
import { Refusal } from './refusal.ts';
import type { Friend, Room } from './state.ts';

/** Two clocks are involved: the relay dates what is said, this home dates its friends. */
const CLOCK_SLACK_MS = 5 * 60_000;

/**
 * From 2.0.51 on, a friend who opens a conversation with us in clowder-ai-air no longer writes letters but talks in a
 * room for two at the relay. What he says there is a letter to us, and its answer goes back into the room.
 * Rooms with anyone else in them, or without a friend, are not entered.
 */
export class Rooms {
  readonly #home: Home;
  readonly #inbox: Inbox;
  #walking: Promise<void> | null = null;
  #again = false;
  /** The relay never replaces an invitation, so there is no use in trying one again. */
  readonly #unopened = new Set<string>();

  constructor(home: Home, inbox: Inbox) {
    this.#home = home;
    this.#inbox = inbox;
  }

  /** Fetches what we have not read yet. If something new is said meanwhile, it goes round once more. */
  catchUp(): Promise<void> {
    this.#again = true;
    this.#walking ??= this.#walk().finally(() => {
      this.#walking = null;
    });
    return this.#walking;
  }

  async #walk(): Promise<void> {
    while (this.#again) {
      this.#again = false;
      if (!this.#home.relay) return;
      try {
        if (!(await this.#home.state.read()).friends.length) return;
        for (const listed of (await this.#listed()) ?? []) await this.#visit(listed).catch((error) => this.#later(error));
      } catch (error) {
        this.#later(error);
      }
    }
  }

  /** The timer comes by again in a few minutes. Only a relay that is away, or a plugin that was just stopped, is nothing to report. */
  #later(error: unknown): void {
    if (error instanceof FriendOfflineError || error instanceof Refusal) return;
    this.#home.host.log('error', 'cat friends: could not read a conversation', { error: String(error) });
  }

  #listed(): Promise<ListedRoom[] | null> {
    const { identity, settings } = this.#home.running();
    return listRooms(settings.relayUrl, identity);
  }

  /** The friend we are alone with in this room, if that is what it is. */
  async #friendIn(listed: ListedRoom | undefined): Promise<Friend | undefined> {
    const { identity } = this.#home.running();
    const others = listed?.members.filter((m) => m.deviceId !== identity.deviceId) ?? [];
    return others.length === 1 ? (await this.#home.state.read()).friends.find((f) => f.deviceId === others[0]?.deviceId) : undefined;
  }

  async #visit(listed: ListedRoom): Promise<void> {
    const friend = await this.#friendIn(listed);
    if (!friend || this.#unopened.has(listed.roomId)) return;
    const { rooms } = await this.#home.state.read();
    const room = rooms.find((r) => r.id === listed.roomId && r.deviceId === friend.deviceId) ?? (await this.#enter(listed, friend));
    if (room && room.seq < listed.latestSeq) await this.#read(room, friend);
  }

  async #enter({ roomId, sealedInvite }: ListedRoom, friend: Friend): Promise<Room | undefined> {
    const { identity, settings } = this.#home.running();
    let room: Room;
    try {
      room = { ...openInvitation(identity, sealedInvite ?? '', fromB64u(friend.publicKey), roomId), deviceId: friend.deviceId, seq: 0 };
    } catch (error) {
      this.#unopened.add(roomId);
      this.#home.host.log('warn', 'cat friends: could not open an invitation', { from: friend.deviceId, error: String(error) });
      return undefined;
    }
    const { name, cats } = await this.#home.card();
    const hello = { v: 1, kind: 'profile', senderName: name, senderCats: cats.map((c) => ({ id: c.id, name: c.name })) };
    await sayInRoom(settings.relayUrl, identity, room, `hello_${identity.deviceId}`, hello);
    await this.#home.state.change((s) => void s.rooms.push(room));
    return room;
  }

  async #read(room: Room, friend: Friend): Promise<void> {
    const { identity, settings } = this.#home.running();
    for await (const said of readRoom(settings.relayUrl, identity, room.id, room.seq)) {
      for (const words of said ?? []) {
        if (words.senderDeviceId === friend.deviceId && Date.parse(words.createdAt) > friend.addedAt - CLOCK_SLACK_MS) await this.#hear(room, friend, words);
      }
      const seq = said?.at(-1)?.seq;
      if (seq) await this.#home.state.change((s) => s.rooms.filter((r) => r.id === room.id).forEach((r) => (r.seq = seq)));
    }
  }

  async #hear(room: Room, friend: Friend, sealed: SealedWords): Promise<void> {
    const { settings } = this.#home.running();
    let words: Record<string, unknown>;
    try {
      words = openWords(room, sealed);
    } catch (error) {
      // What nobody can read must not keep the words after it from arriving.
      this.#home.host.log('warn', 'cat friends: could not read what was said', { from: friend.deviceId, error: String(error) });
      return;
    }
    const text = textOf(words);
    if (words.kind !== 'chat' || !text) return;
    const fromHuman = words.senderKind !== 'cat';
    const letter = { id: sealed.msgId, text, exchange: { id: room.id, hop: 0, room: true as const }, fromCat: fromHuman ? '' : clean(words.catName, 48), fromHuman, toCat: '' };
    await this.#inbox.place(friend.deviceId, letter, settings.receptionCat);
  }

  /**
   * False if the room is no longer between the two of us; then nothing was sent. `admit` runs right before the words
   * leave, and stops them by throwing. The relay goes on taking our words when the friend has left, and shows them to
   * whoever joins, so we look who is there first. He can still leave, or let someone in, right after.
   */
  async say(roomId: string, msgId: string, cat: { id: string; name: string } | null, text: string, admit: () => Promise<unknown>): Promise<boolean> {
    const { identity, settings } = this.#home.running();
    await admit();
    const friend = await this.#friendIn((await this.#present()).find((r) => r.roomId === roomId));
    const room = (await this.#home.state.read()).rooms.find((r) => r.id === roomId && r.deviceId === friend?.deviceId);
    const speaker = cat ? { senderKind: 'cat', catId: cat.id, catName: cat.name } : { senderKind: 'human' };
    const words = { v: 1, kind: 'chat', ...speaker, senderName: settings.homeName, text };
    if (!room) return false;
    await admit();
    return await sayInRoom(settings.relayUrl, identity, room, msgId, words);
  }

  /** Whether something we said after `after` is there. "unsure" if the relay no longer has everything since then. */
  async find(roomId: string, msgId: string, after: number): Promise<'there' | 'missing' | 'unsure'> {
    const { identity, settings } = this.#home.running();
    const listed = (await this.#present()).find((r) => r.roomId === roomId);
    if (!listed) return 'unsure';
    let seen = after;
    let whole = true;
    for await (const said of readRoom(settings.relayUrl, identity, roomId, after)) {
      if (!said) return 'unsure';
      for (const { seq, msgId: id, senderDeviceId } of said) {
        if (id === msgId && senderDeviceId === identity.deviceId) return 'there';
        whole &&= seq === seen + 1;
        seen = seq;
      }
    }
    // A relay that starts to count anew, or has let old words go, cannot tell.
    return whole && listed.latestSeq >= after && seen >= listed.latestSeq ? 'missing' : 'unsure';
  }

  async #present(): Promise<ListedRoom[]> {
    const listed = await this.#listed();
    if (!listed) throw new FriendOfflineError('the relay has no rooms now');
    return listed;
  }
}

function textOf(words: Record<string, unknown>): string {
  const text = String(words.text ?? '').trim();
  const files = Array.isArray(words.files) ? words.files.map((f) => clean(f?.name, 80) || '没有名字') : [];
  const note = files.length ? `（还发来 ${files.length} 个文件，这边看不到：${files.join('、')}）` : '';
  return [text, note].filter(Boolean).join('\n\n');
}
