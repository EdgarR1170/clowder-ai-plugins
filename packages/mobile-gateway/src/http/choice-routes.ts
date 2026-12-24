import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RawResponse } from '../upstream/http.js';
import { HttpError, readJson, safeId, sendUpstreamRaw, str } from './io.js';
import type { RouteServices } from './routes.js';

const MAX_SELECTED = 50;

/**
 * Saves a choice's answered state after the phone sent the answer (Task 640 ⑤), as the web's `patchBlockState` does
 * after `dispatchInteractiveSend`: the host's `PATCH /api/messages/:id/block-state` with the owner's user id, the block
 * and what was picked, always `disabled: true` (an answer, not a draft). The host checks the owner and the block kind.
 */
export function createChoiceRoutes(s: RouteServices, requireConversation: (threadId: string) => Promise<unknown>) {
  /** `PATCH /v1/conversations/:id/messages/:messageId/block-state` `{blockId, selectedIds}`. */
  async function saveAnswer(threadId: string, rawMessageId: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const messageId = safeId(rawMessageId, 'message id', 200);
    const body = await readJson(req, 16 * 1024);
    const blockId = str(body.blockId, 200)?.trim();
    if (!blockId || /[\r\n\0]/.test(blockId)) throw new HttpError(400, 'bad_request', 'blockId must be a block id of at most 200 characters');
    const raw = body.selectedIds;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_SELECTED) {
      throw new HttpError(400, 'bad_request', `selectedIds must list 1 to ${MAX_SELECTED} option ids`);
    }
    const selectedIds = raw.map((id) => str(id, 200));
    if (selectedIds.some((id) => !id) || new Set(selectedIds).size !== selectedIds.length) {
      throw new HttpError(400, 'bad_request', 'selectedIds must be distinct option ids of at most 200 characters');
    }
    await requireConversation(threadId);
    let upstreamRes: RawResponse;
    try {
      const { userId } = await s.upstream.session();
      upstreamRes = await s.upstream.forward('PATCH', `/api/messages/${encodeURIComponent(messageId)}/block-state`, {
        body: { userId, blockId, disabled: true, selectedIds },
        headers: { origin: new URL(s.webBase).origin },
      });
    } catch {
      throw new HttpError(503, 'upstream_unavailable', 'Cat Café is not reachable on this Mac right now');
    }
    sendUpstreamRaw(res, upstreamRes);
  }

  return { saveAnswer };
}
