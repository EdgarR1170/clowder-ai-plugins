import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DeviceRecord } from '../pairing/devices.js';
import { HttpError, readJson, sendJson, upstreamFailure } from './io.js';
import type { RouteServices } from './routes.js';

export interface HomeRouteGuards {
  /** A request body is read after the key check: a revoke may have landed meanwhile. */
  readonly requireNotRevoked: (device: DeviceRecord) => void;
  readonly requireConversation: (id: string) => Promise<void>;
}

/**
 * The routes that change where a conversation stands on home: pinning it, making it 「总」. Each write answers with
 * the gateway's run and the next version of that run, taken once the store reflects the write: every home of the
 * run built before it has a lower version and every one built after it a higher one, so the app knows which homes
 * already show its write. What waits on him is answered in the mailbox (`POST /v1/todo/actions`).
 */
export function createHomeRoutes(s: RouteServices, guards: HomeRouteGuards) {
  /** `PUT /v1/conversations/:id/home` `{"onHome": boolean}`: one atomic toggle of 「首页」 by name on the host. */
  async function setHome(threadId: string, device: DeviceRecord, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJson(req);
    if (typeof body.onHome !== 'boolean') throw new HttpError(400, 'bad_request', 'onHome must be true or false');
    guards.requireNotRevoked(device);
    await guards.requireConversation(threadId);
    let found: boolean;
    try {
      found = await s.labels.setOnHome(threadId, body.onHome);
    } catch (error) {
      throw upstreamFailure(error);
    }
    if (!found) throw new HttpError(404, 'conversation_not_found', 'No such conversation');
    const version = s.store.nextHomeVersion(); // the store has the asked state for it (and tells Sync)
    s.sync.homeData.soon(); // then the host ranks again
    // The host's toggle by name guarantees the outcome, so the answer is what was asked.
    sendJson(res, 200, { conversationId: threadId, onHome: body.onHome, run: s.store.run, version });
  }

  /** `PUT /v1/conversations/:id/general`: tag this conversation as 「总」 and remove 「总」 from any others. */
  async function setGeneral(threadId: string, device: DeviceRecord, req: IncomingMessage, res: ServerResponse): Promise<void> {
    await readJson(req);
    guards.requireNotRevoked(device);
    await guards.requireConversation(threadId);
    let found: boolean;
    try {
      found = await s.labels.setGeneral(threadId);
    } catch (error) {
      throw upstreamFailure(error);
    }
    if (!found) throw new HttpError(404, 'conversation_not_found', 'No such conversation');
    const version = s.store.nextHomeVersion();
    s.sync.homeData.soon();
    sendJson(res, 200, { conversationId: threadId, run: s.store.run, version });
  }

  return { setHome, setGeneral };
}
