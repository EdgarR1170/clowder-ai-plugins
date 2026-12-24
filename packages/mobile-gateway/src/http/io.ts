import type { IncomingMessage, ServerResponse } from 'node:http';
import { MAX_BODY_BYTES } from '../constants.js';
import { type RawResponse, UpstreamError } from '../upstream/http.js';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** More fields for the answer body, next to `code` and `message`. */
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** A non-blank string of at most `max` characters from a phone request body, else null. */
export function str(value: unknown, max = 500): string | null {
  return typeof value === 'string' && value.trim() && value.length <= max ? value : null;
}

/**
 * What the phone hears when a call to Cat Café failed: an answer it gave is `upstream_error` (a 404 is
 * `conversation_not_found` on routes about one conversation), no answer is `upstream_unavailable`.
 */
export function upstreamFailure(error: unknown, aboutConversation = true): HttpError {
  if (error instanceof UpstreamError) {
    if (error.status === 404 && aboutConversation) return new HttpError(404, 'conversation_not_found', 'No such conversation');
    return new HttpError(502, 'upstream_error', `Cat Café answered ${error.status}`);
  }
  return new HttpError(503, 'upstream_unavailable', 'Cat Café is not reachable on this Mac right now');
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': payload.length,
  });
  res.end(payload);
}

export function sendError(res: ServerResponse, status: number, code: string, message: string, extra?: Record<string, unknown>): void {
  sendJson(res, status, { code, message, ...extra });
}

/** The raw request body, at most `maxBytes`. */
export async function readBytes(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new HttpError(413, 'body_too_large', 'Request body is too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const text = (await readBytes(req, maxBytes)).toString('utf8').trim();
  if (!text) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'bad_request', 'Body is not JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'bad_request', 'Body must be a JSON object');
  return value as Record<string, unknown>;
}

/**
 * The Cloudflare data center that took the phone's request, from the end of `CF-Ray` (`…-LAX`); empty off
 * the tunnel. The ray id itself is not kept.
 */
export function edgeOf(req: IncomingMessage): { edge?: string } {
  const ray = req.headers['cf-ray'];
  const code = typeof ray === 'string' ? /-([A-Z]{3,4})$/.exec(ray.trim())?.[1] : undefined;
  return code ? { edge: code } : {};
}

export function bearer(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  const match = typeof header === 'string' ? header.match(/^Bearer\s+(\S+)$/i) : null;
  return match?.[1] ?? null;
}

/** Safe single-segment id validator: non-empty, no slashes, traversal, or control characters. */
const CONTROL_OR_SLASH = /[\r\n\0/\\]/;

export function safeId(raw: string, label: string, max = 600): string {
  const value = str(raw, max)?.trim();
  if (!value || value === '.' || value === '..' || CONTROL_OR_SLASH.test(value)) {
    throw new HttpError(400, 'bad_request', `Invalid ${label}`);
  }
  return value;
}

/** A host answer passed through as it is: 4xx and 503 unchanged, any other 5xx as `502 upstream_error`; `headers` go with it. */
export function sendUpstreamRaw(
  res: ServerResponse,
  upstreamRes: RawResponse,
  options: { passCacheHeaders?: boolean; headers?: Record<string, string> } = {},
): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  const etag = typeof upstreamRes.headers.etag === 'string' ? upstreamRes.headers.etag : undefined;
  const cacheControl =
    options.passCacheHeaders && typeof upstreamRes.headers['cache-control'] === 'string'
      ? upstreamRes.headers['cache-control']
      : 'no-store';

  if (upstreamRes.status === 204 || upstreamRes.status === 304) {
    res.writeHead(upstreamRes.status, {
      ...(options.passCacheHeaders && etag ? { etag } : {}),
      'cache-control': cacheControl,
    });
    res.end();
    return;
  }

  // Map opaque 5xx (other than 503 which carries structured codes like APPROVAL_HISTORY_PREPARING) to 502.
  if (upstreamRes.status >= 500 && upstreamRes.status !== 503) {
    sendError(res, 502, 'upstream_error', `Cat Café answered ${upstreamRes.status}`);
    return;
  }

  const contentType =
    typeof upstreamRes.headers['content-type'] === 'string' && upstreamRes.headers['content-type'].trim()
      ? upstreamRes.headers['content-type']
      : 'application/json; charset=utf-8';

  res.writeHead(upstreamRes.status, {
    ...options.headers,
    'content-type': contentType,
    'cache-control': cacheControl,
    ...(options.passCacheHeaders && etag ? { etag } : {}),
    'content-length': upstreamRes.body.length,
  });
  res.end(upstreamRes.body);
}
