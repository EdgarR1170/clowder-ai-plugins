import { createHash } from 'node:crypto';
import { isMediaPath, WORK_REF, workMediaKindOf } from '../model/images.js';
import type { WorkMediaKind } from '../model/protocol.js';
import type { UpstreamWorkArtifact } from './works-routes.js';
import type { RouteServices } from './routes.js';
import { HttpError, upstreamFailure } from './io.js';

export interface CataloguePage {
  readonly artifacts: readonly UpstreamWorkArtifact[];
  readonly total?: number;
  readonly complete?: boolean;
  readonly nextCursor?: string;
  readonly incompleteSources?: boolean;
  readonly workLineage?: 'resolved' | 'unavailable';
}

// The host already computes the displayed work families for its count. Request the
// same rows, retaining compatibility with hosts that still send raw shelf rows.
export const catalogueHeaders = { 'x-cat-cafe-works-projection': 'display' };
export const ENTRY_REF = /^entry:[a-f0-9]{64}$/;

export function location(item: UpstreamWorkArtifact): string | undefined {
  const url = item.work?.presentation?.url ?? item.url;
  if (!url) return undefined;
  if (isMediaPath(url)) return url;
  const raw = url.replace(/^\/api\/workspace\/file\/download\?/, '/api/workspace/file/raw?');
  return isMediaPath(raw) ? raw : undefined;
}

export function catalogueItem(item: UpstreamWorkArtifact, threadId: string) {
  if (item.shelf && item.shelf !== 'work') return null;
  const ref = item.work?.contentRef;
  const revision = item.work?.ownerRevision;
  const published = typeof ref === 'string' && WORK_REF.test(ref) && Number.isSafeInteger(revision) && revision! > 0;
  if (!published && item.shelf !== 'work') return null;
  const appearance = item.work?.presentation ?? item;
  const mime = appearance.mime ?? item.mime ?? '';
  const name = appearance.name ?? item.name ?? '';
  const type = appearance.type ?? item.type;
  const url = location(item);
  let kind: WorkMediaKind;
  if (!published && !url) kind = 'source';
  else if (/^text\/html\b/i.test(mime) || /\.html?$/i.test(name)) kind = 'html';
  else if (/^text\//i.test(mime) || /\.(?:md|mdx|markdown|txt)$/i.test(name)) kind = 'document';
  else if (type === 'file' && !/^(?:image|video)\//i.test(mime)) kind = 'source';
  else if (type === 'pr' || type === 'code' || type === 'audio') kind = 'source';
  else kind = workMediaKindOf(mime, type);
  // An entry is not a writable publication. Its id is a lookup key only. The
  // phone cannot supply a workspace path or turn the key into a different file.
  const identity = ref || (item.ref ? [type, item.ref] :
    item.publicationItem ? [item.sourceMessageId, item.publicationItem] :
    [item.sourceMessageId, item.name, item.createdAt, url]);
  const contentRef = published ? ref :
    'entry:' + createHash('sha256').update(JSON.stringify([threadId, identity])).digest('hex');
  return { kind, contentRef, ownerRevision: published ? revision! : 1, url };
}

export async function threadCatalogue(s: RouteServices, threadId: string): Promise<CataloguePage> {
  if (!threadId || threadId === '.' || threadId === '..' || /[/\\\x00-\x1f]/.test(threadId))
    throw new HttpError(400, 'bad_request', 'Invalid thread');
  let page: CataloguePage;
  try {
    page = await s.upstream.json<CataloguePage>('GET',
      '/api/threads/' + encodeURIComponent(threadId) + '/artifacts?view=works', undefined, catalogueHeaders);
  } catch (e) { throw upstreamFailure(e); }
  if (!Array.isArray(page.artifacts) || page.complete === false)
    throw new HttpError(502, 'upstream_error', 'Could not load this conversation’s works');
  return page;
}

export async function readCatalogueEntry(s: RouteServices, ref: string, threadId: string, revision: number) {
  if (!ENTRY_REF.test(ref) || revision !== 1) throw new HttpError(404, 'work_not_found', 'Unknown catalogue entry');
  const page = await threadCatalogue(s, threadId);
  for (const item of page.artifacts) {
    const value = catalogueItem(item, threadId);
    if (value?.contentRef === ref && value.url && value.kind !== 'source') return { item, ...value, url: value.url };
  }
  throw new HttpError(404, 'work_not_found', 'Work is no longer available');
}

/** The workspace raw URL names the file, but the raw handler only accepts media.
 * Use the text reader just like the desktop. Never return its host filesystem metadata. */
export async function readCatalogueText(s: RouteServices, url: string): Promise<string> {
  try {
    if (url.startsWith('/api/workspace/file/raw?')) {
      const source = new URLSearchParams(url.slice(url.indexOf('?') + 1));
      const worktreeId = source.get('worktreeId');
      const path = source.get('path');
      if (!worktreeId || !path || source.getAll('worktreeId').length !== 1 || source.getAll('path').length !== 1)
        throw new HttpError(404, 'work_not_found', 'Unknown document');
      const file = await s.upstream.json<{binary?: boolean; truncated?: boolean; content?: string}>(
        'GET', '/api/workspace/file?' + new URLSearchParams({ worktreeId, path }));
      if (file.truncated) throw new HttpError(413, 'work_too_large', 'Document too large');
      if (file.binary || typeof file.content !== 'string') throw new HttpError(415, 'unsupported_media_type', 'Text required');
      return file.content;
    }
    const file = await s.upstream.fetchFile(url, { accept: 'text/*', maxBytes: 8_388_608 });
    if (file.status !== 200) throw new HttpError(502, 'upstream_error', 'Cannot read document');
    return new TextDecoder('utf-8', { fatal: true }).decode(file.body);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw upstreamFailure(error, false);
  }
}
