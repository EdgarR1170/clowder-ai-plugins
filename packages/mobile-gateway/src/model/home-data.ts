/**
 * The host's shared home data (cat-cafe F124 data contract v1), computed once for the desktop and the
 * phone (protocol v1, "What the app shows"):
 *
 *   GET /api/home/constellation?limit=24
 *   200 { v: 1, generatedAt, stars: HomeStar[], waiting: HomeWaitingItem[], ..., allCount }
 *
 * Home says what waits on him; answering it, and what no longer lights a line (a week old, or asking nothing of
 * him), is the mailbox's (`/v1/todo`), so the host's `stale` and `quiet` lists are not taken here.
 *
 * `ask` (construction plan item 10): what the host's status cat read an @ to ask of him, in one line.
 *
 * The response is checked here, at the boundary: an entry that does not have the contract's shape is
 * left out, and a body that is not v1 is not used at all. The gateway keeps only the fields it shows;
 * the host's ranking score stays upstream, while the gateway presents pin and run signals from its live view.
 */

import { HOME_ROWS } from '../constants.js';
import type { StarWhy } from './protocol.js';

export interface StarWaiting {
  readonly count: number;
  readonly oldestAt: number;
}

export interface HomeKid {
  readonly threadId: string;
  readonly title: string;
  readonly lastActiveAt: number;
  readonly running: boolean;
  readonly waiting: boolean;
}

export interface HomeStar {
  readonly threadId: string;
  /** 1 is first. */
  readonly rank: number;
  /**
   * In home itself, as the host decides it (every pinned line plus the twelve best unpinned ones); null from a
   * host older than that field, and then the gateway's own rule applies (`isFolded`).
   */
  readonly onHome: boolean | null;
  /** A pinned line the host itself keeps under 「更多」 (too many pins, or quiet for two weeks); it returns once it moves. */
  readonly foldedPin?: boolean;
  /**
   * Its place within home, from 1, as the host orders it (construction plan item 15: what wants the owner,
   * then what runs, then what he has seen); null off home or from a host older than that field.
   */
  readonly homeOrder: number | null;
  /** Others wrote after the owner's read position, as the host keeps it; null from a host older than that field. */
  readonly unread: boolean | null;
  /** The short name the host's status cat wrote; null until it wrote one (the title stands in). */
  readonly name: string | null;
  /** The cat that spoke there last; null when the host does not know. */
  readonly leadCatId: string | null;
  readonly homeFields?: HomeStarFields;
  /** When the owner last spoke there (the host's `ownerLastAt`). */
  readonly ownerLastAt: number | null;
  readonly lastActiveAt: number;
  readonly waiting: StarWaiting | null;
  /** Only the kinds this gateway knows; the others are dropped. */
  readonly why: readonly StarWhy[];
  /** The status cat's one line on where it stands (`writtenAt` is not shown). */
  readonly status: { readonly text: string; readonly asOf: number } | null;
  readonly kids: readonly HomeKid[];
}

/** Canonical per-row facts used by the Home menu and desktop row words. */
export interface HomeStarFields {
  readonly nameSource?: string;
  readonly leadCatSource?: string;
  readonly appearedCatIds?: readonly string[];
  readonly lastOtherAt?: number;
  readonly ownRunningCount?: number;
}

export interface HomeWaitingItem {
  readonly id: string;
  readonly kind: 'mention' | 'approval';
  readonly threadId: string;
  readonly messageId: string;
  readonly catId: string | null;
  /** At most 40 characters. */
  readonly line: string;
  /** At most 600 characters. */
  readonly text: string;
  readonly at: number;
  /** How many messages the conversation had after this @, and when the last came (null: none). Optional. */
  readonly after?: WaitingAfter;
  /** What he is asked to do, one line (at most 30 characters); null until judged and on approvals. Optional. */
  readonly ask?: string | null;
  /** Of the cat's whole words, as the mailbox gives it: an answer is written only on the words his card showed. */
  readonly sourceHash?: string;
}

export interface WaitingAfter {
  readonly messages: number;
  readonly lastAt: number | null;
}

export interface HomeData {
  readonly generatedAt: number;
  readonly stars: readonly HomeStar[];
  readonly waiting: readonly HomeWaitingItem[];
  readonly allCount: number;
}

