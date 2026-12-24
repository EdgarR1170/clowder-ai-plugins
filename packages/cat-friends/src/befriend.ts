import { randomBytes } from 'node:crypto';
import type { Caller } from './host.ts';
import type { Home } from './home.ts';
import { clean, readCats } from './names.ts';
import { requireOwnerMessage } from './owner.ts';
import { friendIdOf, openCard, readFriendId, signCard } from './protocol/card.ts';
import { type Invite, lookupId, newShortCode, openInvite, readInvite, sealInvite } from './protocol/invite.ts';
import { b64u, deviceIdOf, fromB64u, newId, sha256 } from './protocol/keys.ts';
import { NOT_A_FRIEND, type OpenedPacket, PacketError } from './protocol/packet.ts';
import { DeliveryUnknownError, FriendOfflineError, getInvite, InviteUnavailableError, putInvite, RefusedError } from './protocol/relay.ts';
import { Refusal } from './refusal.ts';
import type { Friend, Request } from './state.ts';

const INVITE_TTL_SECONDS = 24 * 60 * 60;

type Gate = () => Promise<unknown>;

/** Becoming friends: by permanent ID with the other side's consent, or by invite code with homes that only know those. */
export class Befriend {
  readonly #home: Home;

  constructor(home: Home) {
    this.#home = home;
  }

  /** Without `caller` the owner did it himself, on the page. */
  async add(text: string, note: string | undefined, caller?: Caller) {
    const owner: Gate = async () => caller && (await requireOwnerMessage(this.#home.host, caller));
    await owner();
    const { identity } = this.#home.running();
    const deviceId = readFriendId(text);
    if (deviceId === identity.deviceId) throw new Refusal('这是自己家的猫咖号', 'own-code');
    if (deviceId) return await this.#request(deviceId, clean(note, 120), caller, owner);
    const input = readInvite(text);
    if (!input) throw new Refusal('没找到猫咖号或邀请码。猫咖号长这样：XXXX-XXXX-XXXX-XXXX；旧版的邀请码长这样：CAT-XXXX-XXXX', 'no-code');
    return await this.#redeemTheirs(input, owner);
  }

  async #request(deviceId: string, note: string, caller: Caller | undefined, owner: Gate) {
    const { relay, identity, settings } = this.#home.running();
    const theirs = (await this.#home.state.read()).requests.find((r) => r.deviceId === deviceId && r.by === 'them');
    if (theirs) return await this.settle(deviceId, true, owner);
    const away = '对方现在不在线，或者这个猫咖号不存在。等他开着猫咖时再加';
    const nonce = b64u(randomBytes(16));
    const found = await relay
      .send(deviceId, signCard(identity, deviceId, 'card_lookup', nonce), owner)
      .then((answer) => openCard(identity, answer, 'card_reply', { deviceId, nonce }))
      .catch((error: Error) => {
        if (error instanceof FriendOfflineError) throw new Refusal(away, 'away');
        if (error instanceof RefusedError) throw new Refusal('对方没让查这个猫咖号：可能关了「用猫咖号加我」，也可能版本太旧、还在用邀请码。请他看看，或者发个邀请码来', 'closed');
        if (error instanceof DeliveryUnknownError || error instanceof PacketError) throw new Refusal('没查到这个猫咖号，申请没有发出去。过会儿再试', 'away');
        throw error;
      });
    const hello = { reqId: newId('fr_'), ...(await this.#home.card()), relayUrl: settings.relayUrl, ...(note ? { note } : {}) };
    const { body } = await this.#home.ask(found.fromPublicKey, 'friend_request', hello, owner).catch((error: Error) => {
      if (error instanceof FriendOfflineError) throw new Refusal(away, 'away');
      if (error instanceof RefusedError) throw new Refusal('对方现在不收好友申请', 'closed');
      if (error instanceof DeliveryUnknownError) throw new Refusal('没等到对方的回应，申请可能已经到了。先请朋友看看有没有收到', 'no-answer');
      throw error;
    });
    this.#home.online.add(deviceId);
    if (body.status === 'accepted') return this.#added(await this.#home.remember(found.fromPublicKey, body));
    const name = clean(body.name, 48) || friendIdOf(deviceId);
    const request: Request = {
      deviceId,
      publicKey: b64u(found.fromPublicKey),
      name,
      note,
      cats: [],
      at: Date.now(),
      by: 'us',
      ...(caller ? { askedIn: { threadId: caller.threadId, catId: caller.catId } } : {}),
    };
    await this.#keep(request);
    return { requested: name, friendId: friendIdOf(deviceId), next: '申请送到了，等对方同意。他一点头，这个对话里会有消息' };
  }

  /** The owner says yes or no to someone who asked. */
  async settle(who: string, accept: boolean, owner: Gate) {
    await owner();
    const { requests } = await this.#home.state.read();
    const wanted = readFriendId(who) ?? who.trim();
    const matches = requests.filter((r) => r.by === 'them' && (r.deviceId === wanted || r.name === wanted));
    const [request] = matches;
    if (!request) throw new Refusal(`没有「${who}」的好友申请，可能对方已经撤回了`, 'gone');
    if (matches.length > 1) throw new Refusal(`有 ${matches.length} 份申请都叫「${who}」，改填猫咖号：${matches.map((r) => friendIdOf(r.deviceId)).join('；')}`);
    const publicKey = fromB64u(request.publicKey);
    if (!accept) {
      await this.#forget(request);
      await this.#home.ask(publicKey, 'friend_reject', { reqId: newId('fj_') }).catch(() => {});
      return { rejected: request.name };
    }
    // Offline is fine: they ask us again when they are back, and find that we are friends.
    await this.#home.ask(publicKey, 'friend_accept', { reqId: newId('fa_'), ...(await this.#home.card()) }, owner).catch(async (error: Error) => {
      if (error instanceof RefusedError && error.message === NOT_A_FRIEND) {
        await this.#forget(request);
        throw new Refusal(`${request.name}已经撤回了申请`, 'gone');
      }
      if (error instanceof RefusedError) throw new Refusal(`${request.name}家没认出我们的答复，还没加上。过会儿再试`, 'no-answer');
      if (!(error instanceof FriendOfflineError || error instanceof DeliveryUnknownError)) throw error;
    });
    return this.#added(await this.#home.remember(publicKey, { ...request }));
  }

