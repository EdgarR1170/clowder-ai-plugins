/**
 * The turn a cat reply belongs to, so the app can fold that turn's memory receipts under it the way the
 * web chat does (the owner's 11-27 choice, option A: a memory write no one has to approve is not its own message; its
 * receipt folds into the reply of the turn that wrote it).
 *
 * The rules are the web's, read from the upstream message as the gateway sees it:
 * - which turn: `recallReplyInvocationId` (packages/web/src/hooks/recall-feed-model.ts);
 * - whether the reply can carry the fold: `canHostMemoryFold`
 *   (packages/web/src/components/memory-groups/memory-receipt-host.ts). The web's frame checks (a reply that draws
 *   nothing, a target-reply frame, a cloud carrier) have no phone counterpart: a message the phone would not draw
 *   never reaches it, and the text the phone shows is the `text` passed here.
 */

import type { ReplyTurn } from './protocol.js';
import type { UpstreamMessage } from './messages.js';

/** Blocks that only show something; a reply carrying any other block (a card, a choice) does not carry a fold. */
const DISPLAY_BLOCKS: ReadonlySet<string> = new Set(['diff', 'checklist', 'media_gallery', 'audio', 'file', 'html_widget']);

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** The reply's turn, or undefined for a message that answers no turn of its own (a cross-thread letter, a non-response lifecycle). */
export function replyTurnOf(m: UpstreamMessage, text: string): ReplyTurn | undefined {
  const extra = m.extra ?? {};
  if (extra.crossPost) return undefined;
  const stream = extra.stream as { turnInvocationId?: unknown; invocationId?: unknown } | undefined;
  const invocationId = m.lifecycle
    ? m.lifecycle.kind === 'response'
      ? nonEmpty(m.lifecycle.invocationId)
      : undefined
    : (nonEmpty(stream?.turnInvocationId) ?? nonEmpty(stream?.invocationId));
  if (!invocationId) return undefined;
  const rich = extra.rich as { blocks?: unknown } | undefined;
  const blocks = Array.isArray(rich?.blocks) ? rich.blocks : [];
  const displayOnly = blocks.every((block) => {
    const b = block as { kind?: unknown; type?: unknown } | null;
    const kind = b?.kind ?? b?.type;
    return typeof kind === 'string' && DISPLAY_BLOCKS.has(kind);
  });
  return {
    invocationId,
    response: m.lifecycle?.kind === 'response',
    canHostMemory: displayOnly && Boolean(text.trim()) && !extra.watcher,
  };
}
