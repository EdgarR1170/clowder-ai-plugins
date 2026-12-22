import { randomBytes } from 'node:crypto';
import type { Caller, CatFriendsHost } from './host.ts';
import { loadIdentity } from './identity.ts';
import { Inbox } from './inbox.ts';
import { chooseExchange, describe, nextHop, noteSent, statusOf } from './letters.ts';
import { clean, findFriend, readCats } from './names.ts';
import { requireOwnerMessage } from './owner.ts';
import { type Invite, lookupId, newShortCode, openInvite, readInvite, sealInvite } from './protocol/invite.ts';
import { b64u, deviceIdOf, fingerprint, fromB64u, Identity, newId, sha256 } from './protocol/keys.ts';
import { type OpenedPacket, openPacket, PacketError, type PacketKind, sealPacket, type WirePacket } from './protocol/packet.ts';
import { DeliveryUnknownError, FriendOfflineError, getInvite, InviteUnavailableError, putInvite, RefusedError, RelayClient } from './protocol/relay.ts';
import { Refusal } from './refusal.ts';
import { type Friend, type Letter, StateStore } from './state.ts';

const INVITE_TTL_SECONDS = 24 * 60 * 60;
const MAX_TEXT = 20_000;
const PREVIEW = 80;

interface Settings {
  homeName: string;
  receptionCat: string;
  relayUrl: string;
}

export class CatFriends {
  readonly #host: CatFriendsHost;
  readonly #state: StateStore;
  readonly #online = new Set<string>();
  #identity: Identity | null = null;
  #settings: Settings | null = null;
  #relay: RelayClient | null = null;
  #watched: string[] = [];
  readonly #inbox: Inbox;
  problem: string | null = '还没启动';

  constructor(host: CatFriendsHost) {
    this.#host = host;
    this.#state = new StateStore(host.storage);
    this.#inbox = new Inbox(host, this.#state);
  }