const MAX_KIDS = 14;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const numberOrNull = (v: unknown): number | null => (isNumber(v) ? v : null);
const textOrNull = (v: unknown): string | null => (isText(v) ? v : null);
const present = <T>(v: T | null): v is T => v !== null;

function whyOf(v: unknown): StarWhy | null {
  if (!isObject(v)) return null;
  switch (v.kind) {
    case 'visits':
      return isNumber(v.days14) && isNumber(v.days60) ? { kind: 'visits', days14: v.days14, days60: v.days60 } : null;
    case 'rhythm':
      return isNumber(v.everyDays) && typeof v.due === 'boolean' ? { kind: 'rhythm', everyDays: v.everyDays, due: v.due } : null;
    case 'galaxy':
      return isNumber(v.activeKids14d) ? { kind: 'galaxy', activeKids14d: v.activeKids14d } : null;
    case 'waiting':
    case 'pinned':
      return { kind: v.kind };
    default:
      return null;
  }
}

function kidOf(v: unknown): HomeKid | null {
  if (!isObject(v) || !isText(v.threadId) || !isNumber(v.lastActiveAt)) return null;
  return {
    threadId: v.threadId,
    title: typeof v.title === 'string' ? v.title : '',
    lastActiveAt: v.lastActiveAt,
    running: v.running === true,
    waiting: v.waiting === true,
  };
}

function starOf(v: unknown): HomeStar | null {
  if (!isObject(v) || !isText(v.threadId) || !isNumber(v.rank) || !isNumber(v.lastActiveAt)) return null;
  const waiting = isObject(v.waiting) && isNumber(v.waiting.count) && isNumber(v.waiting.oldestAt) && v.waiting.count > 0
    ? { count: v.waiting.count, oldestAt: v.waiting.oldestAt }
    : null;
  const status = isObject(v.status) && isText(v.status.text) && isNumber(v.status.asOf) ? { text: v.status.text, asOf: v.status.asOf } : null;
  return {
    threadId: v.threadId,
    rank: v.rank,
    onHome: typeof v.onHome === 'boolean' ? v.onHome : null,
    ...(v.foldedPin === 'over' || v.foldedPin === 'quiet' ? { foldedPin: true } : {}),
    homeOrder: isNumber(v.homeOrder) ? v.homeOrder : null,
    unread: typeof v.unread === 'boolean' ? v.unread : null,
    name: textOrNull(v.name)?.trim() ?? null,
    leadCatId: textOrNull(v.leadCatId),
    ...((typeof v.nameSource === 'string' || typeof v.leadCatSource === 'string' ||
      Array.isArray(v.appearedCatIds) || isNumber(v.lastOtherAt) || isNumber(v.ownRunningCount)) ? { homeFields: {
      ...(typeof v.nameSource === 'string' ? { nameSource: v.nameSource } : {}),
      ...(typeof v.leadCatSource === 'string' ? { leadCatSource: v.leadCatSource } : {}),
      ...(Array.isArray(v.appearedCatIds) ? { appearedCatIds: v.appearedCatIds.filter(isText) } : {}),
      ...(isNumber(v.lastOtherAt) ? { lastOtherAt: v.lastOtherAt } : {}),
      ...(isNumber(v.ownRunningCount) ? { ownRunningCount: v.ownRunningCount } : {}),
    } } : {}),
    ownerLastAt: numberOrNull(v.ownerLastAt),
    lastActiveAt: v.lastActiveAt,
    waiting,
    why: Array.isArray(v.why) ? v.why.map(whyOf).filter(present) : [],
    status,
    kids: Array.isArray(v.kids) ? v.kids.map(kidOf).filter(present).slice(0, MAX_KIDS) : [],
  };
}

function afterOf(v: unknown): WaitingAfter | null {
  if (!isObject(v) || !isNumber(v.messages) || (v.lastAt !== null && !isNumber(v.lastAt))) return null;
  return { messages: v.messages, lastAt: v.lastAt };
}