  /** The owner takes back a request of ours. */
  async withdraw(deviceId: string): Promise<void> {
    const request = (await this.#home.state.read()).requests.find((r) => r.deviceId === deviceId && r.by === 'us' && !r.outcome);
    if (!request) return;
    await this.#forget(request);
    await this.#home.ask(fromB64u(request.publicKey), 'friend_cancel', { reqId: newId('fc_') }).catch(() => {});
  }

  /** Someone resolves our ID to our key. */
  async lookedUp(payload: unknown) {
    const { identity, settings } = this.#home.running();
    const asker = openCard(identity, payload, 'card_lookup');
    const { friends, requests } = await this.#home.state.read();
    const known = [...friends, ...requests].some((x) => x.deviceId === asker.fromDeviceId);
    if (!known && !settings.openDoor) throw new PacketError('not taking requests');
    return signCard(identity, asker.fromDeviceId, 'card_reply', asker.nonce);
  }

  /** Answers a packet about becoming friends, or returns null if it is about something else. */
  async receive(packet: OpenedPacket, friend: Friend | undefined, request: Request | undefined): Promise<Record<string, unknown> | null> {
    const { body, fromDeviceId, fromPublicKey } = packet;
    const asked = request?.by === 'us' ? request : undefined;
    switch (packet.kind) {
      case 'handshake':
        await this.#redeemOurs(String(body.code ?? ''));
        await this.#home.remember(fromPublicKey, body);
        return await this.#home.card();
      case 'friend_request': {
        if (friend || asked) {
          await this.#agreed(fromPublicKey, body, asked);
          return { status: 'accepted', ...(await this.#home.card()) };
        }
        const { settings } = this.#home.running();
        if (!settings.openDoor) throw new PacketError('not taking requests');
        const name = clean(body.name, 48) || friendIdOf(fromDeviceId);
        await this.#keep({ ...request, deviceId: fromDeviceId, publicKey: b64u(fromPublicKey), name, note: clean(body.note, 120), cats: readCats(body.cats), at: Date.now(), by: 'them' });
        return { status: 'pending', name: settings.homeName };
      }
      case 'friend_accept':
        if (!friend && !asked) throw new PacketError(NOT_A_FRIEND);
        await this.#agreed(fromPublicKey, body, asked);
        return { accepted: true };
      case 'friend_reject':
        if (!asked) throw new PacketError(NOT_A_FRIEND);
        await this.#home.state.change((s) => {
          for (const r of s.requests) if (r.deviceId === fromDeviceId && r.by === 'us') r.outcome = 'rejected';
        });
        await this.#home.watch();
        return { accepted: true };
      case 'friend_cancel':
        if (request?.by !== 'them') throw new PacketError(NOT_A_FRIEND);
        await this.#forget(request);
        return { accepted: true };
      default:
        return null;
    }
  }

  /** They said yes: now, or while we were away and only show it by talking to us. */
  async #agreed(publicKey: Buffer, body: Record<string, unknown>, asked: Request | undefined): Promise<Friend> {
    if (asked)
      await this.#home.state.change((s) => {
        for (const r of s.requests) if (r.deviceId === asked.deviceId && r.by === 'us') r.outcome = 'accepted';
      });
    return await this.#home.remember(publicKey, body, asked?.name);
  }

  /** Only friends get an answer to a ping, so an answer means they accepted while we were away. */
  async probe(deviceId: string): Promise<void> {
    const asked = (await this.#home.state.read()).requests.find((r) => r.deviceId === deviceId && r.by === 'us' && !r.outcome);
    if (!asked) return;
    const publicKey = fromB64u(asked.publicKey);
    const answer = await this.#home.ask(publicKey, 'ping', { reqId: newId('pg_'), ...(await this.#home.card()) }).catch(() => null);
    if (answer) await this.#agreed(publicKey, answer.body, asked);
  }

  /** A signed ping or letter from someone we asked proves the same. */
  spokeUp(packet: OpenedPacket, asked: Request): Promise<Friend> {
    return this.#agreed(packet.fromPublicKey, { name: packet.body.name ?? packet.body.senderName, cats: packet.body.cats ?? packet.body.senderCats }, asked);
  }

  async invite(caller: Caller) {
    const owner: Gate = () => requireOwnerMessage(this.#home.host, caller);
    await owner();
    const { relay, identity, settings } = this.#home.running();
    const code = newShortCode();
    const ticket = b64u(randomBytes(16));
    const blob = sealInvite(code, { publicKey: identity.publicKey, ticket, relayUrl: settings.relayUrl, name: settings.homeName });
    const unreachable = () => {
      throw new Refusal('现在连不上中继，邀请码没有生成。过会儿再试');
    };
    await relay.connect().catch(unreachable);
    await owner();
    const deleteHash = sha256(randomBytes(16)).toString('hex');
    await putInvite(settings.relayUrl, lookupId(code), { blob, deleteHash, ttlSec: INVITE_TTL_SECONDS }).catch(unreachable);
    const expiresAt = Date.now() + INVITE_TTL_SECONDS * 1000;
    await this.#home.state.change((s) => void (s.invite = { ticket, expiresAt }));
    return { code, expiresAt };
  }

  async #redeemTheirs(input: NonNullable<ReturnType<typeof readInvite>>, owner: Gate) {
    const { identity, settings } = this.#home.running();
    const used = '这个邀请码已经用过、过期或被换掉了，请朋友再发一个，或者直接发猫咖号';
    const find = (code: string) =>
      getInvite(settings.relayUrl, lookupId(code)).catch((error: Error) => {
        if (error instanceof InviteUnavailableError) throw new Refusal(used, 'used');
        throw new Refusal('现在连不上中继，查不了邀请码。邀请码没有用掉，过会儿再试', 'no-relay');
      });
    const invite: Invite = input.kind === 'offline' ? input.invite : openInvite(input.code, await find(input.code));
    if (invite.relayUrl && invite.relayUrl !== settings.relayUrl) throw new Refusal(`对方用的是另一个中继：${clean(invite.relayUrl, 200)}`, 'other-relay');
    const deviceId = deviceIdOf(invite.publicKey);
    if (deviceId === identity.deviceId) throw new Refusal('这是自己家的邀请码', 'own-code');
    const hello = { reqId: newId('cf_'), code: invite.ticket, ...(await this.#home.card()) };
    const reply = await this.#home.ask(invite.publicKey, 'handshake', hello, owner).catch((error: Error) => {
      if (error instanceof RefusedError) throw new Refusal(used, 'used');
      if (error instanceof FriendOfflineError) throw new Refusal('对方现在不在线。等他开着猫咖时再加，邀请码还能用', 'away');
      if (error instanceof DeliveryUnknownError) throw new Refusal('没等到对方确认，可能已经加上了。先请朋友看看好友里有没有我们，再决定要不要新邀请码', 'no-answer');
      throw error;
    });
    this.#home.online.add(deviceId);
    return this.#added(await this.#home.remember(invite.publicKey, reply.body, invite.name));
  }

  #redeemOurs(ticket: string): Promise<void> {
    return this.#home.state.change((s) => {
      if (!s.invite || s.invite.ticket !== ticket || s.invite.expiresAt < Date.now()) throw new PacketError('invite not valid');
      s.invite = null;
    });
  }

  async #keep(request: Request): Promise<void> {
    await this.#home.state.change((s) => {
      s.requests = [...s.requests.filter((r) => r.deviceId !== request.deviceId), request];
    });
    await this.#home.watch();
  }

  async #forget(request: Request): Promise<void> {
    await this.#home.state.change((s) => {
      s.requests = s.requests.filter((r) => r.deviceId !== request.deviceId || r.by !== request.by);
    });
    await this.#home.watch();
  }

  #added(friend: Friend) {
    return { added: friend.name, cats: friend.cats.map((c) => c.name), friendId: friendIdOf(friend.deviceId) };
  }
}