  async start(): Promise<void> {
    const text = async (key: string) => String((await this.#host.config.get(key)) ?? '').trim();
    const [homeName, receptionCat, relayUrl] = await Promise.all([text('homeName'), text('receptionCat'), text('relayUrl')]);
    this.stop();
    if (!homeName || !receptionCat || !/^https?:\/\//.test(relayUrl)) {
      this.problem = '先填好对方看到的名字、负责收信的猫和中继地址';
      return;
    }
    this.#identity ??= await loadIdentity(this.#host.dataPath);
    this.#settings = { homeName, receptionCat, relayUrl: relayUrl.replace(/\/+$/, '') };
    this.#relay = new RelayClient({
      url: this.#settings.relayUrl,
      identity: this.#identity,
      deviceName: homeName,
      watch: () => this.#watched,
      receive: (payload) => this.#receive(payload),
      onPresence: (id, online) => (online ? this.#online.add(id) : this.#online.delete(id)),
      log: (level, message, fields) => this.#host.log(level, message, fields),
    });
    this.problem = null;
    await this.#watchFriends();
    // Friends, and anyone holding our invite, can only reach us while we are connected. With nobody to hear from, stay off the relay.
    const { invite } = await this.#state.read();
    if (this.#watched.length > 0 || (invite && invite.expiresAt > Date.now())) this.#relay.connect().catch(() => {});
  }

  stop(): void {
    this.#relay?.stop();
    this.#relay = null;
    this.#online.clear();
    this.problem = '插件没有在运行';
  }

  /** Letters come shortened; name one to read it in full. */
  async list(draftId?: string) {
    const { friends } = await this.#state.read();
    const letters = await this.#state.letters();
    return {
      problem: this.problem ?? this.#relay?.lastError ?? null,
      fingerprint: this.#identity ? fingerprint(this.#identity.deviceId) : null,
      friends: friends.map((f) => ({
        name: f.name,
        deviceId: f.deviceId,
        fingerprint: fingerprint(f.deviceId),
        online: this.#online.has(f.deviceId),
        cats: f.cats.map((c) => c.name),
        threadId: f.threadId ?? null,
        addedAt: f.addedAt,
      })),
      drafts: draftId ? letters.filter((l) => l.id === draftId).map((l) => describe(l, friends)) : letters.map((l) => describe(l, friends, PREVIEW)),
    };
  }

  async add(text: string, caller: Caller) {
    const owner = () => requireOwnerMessage(this.#host, caller);
    await owner();
    const { relay, identity, settings } = this.#running();
    const input = readInvite(text);
    if (!input) throw new Refusal('没找到邀请码。它长这样：CAT-XXXX-XXXX');
    const used = '这个邀请码已经用过、过期或被换掉了，请朋友再发一个';
    const find = (code: string) =>
      getInvite(settings.relayUrl, lookupId(code)).catch((error: Error) => {
        throw new Refusal(error instanceof InviteUnavailableError ? used : '现在连不上中继，查不了邀请码。邀请码没有用掉，过会儿再试');
      });
    const invite: Invite = input.kind === 'offline' ? input.invite : openInvite(input.code, await find(input.code));
    if (invite.relayUrl && invite.relayUrl !== settings.relayUrl) throw new Refusal(`对方用的是另一个中继：${clean(invite.relayUrl, 200)}`);
    const deviceId = deviceIdOf(invite.publicKey);
    if (deviceId === identity.deviceId) throw new Refusal('这是自己家的邀请码');
    const hello = { reqId: newId('cf_'), code: invite.ticket, ...(await this.#card()) };
    const reply = await this.#ask(relay, invite.publicKey, 'handshake', hello, owner).catch((error: Error) => {
      if (error instanceof RefusedError) throw new Refusal(used);
      if (error instanceof FriendOfflineError) throw new Refusal('对方现在不在线。等他开着猫咖时再加，邀请码还能用');
      if (error instanceof DeliveryUnknownError) throw new Refusal('没等到对方确认，可能已经加上了。先请朋友看看好友里有没有我们，再决定要不要新邀请码');
      throw error;
    });
    const friend = await this.#remember(invite.publicKey, reply.body, invite.name);
    this.#online.add(deviceId);
    return { added: friend.name, cats: friend.cats.map((c) => c.name), fingerprint: fingerprint(deviceId) };
  }

  async invite(caller: Caller) {
    await requireOwnerMessage(this.#host, caller);
    const { relay, identity, settings } = this.#running();
    const code = newShortCode();
    const ticket = b64u(randomBytes(16));
    const blob = sealInvite(code, { publicKey: identity.publicKey, ticket, relayUrl: settings.relayUrl, name: settings.homeName });
    const unreachable = () => {
      throw new Refusal('现在连不上中继，邀请码没有生成。过会儿再试');
    };
    await relay.connect().catch(unreachable);
    await requireOwnerMessage(this.#host, caller);
    const deleteHash = sha256(randomBytes(16)).toString('hex');
    await putInvite(settings.relayUrl, lookupId(code), { blob, deleteHash, ttlSec: INVITE_TTL_SECONDS }).catch(unreachable);
    const expiresAt = Date.now() + INVITE_TTL_SECONDS * 1000;
    await this.#state.change((s) => void (s.invite = { ticket, expiresAt }));
    return { code, expiresAt };
  }

  async draft(input: { friend: string; toCat?: string; text: string; replyTo?: string }, caller: Caller) {
    const text = input.text.trim().toWellFormed();
    if (!text || text.length > MAX_TEXT) throw new Refusal('信是空的，或者太长了');
    const state = await this.#state.read();
    const friend = findFriend(state.friends, input.friend);
    const { exchange, writtenBy } = chooseExchange(state, friend, caller, input.replyTo?.trim());
    const wanted = input.toCat?.trim();
    const cat = friend.cats.find((c) => c.name === wanted) ?? friend.cats.find((c) => c.isDefault) ?? friend.cats[0];
    if (wanted && wanted !== writtenBy && wanted !== cat?.name) throw new Refusal(`${friend.name}家没有公开叫「${wanted}」的猫`);
    const letter: Letter = {
      id: newId('d_'),
      state: 'draft',
      deviceId: friend.deviceId,
      to: friend.name,
      toCat: wanted || writtenBy || cat?.name || '',
      threadId: caller.threadId,
      catId: caller.catId,
      text,
      at: Date.now(),
      exchange,
    };
    await this.#state.addLetter(letter);
    return { draftId: letter.id, to: letter.to, toCat: letter.toCat, text, sent: false, next: '把原文给主人看，等主人说发再调 cat_friends_send' };
  }

  async send(draftId: string, caller: Caller) {
    const owner = () => requireOwnerMessage(this.#host, caller);
    const said = await owner();
    const { relay } = this.#running();
    const catId = (await this.#state.letter(draftId))?.catId;
    const card = await this.#card(catId);
    const { letter, friend, sentAs } = await this.#state.claim(draftId, (state, letter) => {
      if (letter.threadId !== caller.threadId) throw new Refusal('草稿是在另一个对话里写的，要在那里发');
      if (said.timestamp <= letter.at) throw new Refusal('主人还没看过这份草稿。先给主人看原文，等主人回话');
      const friend = state.friends.find((f) => f.deviceId === letter.deviceId);
      if (!friend || statusOf(letter, state.friends) === 'archived') throw new Refusal('写完这封信以后，这位好友被删除过。信只能看，要发请重新起草');
      return { letter, friend, sentAs: nextHop(state, letter) };
    });
    // Settings can change while the relay connects, and the owner can take the message back.
    const stillWanted = async () => {
      await owner();
      const { friends } = await this.#state.read();
      const kept = (await this.#state.letter(draftId)) && friends.some((f) => f.deviceId === friend.deviceId && f.addedAt === friend.addedAt);
      if (!kept) throw new Refusal('这封信或这位好友刚在设置页删掉了，信没有发');
    };
    const left = (arrived: boolean) =>
      this.#state
        .change((s) => noteSent(s, letter, sentAs))
        .then(() => (arrived ? this.#state.deleteLetter(draftId) : undefined))
        .catch((error) => this.#host.log('error', 'cat friends: a letter that left stays listed as unknown', { error: String(error) }));
    const unknown = async (why: string) => {
      await left(false);
      return { result: 'unknown', to: friend.name, draftId, note: `${why}。信可能已经送到，留作待核实，不能再发` };
    };
    try {
      const body = {
        reqId: letter.id,
        threadId: sentAs.id,
        hop: sentAs.hop,
        fromCatName: card.author,
        toCatName: letter.toCat,
        text: letter.text,
        senderName: card.name,
        senderCats: card.cats,
      };
      const reply = await this.#ask(relay, fromB64u(friend.publicKey), 'message', body, stillWanted);
      if (reply.body.accepted !== true) return await unknown('对方没有确认收下');
      this.#online.add(friend.deviceId);
      await left(true);
      return { result: 'delivered', to: friend.name, toCat: String(reply.body.targetCat ?? letter.toCat) };
    } catch (error) {
      if (error instanceof DeliveryUnknownError) return await unknown('没等到对方确认');
      if (error instanceof RefusedError) return await unknown(`${friend.name}家回了个错误，也许已经把我们删了`);
      // Everything else happened before the letter left.
      const kept = await this.#state.release(letter);
      if (!(error instanceof FriendOfflineError)) throw error;
      this.#online.delete(friend.deviceId);
      return { result: 'offline', to: friend.name, draftId, note: `对方不在线，或者我们没连上中继。信没有送出去，${kept ? '草稿还在，主人说再发时可以重试' : '草稿也已经被主人在设置页删掉了'}` };
    }
  }

  discard(draftId: string): Promise<unknown> {
    return this.#state.deleteLetter(draftId);
  }

  async remove(deviceId: string): Promise<void> {
    await this.#state.change((s) => {
      s.friends = s.friends.filter((f) => f.deviceId !== deviceId);
      s.exchanges = s.exchanges.filter((e) => e.deviceId !== deviceId);
    });
    this.#online.delete(deviceId);
    await this.#watchFriends();
  }

  #running() {
    if (!this.#relay || !this.#identity || !this.#settings) throw new Refusal(`猫猫好友没在运行：${this.problem}`);
    return { relay: this.#relay, identity: this.#identity, settings: this.#settings };
  }

  /** What friends learn about this home: its name and the one cat that receives letters. */
  async #card(author?: string) {
    const { settings } = this.#running();
    // Several cats can share a breed name; friends should see what this one is actually called.
    const label = async (catId: string) => {
      const member = await this.#host.members?.get(catId);
      return member?.nickname ?? member?.displayName ?? catId;
    };
    const name = await label(settings.receptionCat);
    return {
      name: settings.homeName,
      deviceName: settings.homeName,
      cats: [{ id: settings.receptionCat, name, isDefault: true }],
      author: author && author !== settings.receptionCat ? await label(author) : name,
    };
  }

  async #ask(
    relay: RelayClient,
    publicKey: Buffer,
    kind: PacketKind,
    body: { reqId: string } & Record<string, unknown>,
    admit: () => Promise<unknown>,
  ): Promise<OpenedPacket> {
    const { identity } = this.#running();
    const answer = await relay.send(deviceIdOf(publicKey), sealPacket(identity, publicKey, kind, body), admit);
    try {
      const reply = openPacket(identity, answer, publicKey);
      if (reply.kind === 'reply' && reply.body.reqId === body.reqId) return reply;
    } catch (error) {
      this.#host.log('warn', 'cat friends: unreadable reply', { error: String(error) });
    }
    throw new DeliveryUnknownError('对方的回执验不过');
  }

  async #receive(payload: unknown): Promise<WirePacket> {
    const { identity } = this.#running();
    const { friends } = await this.#state.read();
    const friend = friends.find((f) => f.deviceId === (payload as WirePacket | null)?.fromDeviceId);
    const knock = (payload as WirePacket | null)?.kind === 'handshake';
    if (!friend && !knock) throw new PacketError('not a friend');
    const packet = openPacket(identity, payload, friend ? fromB64u(friend.publicKey) : null);
    const answer = (body: Record<string, unknown>) =>
      sealPacket(identity, packet.fromPublicKey, 'reply', { reqId: packet.body.reqId, ...body });
    const { author: _author, ...card } = await this.#card();
    if (packet.kind === 'handshake') {
      await this.#redeem(String(packet.body.code ?? ''));
      await this.#remember(packet.fromPublicKey, packet.body, '');
      return answer(card);
    }
    if (packet.kind === 'ping') return answer(card);
    if (packet.kind !== 'message' || !friend) throw new PacketError('unexpected packet');
    await this.#inbox.place(friend.deviceId, packet.body, this.#running().settings.receptionCat);
    return answer({ accepted: true, targetCat: card.cats[0]?.name, cats: card.cats });
  }

  #redeem(ticket: string): Promise<void> {
    return this.#state.change((s) => {
      if (!s.invite || s.invite.ticket !== ticket || s.invite.expiresAt < Date.now()) throw new PacketError('invite not valid');
      s.invite = null;
    });
  }

  async #remember(publicKey: Buffer, body: Record<string, unknown>, fallbackName: string): Promise<Friend> {
    const deviceId = deviceIdOf(publicKey);
    const friend = await this.#state.change((s) => {
      const before = s.friends.find((f) => f.deviceId === deviceId);
      const next: Friend = {
        addedAt: Date.now(),
        ...before,
        deviceId,
        publicKey: b64u(publicKey),
        name: clean(body.name, 48) || clean(fallbackName, 48) || '猫咖好友',
        cats: readCats(body.cats),
      };
      s.friends = [...s.friends.filter((f) => f.deviceId !== deviceId), next];
      return next;
    });
    await this.#watchFriends();
    return friend;
  }

  async #watchFriends(): Promise<void> {
    this.#watched = (await this.#state.read()).friends.map((f) => f.deviceId);
    this.#relay?.refreshWatch();
  }
}