function waitingOf(v: unknown): HomeWaitingItem | null {
  if (!isObject(v) || !isText(v.id) || !isText(v.threadId) || !isText(v.messageId) || !isNumber(v.at)) return null;
  if (v.kind !== 'mention' && v.kind !== 'approval') return null;
  const after = afterOf(v.after);
  const ask = textOrNull(v.ask)?.trim() ?? null;
  return {
    id: v.id,
    kind: v.kind,
    threadId: v.threadId,
    messageId: v.messageId,
    catId: textOrNull(v.catId),
    line: typeof v.line === 'string' ? v.line : '',
    text: typeof v.text === 'string' ? v.text : '',
    at: v.at,
    ...(after ? { after } : {}),
    ...(ask ? { ask } : {}),
    ...(isText(v.sourceHash) ? { sourceHash: v.sourceHash } : {}),
  };
}

/** The home data in a `GET /api/home/constellation` body; null when the body is not contract v1. */
export function parseHomeData(body: unknown): HomeData | null {
  if (!isObject(body) || body.v !== 1 || !isNumber(body.generatedAt) || !Array.isArray(body.stars) || !Array.isArray(body.waiting)) return null;
  return {
    generatedAt: body.generatedAt,
    stars: body.stars.map(starOf).filter(present),
    waiting: body.waiting.map(waitingOf).filter(present),
    allCount: isNumber(body.allCount) ? body.allCount : 0,
  };
}

/** Past the first HOME_ROWS and not pinned to home: under "更多" on the list, the outer ring in the sky. */
export function isFolded(rank: number, homePinned: boolean): boolean {
  return rank > HOME_ROWS && !homePinned;
}

/**
 * Whether a star is folded (not a home row): the host's `onHome` decides, the one rule for the desktop and the
 * phone; a host older than that field leaves it out, and then `isFolded` does.
 */
export function foldedOf(star: Pick<HomeStar, 'rank' | 'onHome' | 'foldedPin'>, homePinned: boolean): boolean {
  if (star.onHome === null) return isFolded(star.rank, homePinned);
  // Pinned since the host last ranked: on home already. A pin the host folded itself stays folded.
  return !(star.onHome || (homePinned && !star.foldedPin));
}

/** The stars among the conversations the gateway lists, in host order (deleted and system threads are skipped). */
export function listedStars(data: HomeData | null, listed: ReadonlyMap<string, unknown>): HomeStar[] {
  return (data?.stars ?? []).filter((s) => listed.has(s.threadId));
}

/** `ids` and the @s asked in the same conversation before one of them. */
export function withEarlierMentions(data: HomeData, ids: readonly string[]): Set<string> {
  const mentions = data.waiting.filter((w) => w.kind === 'mention');
  const answered = mentions.filter((w) => ids.includes(w.id));
  return new Set([...ids, ...mentions.filter((w) => answered.some((a) => a.threadId === w.threadId && w.at <= a.at)).map((w) => w.id)]);
}

/**
 * The copy without the given waiting items (his answer just went through on the host), so the next `home`
 * event already lacks them. Only what those items lit is recomputed from what is left: a moon whose
 * thread had one goes dark when nothing else waits there, and a star that owned one gets its own summary
 * again (and loses its waiting reason when none is left). Everything else stays as the host sent it: the
 * host may light a moon for a reason the copy does not show.
 */
export function withoutWaiting(data: HomeData, ids: ReadonlySet<string>): HomeData {
  const dropped = data.waiting.filter((w) => ids.has(w.id));
  if (!dropped.length) return data;
  const waiting = data.waiting.filter((w) => !ids.has(w.id));
  const emptied = new Set(dropped.map((w) => w.threadId));
  const left = (threadId: string) => waiting.filter((w) => w.threadId === threadId);
  const stars = data.stars.map((star) => {
    const kids = star.kids.map((k) => (emptied.has(k.threadId) && !left(k.threadId).length ? { ...k, waiting: false } : k));
    if (!emptied.has(star.threadId)) return { ...star, kids };
    const own = left(star.threadId);
    return {
      ...star,
      kids,
      waiting: own.length ? { count: own.length, oldestAt: Math.min(...own.map((w) => w.at)) } : null,
      why: own.length ? star.why : star.why.filter((w) => w.kind !== 'waiting'),
    };
  });
  return { ...data, stars, waiting };
}
