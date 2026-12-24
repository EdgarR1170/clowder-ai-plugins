import { loadIdentity } from '../src/identity.ts';
import { b64u, newId } from '../src/protocol/keys.ts';
import { sealPacket } from '../src/protocol/packet.ts';
import { openWords, sealWords } from '../src/protocol/rooms.ts';
import type { Home } from './fake-home.ts';
import type { FakeRoom, startRelay } from './fake-relay.ts';

type Relay = Awaited<ReturnType<typeof startRelay>>;

/** What clowder-ai-air 2.0.51 does when its owner opens a conversation with a friend: a room for two, kept by the relay. */
export async function openRoom(relay: Relay, theirs: Home, ours: Home, options: { alsoIn?: string[] } = {}) {
  const [from, to] = [await loadIdentity(theirs.host.dataPath), await loadIdentity(ours.host.dataPath)];
  const id = newId('rm_');
  const room = { id, key: b64u(crypto.getRandomValues(new Uint8Array(32))), epoch: 1 };
  const invitation = { roomId: id, hubUrl: relay.url, name: '山上的猫咖 的好友对话', roomKey: room.key, epoch: 1, inviterName: '山上的猫咖' };
  const sealedInvite = b64u(Buffer.from(JSON.stringify(sealPacket(from, to.publicKey, 'group_invite', invitation))));
  const kept: FakeRoom = { members: [from.deviceId, to.deviceId, ...(options.alsoIn ?? [])], invites: new Map([[to.deviceId, sealedInvite]]), messages: [] };
  relay.rooms.set(id, kept);
  relay.push([to.deviceId], 'room_invite', { roomId: id, fromDeviceId: from.deviceId, sealedInvite });
  const put = (words: object, senderDeviceId = from.deviceId) => {
    const message = { seq: kept.messages.length + 1, msgId: newId('gm_'), senderDeviceId, epoch: 1, ct: sealWords(room, words), createdAt: new Date().toISOString() };
    kept.messages.push(message);
    relay.push([to.deviceId], 'room_msg', { roomId: id, ...message });
    return message;
  };
  return {
    id,
    kept,
    put,
    ownerSays: (text: string, extra = {}) => put({ v: 1, kind: 'chat', senderKind: 'human', senderName: '山上的猫咖', text, ...extra }),
    catSays: (catName: string, text: string) => put({ v: 1, kind: 'chat', senderKind: 'cat', senderName: '山上的猫咖', catId: 'x', catName, text }),
    /** Everything our home put in the room, as the friend's app reads it. */
    fromUs: () => kept.messages.filter((m) => m.senderDeviceId === to.deviceId).map((m): Record<string, unknown> => ({ msgId: m.msgId, ...openWords(room, m) })),
  };
}
