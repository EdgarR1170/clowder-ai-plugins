import { Befriend } from './befriend.ts';
import { Home } from './home.ts';
import type { CatFriendsHost } from './host.ts';
import { loadIdentity } from './identity.ts';
import { Inbox, readLetter } from './inbox.ts';
import { describe } from './letters.ts';
import { Mailbox } from './mail.ts';
import { Page } from './page.ts';
import { Post } from './post.ts';
import { friendIdOf } from './protocol/card.ts';
import { fromB64u } from './protocol/keys.ts';
import { NOT_A_FRIEND, openPacket, PacketError, sealPacket, type WirePacket } from './protocol/packet.ts';
import { RelayClient } from './protocol/relay.ts';
import { Rooms } from './rooms.ts';
import { Rounds } from './rounds.ts';
import { StateStore } from './state.ts';

const PREVIEW = 80;
const DEFAULT_ROUND_MINUTES = 60;

/** The running plugin: keeps the line to the relay and hands each packet to the part it concerns. */
export class CatFriends {
  readonly #home: Home;
  readonly #inbox: Inbox;
  readonly #rooms: Rooms;
  readonly befriend: Befriend;
  readonly post: Post;
  readonly page: Page;
  readonly #rounds: Rounds;

  constructor(host: CatFriendsHost) {
    const state = new StateStore(host.storage);
    const mail = new Mailbox(host.dataPath);
    this.#home = new Home(host, state);
    this.#inbox = new Inbox(host, state, mail);
    this.befriend = new Befriend(this.#home);
    this.#rooms = new Rooms(this.#home, this.#inbox);
    this.post = new Post(this.#home, this.#rooms, mail);
    this.page = new Page(this, this.#home, mail);
    this.#rounds = new Rounds(this.#home);
  }

  failed(problem: string): void {
    this.#home.problem = problem;
  }

  async start(): Promise<void> {
    const home = this.#home;
    const text = async (key: string) => String((await home.host.config.get(key)) ?? '').trim();
    const keys = ['homeName', 'receptionCat', 'relayUrl', 'openDoor', 'autoReply', 'roundMinutes'] as const;
    const [homeName = '', receptionCat = '', relayUrl = '', openDoor, autoReply, roundMinutes] = await Promise.all(keys.map(text));
    this.stop();
    if (!homeName || !receptionCat || !/^https?:\/\//.test(relayUrl)) {
      home.problem = '先填好对方看到的名字、值班猫和中继地址';
      return;
    }
    home.identity ??= await loadIdentity(home.host.dataPath);
    home.settings = {
      homeName,
      receptionCat,
      relayUrl: relayUrl.replace(/\/+$/, ''),
      openDoor: openDoor !== 'false',
      autoReply: autoReply !== 'false',
      roundMinutes: Number(roundMinutes) || DEFAULT_ROUND_MINUTES,
    };
    home.relay = new RelayClient({
      url: home.settings.relayUrl,
      identity: home.identity,
      deviceName: homeName,
      watch: () => home.watched,
      receive: (payload) => this.#receive(payload),
      onPresence: (id, online) => this.#presence(id, online),
      onRooms: () => void this.#rooms.catchUp(),
      log: (level, message, fields) => home.host.log(level, message, fields),
    });
    home.problem = null;
    await home.watch();
    // Others can only reach us while we are connected. With the door shut and nobody to hear from, stay off the relay.
    const { invite } = await home.state.read();
    if (home.settings.openDoor || home.watched.length > 0 || (invite && invite.expiresAt > Date.now())) home.relay.connect().catch(() => {});
  }

  stop(): void {
    this.#home.relay?.stop();
    this.#home.relay = null;
    this.#home.online.clear();
    this.#home.problem = '插件没有在运行';
  }

  /** Runs every few minutes at no model cost: fetches and sends what was waiting, finds out about what nobody confirmed, and starts a round when one is due. */
  async tick(now?: number) {
    await this.#rooms.catchUp();
    await this.post.settle(now);
    await this.post.flush();
    return await this.#rounds.walk(now);
  }

  /** Letters come shortened; name one to read it in full. */
  async list(draftId?: string) {
    const { state, identity, online, problem, relay } = this.#home;
    const { friends, requests } = await state.read();
    const letters = await state.letters();
    return {
      problem: problem ?? relay?.lastError ?? null,
      ourFriendId: identity ? friendIdOf(identity.deviceId) : null,
      friends: friends.map((f) => ({
        name: f.name,
        deviceId: f.deviceId,
        friendId: friendIdOf(f.deviceId),
        online: online.has(f.deviceId),
        cats: f.cats.map((c) => c.name),
        threadId: f.threadId ?? null,
        /** From the owner, for our cats only. */
        ...(f.note ? { ownersNote: f.note } : {}),
        addedAt: f.addedAt,
      })),
      requests: requests
        .filter((r) => !r.outcome)
        .map((r) => ({ from: r.by, name: r.name, deviceId: r.deviceId, friendId: friendIdOf(r.deviceId), note: r.note, at: r.at })),
      drafts: draftId ? letters.filter((l) => l.id === draftId).map((l) => describe(l, friends)) : letters.map((l) => describe(l, friends, PREVIEW)),
    };
  }

  discard(draftId: string): Promise<unknown> {
    return this.#home.state.deleteLetter(draftId);
  }

  async remove(deviceId: string): Promise<void> {
    await this.#home.state.change((s) => {
      s.friends = s.friends.filter((f) => f.deviceId !== deviceId);
      s.exchanges = s.exchanges.filter((e) => e.deviceId !== deviceId);
      for (const r of s.received) if (r.deviceId === deviceId) r.waiting = false;
    });
    this.#home.online.delete(deviceId);
    await this.#home.watch();
  }

  #presence(deviceId: string, online: boolean): void {
    if (!online) return void this.#home.online.delete(deviceId);
    this.#home.online.add(deviceId);
    const failed = (error: unknown) => this.#home.host.log('error', 'cat friends: could not catch up with a friend', { error: String(error) });
    this.befriend.probe(deviceId).then(() => this.post.flush(deviceId)).catch(failed);
  }

  async #receive(payload: unknown): Promise<unknown> {
    const { identity, settings } = this.#home.running();
    const head = payload as WirePacket | null;
    if ((head?.kind as string) === 'card_lookup') return await this.befriend.lookedUp(payload);
    const { friends, requests } = await this.#home.state.read();
    let friend = friends.find((f) => f.deviceId === head?.fromDeviceId);
    const request = requests.find((r) => r.deviceId === head?.fromDeviceId && !r.outcome);
    const known = friend ?? request;
    if (!known && head?.kind !== 'handshake' && head?.kind !== 'friend_request') throw new PacketError(NOT_A_FRIEND);
    const packet = openPacket(identity, payload, known ? fromB64u(known.publicKey) : null);
    const answer = (body: Record<string, unknown>) => sealPacket(identity, packet.fromPublicKey, 'reply', { reqId: packet.body.reqId, ...body });
    const befriended = await this.befriend.receive(packet, friend, request);
    if (befriended) return answer(befriended);
    if (!friend && request?.by === 'us') friend = await this.befriend.spokeUp(packet, request);
    if (!friend) throw new PacketError(NOT_A_FRIEND);
    const card = await this.#home.card();
    if (packet.kind === 'ping') return answer(card);
    if (packet.kind !== 'message') throw new PacketError('unexpected packet');
    await this.#inbox.place(friend.deviceId, readLetter(packet.body), settings.receptionCat);
    return answer({ accepted: true, targetCat: card.cats[0]?.name, cats: card.cats });
  }
}
