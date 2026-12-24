/**
 * Upstream `/api/messages` items → protocol Message, and who counts as "the owner speaking".
 *
 * Owner's own messages: `from.kind == 'user'` and `type` is not `connector`/`system`.
 * Cat messages: `from.kind == 'agent'`, minus watcher and scheduler notices.
 * Guests: what a plugin brings into the conversation (`from.kind == 'plugin'`, a letter from a friend's
 * cat) and people writing from another chat app (`external` with a `sender`), minus notices for the cats.
 * Everything else is dropped unless it is on the short keep list below (shown as `other`).
 */

import { blocksOf } from './blocks.js';
import { FILES_ONLY_TEXT, filesOf, PICTURES_ONLY_TEXT, picturesOf } from './images.js';
import { splitBubbles } from './bubbles.js';
import { processOf, type UpstreamToolEvent } from './process.js';
import type { ProposalResolutionLookup } from './proposals.js';
import { splitReply, type ReplyPositions } from './reply-split.js';
import { replyTurnOf } from './reply-turn.js';
import type { Message, MessageAuthor } from './protocol.js';

export interface UpstreamFrom {
  readonly kind?: string;
  readonly userId?: string;
  readonly catId?: string;
  readonly connectorId?: string;
  readonly instanceId?: string;
  readonly service?: string;
  /** Who wrote it in the other chat app; absent on the host's own notices. */
  readonly sender?: UpstreamSender;
}

export interface UpstreamSender {
  readonly id?: string;
  readonly name?: string;
}

export interface UpstreamMessage {
  readonly id: string;
  readonly type?: string;
  readonly from?: UpstreamFrom;
  readonly catId?: string | null;
  readonly content?: string;
  readonly contentBlocks?: readonly unknown[];
  readonly timestamp: number;
  readonly timelineOrderAt?: number;
  readonly clientMessageId?: string;
  readonly origin?: string;
  readonly toolEvents?: readonly UpstreamToolEvent[];
  readonly isDraft?: boolean;
  readonly source?: { readonly connector?: string; readonly label?: string; readonly sender?: UpstreamSender };
  readonly extra?: Readonly<Record<string, unknown>>;
  readonly lifecycle?: { readonly kind?: string; readonly status?: string; readonly invocationId?: string };
  readonly variant?: string;
  readonly visibility?: string;
  readonly whisperTo?: readonly string[];
  readonly replyTo?: string;
  readonly replyPreview?: { readonly content?: string; readonly deleted?: boolean; readonly kind?: string };
}

/**
 * Connector notices that never reach the phone (watcher, hold-ball, schedule, approval receipts, plumbing).
 * A plugin's messages are shown unless they are named here, so a new plugin is never silently missing;
 * a plugin that posts to wake a cat, or posts a card the approvals list already shows, belongs here.
 */
export const DROPPED_CONNECTORS: ReadonlySet<string> = new Set([
  'hold-ball',
  'scheduler',
  'watcher-panel',
  'approval-hub',
  'deployment-wait',
  'github-wait',
  'github-notification',
  'memory-approval-card',
  'xiangqi',
  'feedback.identity',
  'worktree-lifecycle',
  'callback-auth',
  'native-session-seal',
  'a2a-routing-mode',
  'runtime-interaction',
  'multi-mention-result',
  'content-review',
  'content-modification-result',
  'development-return',
  'egress-alert',
  'frustration-auto-issue',
  'cloud-bridge-status',
  'vote-result',
  'routing-guard-failure',
]);

/** Connector notices kept as `other`: they tell the owner something failed. */
export const KEPT_CONNECTORS: ReadonlySet<string> = new Set(['system-warning']);

export type MessageClass = 'owner' | 'cat' | 'guest' | 'other' | 'drop';

function connectorOf(m: UpstreamMessage): string | undefined {
  return m.source?.connector ?? m.from?.connectorId;
}

/** A message still being written: it is counted once it settles. */
export function isDraft(m: UpstreamMessage): boolean {
  return m.lifecycle?.status === 'processing' || m.isDraft === true;
}

export function classifyMessage(m: UpstreamMessage): MessageClass {
  const extra = m.extra ?? {};
  if (extra.watcher || extra.scheduler) return 'drop';
  const connector = connectorOf(m);
  if (connector && DROPPED_CONNECTORS.has(connector)) return 'drop';
  const kind = m.from?.kind;
  if (kind === 'user' && m.type !== 'connector' && m.type !== 'system') return 'owner';
  if (kind === 'agent' || (!m.from && m.type === 'assistant' && m.catId)) {
    if (m.lifecycle?.kind === 'delivery_failure' || m.variant === 'error') return 'other';
    return 'cat';
  }
  if (m.lifecycle?.kind === 'delivery_failure') return 'other';
  if (connector && KEPT_CONNECTORS.has(connector)) return 'other';
  if (kind === 'plugin' || (kind === 'external' && m.from?.sender?.id)) return 'guest';
  return 'drop';
}

