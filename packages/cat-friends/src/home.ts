import type { CatFriendsHost } from './host.ts';
import { clean, readCats } from './names.ts';
import { b64u, deviceIdOf, type Identity } from './protocol/keys.ts';
import { type OpenedPacket, openPacket, type PacketKind, sealPacket } from './protocol/packet.ts';
import { DeliveryUnknownError, type RelayClient } from './protocol/relay.ts';
import { Refusal } from './refusal.ts';
import type { Friend, StateStore } from './state.ts';

export interface Settings {
  homeName: string;
  receptionCat: string;
  relayUrl: string;
  /** Strangers who know our ID may ask to become friends. */
  openDoor: boolean;
  /** The cat on duty may answer letters without asking the owner first. */
  autoReply: boolean;
  roundMinutes: number;
}

/** What the parts of the plugin share: this home's key, its line to the relay, and who is online. */
export class Home {
  readonly host: CatFriendsHost;
  readonly state: StateStore;
  readonly online = new Set<string>();
  identity: Identity | null = null;
  settings: Settings | null = null;
  relay: RelayClient | null = null;
  watched: string[] = [];
  problem: string | null = '还没启动';

  constructor(host: CatFriendsHost, state: StateStore) {
    this.host = host;
    this.state = state;
  }

  running() {
    if (!this.relay || !this.identity || !this.settings) throw new Refusal(`猫猫好友没在运行：${this.problem}`);
    return { relay: this.relay, identity: this.identity, settings: this.settings };
  }

  /** What friends learn about this home: its name and the one cat that receives letters. */
  async card() {
    const { settings } = this.running();
    const { homeName: name, receptionCat: id } = settings;
    return { name, deviceName: name, cats: [{ id, name: await this.catName(id), isDefault: true }] };
  }

  /** Several cats can share a breed name; friends should see what this one is actually called. */
  async catName(catId: string): Promise<string> {
    const member = await this.host.members?.get(catId);
    return member?.nickname ?? member?.displayName ?? catId;
  }

  /** `admit` runs right before the packet leaves; if it throws, nothing was sent. */
  async ask(publicKey: Buffer, kind: PacketKind, body: { reqId: string } & Record<string, unknown>, admit?: () => Promise<unknown>): Promise<OpenedPacket> {
    const { identity, relay } = this.running();
    const answer = await relay.send(deviceIdOf(publicKey), sealPacket(identity, publicKey, kind, body), admit);
    try {
      const reply = openPacket(identity, answer, publicKey);
      if (reply.kind === 'reply' && reply.body.reqId === body.reqId) return reply;
    } catch (error) {
      this.host.log('warn', 'cat friends: unreadable reply', { error: String(error) });
    }
    throw new DeliveryUnknownError('对方的回执验不过');
  }

  /** Makes a friend, or refreshes what we know about one. Whatever they asked us or we asked them is settled by it. */
  async remember(publicKey: Buffer, body: Record<string, unknown>, fallbackName = ''): Promise<Friend> {
    const deviceId = deviceIdOf(publicKey);
    const friend = await this.state.change((s) => {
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
      s.requests = s.requests.filter((r) => r.deviceId !== deviceId || r.outcome);
      return next;
    });
    await this.watch();
    return friend;
  }

  /** Friends, and those we wait for an answer from: we want to know when they come online. */
  async watch(): Promise<void> {
    const { friends, requests } = await this.state.read();
    this.watched = [...friends, ...requests.filter((r) => r.by === 'us' && !r.outcome)].map((x) => x.deviceId);
    this.relay?.refreshWatch();
  }
}
