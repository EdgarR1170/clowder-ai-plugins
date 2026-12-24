import type { PageView } from '../src/page.ts';
import { copyText as c } from './copy.ts';
import { markdown } from './markdown.ts';
import { escape, postmark, stamp, when } from './stamp.ts';

type Open = NonNullable<PageView['open']>;
type Arrived = Open['letters'][number];
type Unsent = Open['unsent'][number];
type Ask = Open['asks'][number];
export type Friend = PageView['friends'][number];

export const button = (act: string, label: string, kind = 'secondary', extra = '') =>
  `<button type="button" class="btn ${kind}" data-act="${escape(act)}" ${extra}>${escape(label)}</button>`;

/** About as many lines as fit on a screen. */
const LONG = 24;
const CHARACTERS_A_LINE = 40;
const isLong = (text: string) => text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / CHARACTERS_A_LINE)), 0) > LONG;

const body = (text: string) => `<div class="text">${markdown(text)}</div>`;

/** A long letter that arrived shows how it begins, so the ones around it stay in sight. */
function folded(mail: { id: string; text: string }, unfolded: ReadonlySet<string>): string {
  if (!isLong(mail.text)) return body(mail.text);
  const open = unfolded.has(mail.id);
  return `<div class="long${open ? '' : ' shut'}">${body(mail.text)}${button(`fold:${mail.id}`, open ? c.less : c.whole, 'ghost', `aria-expanded="${open}"`)}</div>`;
}

const paper = (kind: string, l: { from: string; to: string; catId?: string; person: boolean }, text: string, mark: string, foot: string) =>
  `<article class="letter ${kind}"><header><dl><dt>${c.from}</dt><dd>${escape(l.from)}</dd>${l.to ? `<dt>${c.to}</dt><dd>${escape(l.to)}</dd>` : ''}</dl>${mark}${stamp(l.from, l.catId, l.person)}</header>${text}<footer>${foot}</footer></article>`;

export function arrivedLetter(mail: Arrived, friend: Friend, home: string, landing: boolean, unfolded: ReadonlySet<string> = new Set()): string {
  const person = !mail.from && !mail.catId;
  const l = { ...mail, person, from: mail.from || (!mail.mine ? c.himself(friend.name) : person ? c.myself : c.someone) };
  const text = folded(l, unfolded);
  const side = l.mine ? 'mine' : 'theirs';
  // What is said in a room is talk, one line after another; it does not get an envelope each.
  if (l.room)
    return `<article class="said ${side}">${stamp(l.from, l.catId, person)}<div><b>${escape(l.from)}</b>${text}<span class="quiet">${escape((l.mine ? c.posted : c.heard)(when(l.at)))}</span></div></article>`;
  return paper(side, l, text, postmark(l.mine ? home : friend.name, l.at, landing), `<span class="quiet">${escape((l.mine ? c.delivered : c.received)(when(l.at)))}</span>`);
}

/** It stays at home, so it does not look like something that was sent. */
export const askedOf = ({ to, text, at }: Ask): string => `<aside class="asked"><b>${escape(c.told(to))}</b><p>${escape(text)}</p><span class="quiet">${escape(when(at))}</span></aside>`;

export function unsentLetter(unsent: Unsent, friend: Friend, ui: { ask: string | null; busy: string | null }): string {
  const l = { ...unsent, person: !unsent.from, from: unsent.from || c.myself };
  // He decides about the whole of it, so it is never folded.
  const text = body(l.text);
  if (ui.ask === l.id) return paper('mine open', l, text, '', `<p class="note">${c.discardAsk}</p>${button(`discard:${l.id}`, c.del, 'danger')}${button('unask', c.cancel, 'ghost')}`);
  const discard = button(`ask:${l.id}`, c.del, 'ghost');
  if (l.state === 'draft') {
    const sending = ui.busy === `send:${l.id}`;
    return paper('mine open', l, text, `<span class="badge">${c.draft}</span>`, sending ? button('', c.sending, 'primary', 'disabled') : `${button(`send:${l.id}`, c.send, 'primary')}${discard}`);
  }
  const why = { queued: c.queued(friend.name), unknown: c.unknown(friend.name), archived: c.archived }[l.state];
  return paper('mine open', l, text, '', `<p class="note warn">${escape(why)}</p>${discard}`);
}