/** The name the desktop puts above it (`resolveMessageSender`): the person, or the plugin and who speaks through it. */
function guestName(m: UpstreamMessage): string | undefined {
  const label = m.source?.label;
  if (m.from?.kind === 'external') return m.from.sender?.name ?? label;
  const speaker = m.source?.sender?.name;
  return label && speaker && speaker !== label ? `${label} · ${speaker}` : (label ?? speaker);
}

interface QuoteAttachment {
  readonly kind?: string;
  readonly text?: string;
  readonly comment?: string;
  readonly source?: { readonly kind?: string; readonly messageId?: string };
}

function quoteAttachment(m: UpstreamMessage): QuoteAttachment | undefined {
  for (const block of m.contentBlocks ?? []) {
    if (!block || typeof block !== 'object') continue;
    const b = block as { type?: string; attachment?: QuoteAttachment };
    if (b.type === 'context_attachment' && b.attachment?.kind === 'quote') return b.attachment;
  }
  return undefined;
}

/**
 * The sentence this message answers: the owner's quote-and-comment attachment, otherwise the
 * message it replies to (upstream `replyTo` with its hydrated `replyPreview`).
 */
export function quoteOf(m: UpstreamMessage): Message['quote'] {
  const q = quoteAttachment(m);
  if (q?.text && q.source?.kind === 'message' && q.source.messageId) return { text: q.text, sourceMessageId: q.source.messageId };
  const preview = m.replyPreview;
  if (m.replyTo && preview?.content?.trim() && !preview.deleted && preview.kind !== 'scheduler_trigger')
    return { text: preview.content, sourceMessageId: m.replyTo };
  return null;
}

export interface CatNames {
  (catId: string): { readonly name: string; readonly model: string | null };
}

export function catIdOf(m: UpstreamMessage): string | null {
  return m.from?.catId ?? m.catId ?? null;
}

export function mapMessage(
  m: UpstreamMessage,
  conversationId: string,
  cats: CatNames,
  resolutions?: ProposalResolutionLookup,
): Message | null {
  const cls = classifyMessage(m);
  if (cls === 'drop') return null;
  const quote = quoteOf(m);
  // Pictures and files attached to the message itself come first, before rich blocks.
  const pictures = picturesOf(m.contentBlocks);
  const files = filesOf(m.contentBlocks);
  const blocks = [...(pictures ? [pictures] : []), ...(files ? [files] : []), ...blocksOf(m.extra, resolutions)];
  // Markdown stays as written: the app resolves /thread/… and /group/… links itself.
  const positions: ReplyPositions = { final: [], earlier: [] };
  const split = cls === 'cat' ? splitReply(m, conversationId, positions) : null;
  const written = split ? split.text : (m.content ?? '').trim() ? (m.content ?? '') : (quoteAttachment(m)?.comment ?? '');
  // The words the gateway sent with pictures/files alone are not the owner's: the phone shows just the attachments.
  const placeholderOnly =
    cls === 'owner' &&
    ((pictures && written.trim() === PICTURES_ONLY_TEXT) || (files && written.trim() === FILES_ONLY_TEXT));
  const text = placeholderOnly ? '' : written;
  if (!text.trim() && !quote && !blocks.length && !split?.earlier.length) return null;
  let author: MessageAuthor;
  if (cls === 'owner') author = { kind: 'user' };
  else if (cls === 'cat') {
    const catId = catIdOf(m) ?? 'unknown';
    const { name, model } = cats(catId);
    author = { kind: 'cat', catId, name, ...(model ? { model } : {}) };
  } else {
    const name = cls === 'guest' ? guestName(m) : m.source?.label;
    author = { kind: cls, ...(name ? { name } : {}) };
  }
  const earlier = split ? split.earlier.map((e) => ({ text: e.text })) : [];
  const replyTurn = cls === 'cat' ? replyTurnOf(m, text) : undefined;
  const whisperTo = m.visibility === 'whisper' && Array.isArray(m.whisperTo) ? m.whisperTo.filter((id) => typeof id === 'string' && id) : [];
  return {
    id: m.id,
    // A UUID compared case-insensitively; always lowercase toward the phone (protocol, send endpoint).
    clientId: cls === 'owner' && m.clientMessageId ? m.clientMessageId.toLowerCase() : null,
    conversationId,
    author,
    text,
    at: m.timestamp,
    quote,
    blocks,
    earlier,
    ...(split ? { bodyPositions: positions } : {}),
    bubbles: cls === 'cat' ? splitBubbles(text) : [],
    process: cls === 'cat' ? processOf(earlier, m.toolEvents) : null,
    ...(replyTurn ? { replyTurn } : {}),
    ...(whisperTo.length ? { whisperTo } : {}),
  };
}

/** Upstream history cursor ("timestamp:id") for a message id we have seen or can parse. */
export function cursorFor(messageId: string, knownTimestamp?: number): string | null {
  if (knownTimestamp !== undefined) return `${knownTimestamp}:${messageId}`;
  const m = messageId.match(/^(\d{13,16})-/);
  return m ? `${Number(m[1])}:${messageId}` : null;
}
