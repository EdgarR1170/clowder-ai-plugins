import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { WORK_REF } from '../model/images.js';
import type { DeviceRecord } from '../pairing/devices.js';
import { UpstreamError } from '../upstream/http.js';
import { readCatalogueEntry, readCatalogueText } from './catalogue-works.js';
import { edgeOf, HttpError, readJson, sendJson, str, upstreamFailure } from './io.js';
import type { RouteServices } from './routes.js';
import { readHtmlBody } from './works-routes.js';

async function documentSource(s: RouteServices, body: Record<string, unknown>) {
  const threadId = str(body.threadId, 300);
  const ref = str(body.contentRef, 100);
  const revision = body.revision;
  if (!threadId || /[/\\]/.test(threadId) || threadId === '.' || threadId === '..' || !ref ||
      typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1)
    throw new HttpError(400, 'bad_request', 'Invalid work reference');
  const thread = await s.upstream.json<{projectPath?: string}>('GET', '/api/threads/' + encodeURIComponent(threadId));
  const projectPath = thread.projectPath ?? 'default';
  if (WORK_REF.test(ref)) {
    const { html } = await readHtmlBody(s, ref, revision, threadId);
    return { projectPath, source: ref, format: 'html', content: html };
  }
  const entry = await readCatalogueEntry(s, ref, threadId, revision);
  if (entry.kind !== 'html' && entry.kind !== 'document')
    throw new HttpError(400, 'bad_request', 'Expected a readable work');
  const content = await readCatalogueText(s, entry.url);
  return { projectPath, source: entry.url, format: entry.kind === 'html' ? 'html' : 'markdown', content };
}

/** Per read-aloud sentence: who asked, through which edge, and how the audio flowed out of the Mac. */
interface StreamLog { deviceId: string; edge?: string }

async function relay(s: RouteServices, res: ServerResponse, path: string, headers: Record<string, string>, post?: unknown,
  log?: StreamLog) {
  const abort = new AbortController();
  const stop = () => abort.abort();
  res.once('close', stop);
  const started = performance.now();
  let first: number | undefined;
  let bytes = 0;
  let outcome = 'error';
  try {
    const answer = await s.upstream.openStream(path, { headers, signal: abort.signal, post });
    try {
      if (answer.status !== 200) throw new HttpError(answer.status >= 400 ? answer.status : 502, 'speech_unavailable', 'Audio unavailable');
      res.writeHead(200, {
        'content-type': answer.headers['content-type'] ?? 'application/octet-stream',
        'cache-control': 'private, no-store, no-transform',
        'x-accel-buffering': 'no',
      });
      res.flushHeaders();
      if (log) {
        answer.stream.on('data', (chunk: Buffer) => {
          first ??= performance.now();
          bytes += chunk.length;
        });
      }
      await pipeline(answer.stream, res);
      outcome = 'ok';
    } finally { answer.close(); }
  } catch (error) {
    if (abort.signal.aborted) outcome = 'closed_by_phone';
    throw error;
  } finally {
    res.off('close', stop);
    // Never the text or the audio; the phone's own timing says how long it then waited and whether playback stalled.
    if (log) {
      s.log('info', 'mobile gateway: read-aloud stream', {
        ...log,
        firstByteMs: first === undefined ? null : Math.round(first - started),
        totalMs: Math.round(performance.now() - started),
        bytes,
        outcome,
      });
    }
  }
}

/** Narrow owner-session bridge. Neither a service name nor an audio/file URL is supplied by the phone. */
export async function serveSpeech(
  s: RouteServices, req: IncomingMessage, res: ServerResponse, path: string, device: DeviceRecord, check: () => void,
): Promise<void> {
  if (device.platform !== 'ios') throw new HttpError(403, 'phone_required', 'Phone only');
  const headers = { origin: new URL(s.webBase).origin, 'x-mobile-device-id': device.deviceId };
  try {
    if (req.method === 'GET') {
      const asset = /^\/v1\/speech\/audio\/([0-9a-f]{64}\.(?:wav|mp3))$/.exec(path);
      if (asset) return await relay(s, res, '/api/tts/audio/' + asset[1], headers);
      if (path === '/v1/speech/voices') {
        return sendJson(res, 200, await s.upstream.json('GET', '/api/tts/voices'));
      }
    }
    if (req.method === 'PUT' && path === '/v1/speech/document') {
      const body = await readJson(req, 4_194_304);
      if (body.progressOnly !== true) throw new HttpError(400, 'bad_request', 'Only playback progress is writable');
      check();
      const result = await s.upstream.json('PUT', '/api/tts/listen/document', body, headers);
      return sendJson(res, 200, result);
    }
    if (req.method === 'POST') {
      const body = await readJson(req, 512_000);
      check();
      if (path === '/v1/speech/prepare') {
        const source = await documentSource(s, body);
        check();
        return sendJson(res, 200, await s.upstream.json('POST', '/api/tts/listen/prepare', source, headers));
      }
      if (path === '/v1/speech/stream') {
        const text = str(body.text, 20_000);
        const catId = str(body.catId, 128);
        if (!text?.trim()) throw new HttpError(400, 'bad_request', 'Missing text');
        return await relay(s, res, '/api/tts/listen/stream', { ...headers, accept: 'text/event-stream' },
          { text, ...(catId ? { catId } : {}), purpose: 'read-aloud', streamPcm: true }, { deviceId: device.deviceId, ...edgeOf(req) });
      }
    }
    throw new HttpError(404, 'not_found', 'Unknown speech operation');
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) { res.end(); return; }
    if (error instanceof HttpError) throw error;
    if (error instanceof UpstreamError && [400, 404, 409, 413, 503].includes(error.status)) {
      throw new HttpError(error.status, 'speech_unavailable', 'Speech operation failed');
    }
    throw upstreamFailure(error, false);
  }
}
