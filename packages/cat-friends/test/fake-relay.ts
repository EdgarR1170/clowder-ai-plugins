import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type WebSocket, WebSocketServer } from 'ws';
import { b64u, deviceIdOf, fromB64u, verifySignature } from '../src/protocol/keys.ts';
import type { WirePacket } from '../src/protocol/packet.ts';

/** Stateless relay with the same wire behaviour the plugin meets in production. */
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
  const http = createServer(async (req, res) => {
    const id = req.url?.split('/').pop() ?? '';
    if (req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      invites.set(id, JSON.parse(Buffer.concat(chunks).toString()).blob);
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
    online: () => homes.size,
    close: () => {
      for (const socket of homes.values()) socket.terminate();
      http.close();
    },
  };
}
