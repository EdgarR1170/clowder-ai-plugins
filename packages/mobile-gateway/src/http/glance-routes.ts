import type { ServerResponse } from 'node:http';
import { glanceFromHost, parseGlanceIds } from '../model/thread-glance.js';
import { readThreadGlance } from '../upstream/reads.js';
import { HttpError, sendJson, upstreamFailure } from './io.js';
import type { RouteServices } from './routes.js';

/**
 * `GET /v1/glance?ids=a,b` → `{ items: ConversationGlance[] }`: what the conversations whose slips are on screen are up
 * to, several in one read. The host checks who may see each one and reads each only a few messages back.
 */
export function createGlanceRoutes(s: RouteServices) {
  async function glance(url: URL, res: ServerResponse): Promise<void> {
    for (const key of url.searchParams.keys()) {
      if (key !== 'ids') throw new HttpError(400, 'bad_request', `Unsupported query parameter: ${key}`);
    }
    const ids = parseGlanceIds(url.searchParams.get('ids'));
    if (!ids) throw new HttpError(400, 'bad_request', 'ids must be 1–24 conversation ids, comma-separated');
    let body: unknown;
    try {
      body = await readThreadGlance(s.upstream, ids);
    } catch (error) {
      throw upstreamFailure(error, false);
    }
    const presenter = s.sync.presenter();
    sendJson(res, 200, { items: glanceFromHost(body, (catId) => presenter.cat(catId)) });
  }

  return { glance };
}
