import type { PageView } from '../src/page.ts';
import { copyText as c } from './copy.ts';
import { escape, postmark, stamp, when } from './stamp.ts';

type Open = NonNullable<PageView['open']>;
type Arrived = Open['letters'][number];
type Unsent = Open['unsent'][number];
export type Friend = PageView['friends'][number];

export const button = (act: string, label: string, kind = 'secondary', extra = '') =>
  `<button type="button" class="btn ${kind}" data-act="${escape(act)}" ${extra}>${escape(label)}</button>`;

/** Cats write Markdown. Bold and code are drawn; everything else, addresses included, stays as they typed it. */
const inline = (text: string) =>
  escape(text)
    .split(/(`[^`\n]+`)/)
    .map((part, i) => (i % 2 ? `<code>${part.slice(1, -1)}</code>` : part.replace(/\*\*(\S(?:[^*\n]*\S)?)\*\*/g, '<strong>$1</strong>')))
    .join('');
export const plain = (text: string) => text.replace(/\*\*|`/g, '');

const body = (text: string) => `<div class="text">${text.split(/\n{2,}/).map((p) => `<p>${inline(p)}</p>`).join('')}</div>`;

const paper = (kind: string, l: { from: string; to: string; catId?: string; text: string }, mark: string, foot: string) =>
  `<article class="letter ${kind}"><header><dl><dt>${c.from}</dt><dd>${escape(l.from)}</dd>${l.to ? `<dt>${c.to}</dt><dd>${escape(l.to)}</dd>` : ''}</dl>${mark}${stamp(l.from, l.catId)}</header>${body(l.text)}<footer>${foot}</footer></article>`;

export function arrivedLetter(mail: Arrived, friend: Friend, home: string, landing: boolean): string {
  const l = { ...mail, from: mail.from || (mail.mine ? c.someone : c.himself(friend.name)) };
  const side = l.mine ? 'mine' : 'theirs';
  // What is said in a room is talk, one line after another; it does not get an envelope each.
  if (l.room)
    return `<article class="said ${side}">${stamp(l.from, l.catId)}<div><b>${escape(l.from)}</b>${body(l.text)}<span class="quiet">${escape((l.mine ? c.posted : c.heard)(when(l.at)))}</span></div></article>`;
  return paper(side, l, postmark(l.mine ? home : friend.name, l.at, landing), `<span class="quiet">${escape((l.mine ? c.delivered : c.received)(when(l.at)))}</span>`);
}

export function unsentLetter(l: Unsent, friend: Friend, ui: { ask: string | null; busy: string | null }): string {
  if (ui.ask === l.id) return paper('mine open', l, '', `<p class="note">${c.discardAsk}</p>${button(`discard:${l.id}`, c.del, 'danger')}${button('unask', c.cancel, 'ghost')}`);
  const discard = button(`ask:${l.id}`, c.del, 'ghost');
  if (l.state === 'draft') {
    const sending = ui.busy === `send:${l.id}`;
    return paper('mine open', l, `<span class="badge">${c.draft}</span>`, sending ? button('', c.sending, 'primary', 'disabled') : `${button(`send:${l.id}`, c.send, 'primary')}${discard}`);
  }
  const why = { queued: c.queued(friend.name), unknown: c.unknown(friend.name), archived: c.archived }[l.state];
  return paper('mine open', l, '', `<p class="note warn">${escape(why)}</p>${discard}`);
}
