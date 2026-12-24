/**
 * Host `interactive` rich blocks → protocol `InteractiveBlock`, kept only when they pass the host's own check
 * (`isValidRichBlock` / `isValidInteractiveBlock` in `packages/shared/src/types/rich.ts`); the fields are passed as
 * written. A message bound to a runtime conversation decision (`extra.runtimeInteractionCard.requestKind ===
 * 'conversation_decision'`) is answered on the desktop through that decision, so its choices are marked read-only.
 */

import type { InteractiveBlock, InteractiveOption } from './protocol.js';

const TYPES: ReadonlySet<string> = new Set(['select', 'multi-select', 'card-grid', 'confirm']);

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const optional = (o: Record<string, unknown>, key: string, type: 'string' | 'boolean'): boolean =>
  !(key in o) || o[key] === undefined || typeof o[key] === type;

function option(raw: unknown): InteractiveOption | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (!nonEmpty(o.id) || !nonEmpty(o.label) || !optional(o, 'description', 'string')) return null;
  const str = (key: string) => (typeof o[key] === 'string' ? { [key]: o[key] as string } : {});
  const action = o.action && typeof o.action === 'object' && !Array.isArray(o.action) ? (o.action as Record<string, unknown>) : null;
  return {
    id: o.id,
    label: o.label,
    ...str('emoji'),
    ...str('icon'),
    ...str('description'),
    ...str('group'),
    ...(typeof o.customInput === 'boolean' ? { customInput: o.customInput } : {}),
    ...str('customInputPlaceholder'),
    ...(action && typeof action.type === 'string'
      ? { action: { type: action.type, ...(typeof action.endpoint === 'string' ? { endpoint: action.endpoint } : {}) } }
      : {}),
  };
}

export function interactiveBlock(b: Record<string, unknown>, runtimeDecision = false): InteractiveBlock | null {
  if (!nonEmpty(b.id) || b.v !== 1 || typeof b.interactiveType !== 'string' || !TYPES.has(b.interactiveType)) return null;
  if (!optional(b, 'title', 'string') || !optional(b, 'description', 'string') || !optional(b, 'messageTemplate', 'string')) return null;
  if (!optional(b, 'allowRandom', 'boolean') || !optional(b, 'disabled', 'boolean') || !optional(b, 'autoGroup', 'boolean')) return null;
  if ('maxSelect' in b && b.maxSelect !== undefined && !(Number.isInteger(b.maxSelect) && (b.maxSelect as number) >= 1)) return null;
  if ('selectedIds' in b && b.selectedIds !== undefined && !Array.isArray(b.selectedIds)) return null;
  if ('groupId' in b && b.groupId !== undefined && !nonEmpty(b.groupId)) return null;
  if (!Array.isArray(b.options) || b.options.length === 0) return null;
  const options = b.options.map(option);
  if (options.some((o) => o === null)) return null;
  const selectedIds = Array.isArray(b.selectedIds) ? b.selectedIds.filter((id): id is string => typeof id === 'string') : undefined;
  return {
    kind: 'interactive',
    id: b.id,
    interactiveType: b.interactiveType as InteractiveBlock['interactiveType'],
    ...(typeof b.title === 'string' ? { title: b.title } : {}),
    ...(typeof b.description === 'string' ? { description: b.description } : {}),
    options: options as InteractiveOption[],
    ...(typeof b.maxSelect === 'number' ? { maxSelect: b.maxSelect } : {}),
    ...(typeof b.allowRandom === 'boolean' ? { allowRandom: b.allowRandom } : {}),
    ...(typeof b.messageTemplate === 'string' ? { messageTemplate: b.messageTemplate } : {}),
    ...(typeof b.disabled === 'boolean' ? { disabled: b.disabled } : {}),
    ...(selectedIds ? { selectedIds } : {}),
    ...(typeof b.autoGroup === 'boolean' ? { autoGroup: b.autoGroup } : {}),
    ...(typeof b.groupId === 'string' ? { groupId: b.groupId } : {}),
    ...(runtimeDecision ? { runtimeDecision: true } : {}),
  };
}

/** Whether the message's choices are answered through a runtime conversation decision (web `RichBlockContent`). */
export function answeredByRuntimeDecision(extra: Readonly<Record<string, unknown>> | undefined): boolean {
  const card = extra?.runtimeInteractionCard as { requestKind?: unknown } | undefined;
  return card?.requestKind === 'conversation_decision';
}
