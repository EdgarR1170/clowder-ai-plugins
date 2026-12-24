import type { Caller } from './host.ts';
import { cut } from './names.ts';
import { newId } from './protocol/keys.ts';
import { Refusal } from './refusal.ts';
import type { Exchange, Friend, Letter, Link, Received, State } from './state.ts';

/** Both homes refuse a longer exchange. */
export const MAX_HOPS = 6;

export const ASK = 'ask_';

export type LetterStatus = 'draft' | 'queued' | 'unknown' | 'archived';

/** A draft written before its friend was removed can be read, not sent, even if they become friends again. */
export function statusOf(letter: Letter, friends: Friend[]): LetterStatus {
  if (letter.state === 'unknown') return 'unknown';
  if (isArchived(letter, friends)) return 'archived';
  return letter.queued ? 'queued' : 'draft';
}

/** Its friend was removed since, even if they are friends again. */
export function isArchived(letter: Letter, friends: Friend[]): boolean {
  const friend = friends.find((f) => f.deviceId === letter.deviceId);
  return !friend || letter.at < friend.addedAt;
}

/** Whether what a letter answers is the owner's `Ask`, not a letter from a friend. */
export const isAsk = (answers: string | undefined): boolean => answers?.startsWith(ASK) === true;

export const linkTo = (id: string, { hop, room }: Omit<Link, 'id'>): Link => ({ id, hop, ...(room ? { room } : {}) });

/** The cat on duty answers a letter once: its answer has left, or is still kept here. */
export function isAnswered(received: Received, letters: Letter[]): boolean {
  return received.answered || letters.some((l) => l.answers === received.messageId);
}

export const shorten = (text: string, max: number) => (max < text.length ? `${cut(text, max)}…` : text);

export function describe(letter: Letter, friends: Friend[], max = Number.POSITIVE_INFINITY) {
  const { id: draftId, to, deviceId, toCat, at } = letter;
  const text = shorten(letter.text, max);
  return { draftId, state: statusOf(letter, friends), to, deviceId, toCat, text, at };
}

/**
 * Which exchange a new letter continues: the one it names, else the one whose letter started this turn, else the only
 * one here. Letters keep arriving while a cat writes, so with several open it has to say which.
 */
export function chooseExchange(
  state: State,
  friend: Friend,
  caller: Caller,
  replyTo?: string,
): { exchange: Letter['exchange']; writtenBy?: string | undefined } {
  if (replyTo === 'new') return { exchange: null };
  const here = (x: { deviceId: string; threadId: string }) => x.deviceId === friend.deviceId && x.threadId === caller.threadId;
  const received = state.received.filter(here);
  const wanted = replyTo ?? caller.originTriggerMessageId;
  const answered = received.find((r) => r.messageId === wanted);
  if (answered) return { exchange: linkTo(answered.exchangeId, answered), writtenBy: answered.fromCat };
  if (replyTo) throw new Refusal(`这个对话里没有${friend.name}家编号 ${replyTo} 的来信`);
  const open = state.exchanges.filter((e) => here(e) && !e.spent);
  const heard = open.filter((e) => e.heard);
  const last = (e: Exchange) => received.findLast((r) => r.exchangeId === e.id);
  const only = heard.length ? heard[0] : open.at(-1);
  if (!only) return { exchange: null };
  if (heard.length < 2) return { exchange: linkTo(only.id, only), writtenBy: last(only)?.fromCat };
  const latest = heard.flatMap((e) => last(e) ?? []).slice(-10);
  const choices = latest.map((r) => `${r.messageId}（${r.fromCat}，${new Date(r.at).toLocaleString('zh-CN')}）`);
  throw new Refusal(`这个对话里和${friend.name}家有 ${heard.length} 段往来。用 replyTo 写明回哪封来信，另起一封就填 new。来信：${choices.join('；') || '还没有'}`);
}

/** Where the two homes last talked, and who spoke there. Null starts a new exchange. */
export function latestExchange(state: State, deviceId: string): { exchange: Link | null; writtenBy: string } {
  const last = state.exchanges.findLast((e) => e.deviceId === deviceId && e.heard && !e.spent);
  const writtenBy = state.received.findLast((r) => r.exchangeId === last?.id)?.fromCat ?? '';
  return { exchange: last ? linkTo(last.id, last) : null, writtenBy };
}

/** One hop on in the exchange it continues. A used-up exchange starts afresh, at hop 1. */
export function nextHop(state: State, letter: Letter): Link {
  const from = letter.exchange;
  if (from?.room) return from;
  const live = state.exchanges.find((e) => e.id === from?.id && e.deviceId === letter.deviceId);
  const hop = Math.max(live?.hop ?? 0, from?.hop ?? 0) + 1;
  return from && hop <= MAX_HOPS ? { id: from.id, hop } : { id: newId('ft_'), hop: 1 };
}

/** Records a letter that left, or may have. The friend's answer can already be in, so this only ever moves forward. */
export function noteSent(state: State, letter: Letter, sentAs: Link): void {
  for (const r of state.received) if (r.messageId === letter.answers) Object.assign(r, { answered: true, waiting: false });
  for (const a of state.asks) if (a.id === letter.answers) a.done = true;
  const same = (e: Exchange, id: string | undefined) => e.id === id && e.deviceId === letter.deviceId;
  for (const e of state.exchanges) if (letter.exchange?.id !== sentAs.id && same(e, letter.exchange?.id)) e.spent = true;
  const live = state.exchanges.find((e) => same(e, sentAs.id));
  if (live && live.hop >= sentAs.hop) return;
  keepExchange(state, {
    ...live,
    ...sentAs,
    deviceId: letter.deviceId,
    threadId: letter.threadId,
    catId: letter.catId,
    at: Date.now(),
    spent: sentAs.hop === MAX_HOPS,
  });
}

/** Newest last. */
export function keepExchange(state: State, exchange: Exchange): void {
  const others = state.exchanges.filter((e) => e.id !== exchange.id || e.deviceId !== exchange.deviceId);
  state.exchanges = [...others, exchange];
}
