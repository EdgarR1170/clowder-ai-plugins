import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type WebSocket, WebSocketServer } from 'ws';
import { b64u, deviceIdOf, fromB64u, sha256, verifySignature } from '../src/protocol/keys.ts';
import type { WirePacket } from '../src/protocol/packet.ts';

export interface RoomMessage {
  seq: number;
  msgId: string;
  senderDeviceId: string;
  epoch: number;
  ct: string;
  createdAt: string;
}
export interface FakeRoom {
  members: string[];
  invites: Map<string, string>;
  messages: RoomMessage[];
}

/** Relay with the same wire behaviour the plugin meets in production. It keeps nothing but the rooms. */
export async function startRelay() {
  const homes = new Map<string, WebSocket>();
  const watching = new Map<string, string[]>();
  const say = (to: WebSocket, message: object) => to.send(JSON.stringify(message));
  const status = (to: WebSocket, deviceId: string) => say(to, { op: 'peer_status', deviceId, online: homes.has(deviceId) });
  const announce = (deviceId: string) => {
    for (const [watcher, ids] of watching) if (ids.includes(deviceId) && homes.has(watcher)) status(homes.get(watcher) as WebSocket, deviceId);
  };
  const invites = new Map<string, string>();
  const packets: { to: string; payload: WirePacket }[] = [];
  /** Lets a test act while a packet is on its way. */
  const faults: { onTheWay?: (payload: WirePacket) => Promise<void> } = {};
  const rooms = new Map<string, FakeRoom>();
  /**
   * Requests about rooms fail with this status. Or whoever says something there gets no answer, and it was kept or lost.
   * `looking` lets a test act before what was said there is handed over.
   */
  const roomFaults: { status?: number | undefined; noAnswer?: 'kept' | 'lost' | undefined; looking?: (() => Promise<void>) | undefined } = {};
  const push = (ids: string[], op: string, payload: object) => {
    for (const deviceId of ids) if (homes.has(deviceId)) say(homes.get(deviceId) as WebSocket, { op, payload });
  };
  const inRoom = (self: string, method: string, path: string, query: URLSearchParams, body: string): [number, object] => {
    const [roomId = '', what = ''] = path.replace('/relay/rooms', '').split('/').slice(1);
    const roster = (room: FakeRoom) => room.members.map((deviceId) => ({ deviceId, signPub: '', joinedAt: '' }));
    if (method === 'GET' && roomId === 'mine')
      return [
        200,
        {
          rooms: [...rooms].flatMap(([id, room]) =>
            room.members.includes(self)
              ? [{ roomId: id, epoch: 1, latestSeq: room.messages.at(-1)?.seq ?? 0, members: roster(room), sealedInvite: room.invites.get(self) }]
              : [],
          ),
        },
      ];
    const room = rooms.get(roomId);
    if (!room) return [404, {}];
    if (!room.members.includes(self)) return [403, {}];
    if (what !== 'messages') return [404, {}];
    if (method === 'GET') return [200, { messages: room.messages.filter((m) => m.seq > Number(query.get('afterSeq'))).slice(0, Number(query.get('limit'))) }];
    const { msgId, epoch, ct } = JSON.parse(body);
    const again = room.messages.find((m) => m.msgId === msgId);
    if (again) return [200, again];
    const said = { seq: room.messages.length + 1, msgId, senderDeviceId: self, epoch, ct, createdAt: new Date().toISOString() };
    room.messages.push(said);
    push(room.members.filter((id) => id !== self), 'room_msg', { roomId, ...said });
    return [200, said];
  };
  const signedBy = (req: IncomingMessage, path: string, body: string): string | null => {
    const header = (name: string) => String(req.headers[`x-clowder-${name}`] ?? '');
    const key = fromB64u(header('pub'));
    const hash = req.method === 'GET' ? '' : sha256(body).toString('hex');
    const signed = `clowder-room-v1|${req.method}|${path}|${header('ts')}|${hash}`;
    return deviceIdOf(key) === header('device') && verifySignature(key, signed, header('sig')) ? header('device') : null;
  };
  const http = createServer(async (req, res) => {
    const id = req.url?.split('/').pop() ?? '';
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString();
    const { pathname, searchParams } = new URL(req.url ?? '/', 'http://relay');
    if (pathname.startsWith('/relay/rooms')) {
      const self = signedBy(req, pathname, body);
      const unheard = req.method === 'POST' ? roomFaults.noAnswer : undefined;
      if (unheard === 'lost') return req.socket.destroy();
      const [status, answer] = !self ? [401, {}] : roomFaults.status ? [roomFaults.status, {}] : inRoom(self, req.method ?? '', pathname, searchParams, body);
      if (pathname.endsWith('/messages') && req.method === 'GET') await roomFaults.looking?.();
      if (unheard) return req.socket.destroy();
      res.statusCode = status;
      return res.end(JSON.stringify(answer));
    }
    if (req.method === 'PUT') {
      invites.set(id, JSON.parse(body).blob);
      return res.end('{}');
    }
    const blob = invites.get(id);
    res.statusCode = blob ? 200 : 404;
    res.end(JSON.stringify({ blob }));
  });
  new WebSocketServer({ server: http }).on('connection', (socket) => {
    const nonce = b64u(randomBytes(24));
    let self = '';
    say(socket, { op: 'challenge', nonce });
    socket.on('close', () => {
      if (homes.get(self) !== socket) return;
      homes.delete(self);
      announce(self);
    });
    socket.on('message', async (raw) => {
      const m = JSON.parse(String(raw));
      if (m.op === 'register') {
        const key = fromB64u(m.signPub);
        if (deviceIdOf(key) !== m.deviceId || !verifySignature(key, `clowder-relay-v1:reg|${m.deviceId}|${nonce}`, m.sig))
          return say(socket, { op: 'error', error: 'invalid registration signature' });
        self = m.deviceId;
        homes.set(self, socket);
        say(socket, { op: 'registered', deviceId: self });
        return announce(self);
      }
      if (m.op === 'peer_watch') {
        watching.set(self, m.deviceIds ?? []);
        for (const id of m.deviceIds ?? []) status(socket, id);
        return;
      }
      if (m.op === 'peer_send') {
        packets.push({ to: m.deviceId, payload: m.payload });
        await faults.onTheWay?.(m.payload);
      }
      const target = homes.get(m.deviceId);
      if (m.op === 'peer_send') {
        if (!target) return say(socket, { op: 'peer_err', deviceId: m.deviceId, sessionId: m.sessionId, error: 'device_offline' });
        say(target, { op: 'peer_recv', deviceId: m.deviceId, fromDeviceId: self, sessionId: m.sessionId, payload: m.payload });
      } else if (target && (m.op === 'peer_ack' || m.op === 'peer_err')) say(target, { ...m, fromDeviceId: self });
    });
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
    packets,
    faults,
    rooms,
    roomFaults,
    push,
    online: () => homes.size,
    close: () => {
      for (const socket of homes.values()) socket.terminate();
      http.close();
    },
  };
}
