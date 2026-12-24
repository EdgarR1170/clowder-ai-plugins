import type { ServerResponse } from 'node:http';
import type { RawResponse } from '../upstream/http.js';
import { HttpError, safeId, sendUpstreamRaw, str } from './io.js';
import type { RouteServices } from './routes.js';

/** The two keys of a matter write receipt (`meta.memoryGroup.rows[].matterWriteRef`), nothing else. */
const WRITE_RECEIPT_PARAMS: readonly string[] = ['actorKey', 'requestId'];

/**
 * Read-only memory passthrough for the chat's memory receipts (Task 640 ②). Allowlisted like the To-do routes: one
 * path, its two query keys, the owner's loopback Hub session; the host's JSON and status come back as they are.
 */
export function createMemoryRoutes(s: RouteServices) {
  /**
   * `GET /v1/memory/matters/:matterId/write-receipt?actorKey=&requestId=` → the host's fixed record of one matter write
   * (`MatterWriteSnapshot`), the same read the web's memory receipt card makes. The host checks the page's permissions.
   */
  async function matterWriteReceipt(rawMatterId: string, url: URL, res: ServerResponse): Promise<void> {
    const matterId = safeId(rawMatterId, 'matter id', 300);
    const query = new URLSearchParams();
    for (const key of url.searchParams.keys()) {
      if (!WRITE_RECEIPT_PARAMS.includes(key)) throw new HttpError(400, 'bad_request', `Unsupported query parameter: ${key}`);
    }
    for (const key of WRITE_RECEIPT_PARAMS) {
      const value = str(url.searchParams.get(key), 600)?.trim();
      if (!value) throw new HttpError(400, 'bad_request', `Missing ${key}`);
      query.set(key, value);
    }
    let upstreamRes: RawResponse;
    try {
      upstreamRes = await s.upstream.forward('GET', `/api/memory/matters/${encodeURIComponent(matterId)}/write-receipt?${query}`);
    } catch {
      throw new HttpError(503, 'upstream_unavailable', 'Cat Café is not reachable on this Mac right now');
    }
    sendUpstreamRaw(res, upstreamRes);
  }

  return { matterWriteReceipt };
}
