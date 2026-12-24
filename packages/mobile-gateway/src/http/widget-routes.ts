import type { ServerResponse } from 'node:http';
import type { RawResponse } from '../upstream/http.js';
import { HttpError, safeId, sendUpstreamRaw } from './io.js';
import type { RouteServices } from './routes.js';

/**
 * Reads one HTML widget's page when the phone shows it (Task 640 ④): the host's
 * `GET /api/threads/:threadId/artifacts/:messageId/blocks/:blockId`, which checks the thread's owner, the message's
 * visibility and that the block is an `html_widget`, and answers `{threadId, messageId, block: {id, kind, v, html,
 * title?, height?}}`. Its status and body pass through (404 `widget_block_unavailable` for anything it will not show).
 */
export function createWidgetRoutes(s: RouteServices, requireConversation: (threadId: string) => Promise<unknown>) {
  /** `GET /v1/conversations/:id/messages/:messageId/widgets/:blockId`. */
  async function read(threadId: string, rawMessageId: string, rawBlockId: string, res: ServerResponse): Promise<void> {
    const messageId = safeId(rawMessageId, 'message id', 200);
    const blockId = safeId(rawBlockId, 'block id', 200);
    await requireConversation(threadId);
    const path =
      `/api/threads/${encodeURIComponent(threadId)}/artifacts/${encodeURIComponent(messageId)}` +
      `/blocks/${encodeURIComponent(blockId)}`;
    let upstreamRes: RawResponse;
    try {
      upstreamRes = await s.upstream.forward('GET', path);
    } catch {
      throw new HttpError(503, 'upstream_unavailable', 'Cat Café is not reachable on this Mac right now');
    }
    sendUpstreamRaw(res, upstreamRes);
  }

  return { read };
}
