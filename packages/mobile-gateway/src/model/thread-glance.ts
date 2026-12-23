/**
 * The slip under an approved open-thread card says what that conversation is up to, as on the desktop: the last thing a
 * cat said there and the newest work it delivered (the host's `GET /api/threads/glance`). The host picks both from the
 * conversation's last few messages; the gateway only puts them in the phone's words: the cat as a `CatRef`, and a saved
 * work as the same `work` block a message carries, so the phone opens it the way it opens that block.
 *
 * Whether the conversation is running or waiting for the owner is not here: the phone reads that from home, which
 * changes live, as the desktop slip does.
 */

import { workBlock } from './images.js';
import type { CatRef, WorkBlock } from './protocol.js';

/** The host's `THREAD_GLANCE_MAX_IDS`: the most conversations one read answers. */
export const GLANCE_MAX_IDS = 24;
/** The host's own id check for a glance read; anything else is refused before it is asked. */
const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,200}$/;

export interface GlanceLine {
  readonly cat: CatRef;
  readonly text: string;
  readonly at: number;
  readonly messageId: string;
}

/**
 * The newest work in the conversation. A saved work carries its `work` block and opens in the work viewer; a work the
 * message itself carries (a picture, a file, an html block) has none and opens the conversation at that message,
 * where the phone already shows it.
 */
export interface GlanceWork {
  readonly title: string;
  readonly messageId: string;
  readonly at: number;
  readonly block?: WorkBlock;
}

export interface ConversationGlance {
  readonly conversationId: string;
  /** Null when none of the last few messages is a cat speaking. */
  readonly line: GlanceLine | null;
  /** Null when none of the last few messages delivers a work. */
  readonly work: GlanceWork | null;
}

/** The `ids` of a glance read, distinct and in order; null when one is malformed or there are none or too many. */
export function parseGlanceIds(raw: string | null): string[] | null {
  if (!raw) return null;
  const ids = [...new Set(raw.split(','))];
  if (ids.length > GLANCE_MAX_IDS || !ids.every((id) => CONVERSATION_ID.test(id))) return null;
  return ids;
}

type Raw = Record<string, unknown>;

function record(value: unknown): Raw | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function time(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function lineOf(raw: unknown, cat: (catId: string) => CatRef | null): GlanceLine | null {
  const r = record(raw);
  const catId = text(r?.catId);
  const said = text(r?.text);
  const at = time(r?.at);
  const messageId = text(r?.messageId);
  const ref = catId ? cat(catId) : null;
  return ref && said && at !== null && messageId ? { cat: ref, text: said, at, messageId } : null;
}

function workOf(raw: unknown): GlanceWork | null {
  const r = record(raw);
  const messageId = text(r?.messageId);
  const at = time(r?.at);
  if (!r || !messageId || at === null) return null;
  if (r.kind === 'reference') {
    // The host's work card as the chat writes it, read by the same mapping a message's card goes through.
    const block = workBlock({ title: r.title, meta: { kind: 'work_reference', mediaType: r.mediaType, reference: r.reference } });
    const title = text(r.title) ?? block?.title;
    if (!title) return null;
    return { title, messageId, at, ...(block ? { block } : {}) };
  }
  if (r.kind === 'artifact') {
    const title = text(record(r.artifact)?.name);
    return title ? { title, messageId, at } : null;
  }
  return null;
}

/** The host's glance answer in the phone's words; an item it cannot read is left out, as the host leaves out lines. */
export function glanceFromHost(body: unknown, cat: (catId: string) => CatRef | null): ConversationGlance[] {
  const items = record(body)?.items;
  if (!Array.isArray(items)) return [];
  return items.flatMap((raw) => {
    const r = record(raw);
    const conversationId = text(r?.threadId);
    if (!r || !conversationId) return [];
    return [{ conversationId, line: lineOf(r.line, cat), work: workOf(r.work) }];
  });
}
