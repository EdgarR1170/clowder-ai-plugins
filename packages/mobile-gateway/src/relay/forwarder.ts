import { createHash } from 'node:crypto';

/** Bumped whenever the script changes. */
export const FORWARDER_VERSION = 3;

/** Where the forwarder lives on the relay server: a fixed file, owned by root, that `nobody` cannot change. */
export const FORWARDER_SERVER_PATH = '/usr/local/lib/catcafe-relay/forwarder.py';

/**
 * The relay server's half of the relay line. It is installed once as a fixed file (FORWARDER_SERVER_PATH) and is
 * the only thing the relay key may start; it never reads code from a connection. It runs as `nobody`, listens on
 * the public port, and carries each accepted connection to this Mac over the ssh session's own stdin/stdout
 * (frames, see mux.ts). No ssh port forwarding is used, so nothing else on the server can reach the Mac.
 *
 * At the door, before a byte reaches the Mac:
 * - the first record must be a whole TLS ClientHello (16 KB at most); when started with a name, its SNI must equal it;
 * - the client must send its next record (the end of its handshake) within 5 s of connecting;
 * - one source address may hold 16 connections at once, and opens new ones from a bucket of 20 refilled every 2 s.
 * Turned-away connections are only counted; once a minute the counts go back over the session to the gateway's log.
 *
 * Each connection has its own window (256 KB each way): a side sends no more until the other has written what it got,
 * so one connection that stops reading never holds up the others or grows a buffer without bound.
 * When the session ends, stdin ends and the program exits. It writes no file.
 *
 * Arguments: `<public port> <server name or -> [--bind ADDR] [--report-s S] [--handshake-s S]`. The server's key
 * line pins the first two; the options exist for tests.
 */
export const FORWARDER_PY = String.raw`#!/usr/bin/python3
# Cat Cafe phone relay forwarder (version __VERSION__). Installed by hand; see the gateway's relay settings.
import argparse, asyncio, hashlib, json, os, struct, sys, time

ap = argparse.ArgumentParser()
ap.add_argument("port", type=int)
ap.add_argument("sni")
ap.add_argument("--bind", default="0.0.0.0")
ap.add_argument("--report-s", type=float, default=60.0)
ap.add_argument("--handshake-s", type=float, default=5.0)
A = ap.parse_args()
SNI = "" if A.sni == "-" else A.sni.lower()
MAX_PER_IP, BURST, REFILL_S, HELLO_MAX = 16, 20.0, 2.0, 16384
WINDOW, CHUNK = 256 * 1024, 64 * 1024
OPEN, DATA, CLOSE, NOTE, CREDIT = 1, 2, 3, 4, 5
with open(os.path.abspath(__file__), "rb") as f:
    SELF = hashlib.sha256(f.read()).hexdigest()

conns, per_ip, buckets = {}, {}, {}
blocked = {"not_tls": 0, "bad_sni": 0, "slow": 0, "limit": 0}
state = {"next": 0, "out": None, "reported": None}

class Conn:
    def __init__(self, w):
        self.w, self.credit, self.unacked = w, WINDOW, 0
        self.more = asyncio.Event()
        self.more.set()

def send(kind, cid, payload=b""):
    state["out"].write(struct.pack(">BII", kind, cid, len(payload)) + payload)

def note(obj):
    send(NOTE, 0, json.dumps(obj, separators=(",", ":")).encode())

def sni_of(body):
    # The handshake message (type 1 = ClientHello): the server name, "" when absent, None when malformed.
    try:
        if body[0] != 1:
            return None
        p = 4 + 2 + 32
        p += 1 + body[p]
        p += 2 + int.from_bytes(body[p:p + 2], "big")
        p += 1 + body[p]
        if p == len(body):
            return ""
        end = p + 2 + int.from_bytes(body[p:p + 2], "big")
        p += 2
        if end > len(body):
            return None
        while p + 4 <= end:
            kind, size = int.from_bytes(body[p:p + 2], "big"), int.from_bytes(body[p + 2:p + 4], "big")
            p += 4
            if kind == 0:
                q = p + 2
                if body[q] != 0:
                    return None
                n = int.from_bytes(body[q + 1:q + 3], "big")
                return body[q + 3:q + 3 + n].decode("ascii").lower()
            p += size
        return ""
    except (IndexError, UnicodeDecodeError):
        return None

def admit(ip):
    now = time.monotonic()
    if len(buckets) > 4096:
        buckets.clear()
    tokens, at = buckets.get(ip, (BURST, now))
    tokens = min(BURST, tokens + (now - at) / REFILL_S)
    if per_ip.get(ip, 0) >= MAX_PER_IP or tokens < 1:
        buckets[ip] = (tokens, now)
        return False
    buckets[ip] = (tokens - 1, now)
    per_ip[ip] = per_ip.get(ip, 0) + 1
    return True

async def hello(r):
    head = await r.readexactly(5)
    size = int.from_bytes(head[3:5], "big")
    if head[0] != 0x16 or head[1] != 3 or head[2] > 4 or size < 4 or size > HELLO_MAX:
        return None, None
    body = await r.readexactly(size)
    return head + body, sni_of(body)

async def upward(cid, c, r, first):
    # From the phone to the Mac, never past this connection's window.
    chunk = first
    while chunk:
        while chunk:
            while c.credit <= 0:
                c.more.clear()
                await c.more.wait()
                if conns.get(cid) is not c:
                    return
            n = min(c.credit, len(chunk), CHUNK)
            c.credit -= n
            send(DATA, cid, chunk[:n])
            chunk = chunk[n:]
        await state["out"].drain()
        chunk = await r.read(CHUNK)

async def client(r, w):
    peer = w.get_extra_info("peername") or ("?", 0)
    ip = peer[0]
    if not admit(ip):
        blocked["limit"] += 1
        w.close()
        return
    deadline = time.monotonic() + A.handshake_s
    cid = None
    try:
        try:
            first, name = await asyncio.wait_for(hello(r), A.handshake_s)
        except (asyncio.TimeoutError, asyncio.IncompleteReadError):
            blocked["slow"] += 1
            return
        if first is None or name is None:
            blocked["not_tls"] += 1
            return
        if SNI and name != SNI:
            blocked["bad_sni"] += 1
            return
        state["next"] += 1
        cid = state["next"]
        c = Conn(w)
        conns[cid] = c
        send(OPEN, cid)
        c.credit -= len(first)
        send(DATA, cid, first)
        try:
            second = await asyncio.wait_for(r.read(CHUNK), max(0.1, deadline - time.monotonic()))
        except asyncio.TimeoutError:
            blocked["slow"] += 1
            return
        await upward(cid, c, r, second)
    except (ConnectionError, OSError):
        pass
    finally:
        per_ip[ip] -= 1
        if per_ip[ip] <= 0:
            per_ip.pop(ip, None)
        if cid is not None and conns.pop(cid, None) is not None:
            send(CLOSE, cid)
        w.close()

async def acked(cid, c, n):
    try:
        await c.w.drain()
    except (ConnectionError, OSError):
        return
    if conns.get(cid) is c:
        c.unacked -= n
        send(CREDIT, cid, struct.pack(">I", n))

def drop(cid):
    c = conns.pop(cid, None)
    if c is not None:
        c.more.set()
        c.w.close()

async def inbound(reader):
    while True:
        try:
            head = await reader.readexactly(9)
            kind, cid, size = struct.unpack(">BII", head)
            if size > CHUNK:
                os._exit(4)
            payload = await reader.readexactly(size) if size else b""
        except asyncio.IncompleteReadError:
            os._exit(0)
        c = conns.get(cid)
        if c is None:
            continue
        if kind == DATA:
            if c.unacked + size > WINDOW:
                send(CLOSE, cid)
                drop(cid)
                continue
            c.unacked += size
            c.w.write(payload)
            asyncio.ensure_future(acked(cid, c, size))
        elif kind == CREDIT and size == 4:
            c.credit += struct.unpack(">I", payload)[0]
            c.more.set()
        elif kind == CLOSE:
            drop(cid)

async def report():
    while True:
        await asyncio.sleep(A.report_s)
        if blocked != state["reported"]:
            state["reported"] = dict(blocked)
            note({"blocked": blocked})

async def main():
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=1 << 20)
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    transport, protocol = await loop.connect_write_pipe(asyncio.streams.FlowControlMixin, sys.stdout)
    state["out"] = asyncio.StreamWriter(transport, protocol, None, loop)
    try:
        server = await asyncio.start_server(client, A.bind, A.port, reuse_address=True, backlog=128)
    except OSError as e:
        note({"error": "cannot listen on %d: %s" % (A.port, e.strerror)})
        await state["out"].drain()
        sys.exit(3)
    note({"listening": A.port, "version": __VERSION__, "sha256": SELF, "sni": bool(SNI)})
    await asyncio.gather(inbound(reader), report(), server.serve_forever())

asyncio.run(main())
`.replaceAll('__VERSION__', String(FORWARDER_VERSION));

/** The file's sha256, as the forwarder reports it about itself once started. */
export const FORWARDER_SHA256 = createHash('sha256').update(FORWARDER_PY, 'utf8').digest('hex');

/** The server name the forwarder requires, or `-` for none: only a hostname can arrive as SNI (an IP never does). */
export function sniFor(host: string): string {
  return /^[\d.]+$/.test(host) ? '-' : host;
}

/**
 * What the relay key may run on the server, pinned in its authorized_keys line: the installed forwarder, as
 * `nobody` when the login is root (the public port is 1024 or above, so it needs no privilege; `--no-new-privs`
 * keeps it there), Python in isolated mode. It holds no double quote, so it fits inside `command="…"` unchanged.
 */
export function forcedCommand(publicPort: number, sni: string): string {
  const python = `/usr/bin/python3 -I -u ${FORWARDER_SERVER_PATH} ${publicPort} ${sni}`;
  return `if [ $(id -u) = 0 ]; then exec setpriv --reuid=65534 --regid=65534 --clear-groups --no-new-privs ${python}; else exec ${python}; fi`;
}

/** The one line to add to the server's `authorized_keys`: this key may only start the forwarder, nothing else. */
export function authorizedKeysLine(publicKey: string, publicPort: number, sni: string): string {
  return `restrict,command="${forcedCommand(publicPort, sni)}" ${publicKey.trim()}`;
}
