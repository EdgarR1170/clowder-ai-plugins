import type { PageView } from '../src/page.ts';
import type { Why } from '../src/refusal.ts';
import { close, copy, get, post } from './bridge.ts';
import { copyText as c } from './copy.ts';
import { arrivedLetter, askedOf, button, type Friend, unsentLetter } from './letters.ts';
import { plain } from './markdown.ts';
import { escape, hasPortrait, SHARED, setPortrait, stamp } from './stamp.ts';

const POLL_MS = 5000;
const MORE = 40;

let view: PageView | null = null;
let lost = false;
const ui = {
  adding: document.documentElement.dataset.start === 'add',
  friend: '',
  /** Narrow windows show one side at a time. */
  side: document.documentElement.dataset.start === 'add' ? 'detail' : 'list',
  show: MORE,
  menu: false,
  ask: null as string | null,
  busy: null as string | null,
  /** What came of the last thing he did: said once, next to where he did it. */
  said: null as { text: string; bad: boolean; by?: 'words' } | null,
  copied: false,
  landed: null as string | null,
  unfolded: new Set<string>(),
};
/** What he has begun to write, by friend. */
const words = new Map<string, string>();

const $ = (id: string) => document.getElementById(id) as HTMLElement;
document.title = c.title;
document.body.insertAdjacentHTML('beforeend', SHARED);
$('detail').innerHTML = '<header id="head"></header><div id="notice"></div><div id="body"></div><div id="write"></div>';

/** Only what changed is redrawn, so a poll never takes the text he is typing or his place in a letter. */
const painted = new Map<string, string>();
function paint(id: string, html: string): boolean {
  if (painted.get(id) === html) return false;
  painted.set(id, html);
  const field = document.activeElement as HTMLInputElement | null;
  const typing = field?.id && $(id).contains(field) ? { id: field.id, value: field.value } : null;
  $(id).innerHTML = html;
  const again = typing && (document.getElementById(typing.id) as HTMLInputElement | null);
  if (again) {
    again.value = typing.value;
    again.focus();
  }
  return true;
}

const onlyList = () => matchMedia('(max-width: 640px)').matches && ui.side === 'list';
const current = () => view?.friends.find((f) => f.deviceId === ui.friend);

function list(v: PageView): string {
  const trouble = lost ? c.lost : v.problem ? (v.home.friendId ? c.offRelay : c.setUp) : '';
  const requests = v.requests.map((r) =>
    r.from === 'them'
      ? `<div class="request"><p><b>${escape(r.name)}</b> ${c.wantsIn}</p>${r.note ? `<p class="quiet">${escape(r.note)}</p>` : ''}<p class="mono">${escape(r.friendId)}</p>${button(`accept:${r.deviceId}`, c.accept, 'primary', busy(`accept:${r.deviceId}`))}${button(`reject:${r.deviceId}`, c.reject, 'ghost', busy(`reject:${r.deviceId}`))}</div>`
      : `<div class="request ours"><p><b>${escape(r.name)}</b></p><p class="quiet">${c.waitingFor}</p>${button(`withdraw:${r.deviceId}`, c.withdraw, 'secondary', busy(`withdraw:${r.deviceId}`))}</div>`,
  );
  return `<h2>${c.title}</h2>${trouble ? `<p class="trouble" role="status">${escape(trouble)}</p>` : ''}<div class="rows">${requests.join('')}${v.friends.map(row).join('')}</div>${button('add', c.add, 'secondary', `aria-current="${ui.adding}"`)}`;
}

const busy = (act: string) => (ui.busy === act ? 'disabled' : '');

function row(f: Friend): string {
  const here = !ui.adding && !onlyList() && f.deviceId === ui.friend;
  const cats = (f.cats.length ? f.cats : [f.name]).slice(0, 2);
  const last = f.last ? c.says(f.last.mine ? c.me : f.last.from || c.himself(f.name), plain(f.last.text)) : f.cats.join('、');
  const news = here ? '' : f.unread ? c.newLetters(f.unread) : f.drafts ? c.draftWaiting : '';
  return `<button type="button" class="row" data-act="friend:${f.deviceId}" aria-current="${here}"><span class="pile">${cats.map((name) => stamp(name)).reverse().join('')}<i class="dot ${f.online ? 'on' : ''}"></i></span><span class="who"><b>${escape(f.name)}</b>${news ? `<span class="badge on">${news}</span>` : `<span class="clip">${escape(last)}</span>`}</span></button>`;
}

function head(v: PageView, f: Friend | undefined): string {
  const back = `<button type="button" class="icon back" data-act="back" aria-label="${c.back}">‹</button>`;
  if (ui.adding) return `<div class="title">${back}<h3>${c.add}</h3></div>`;
  if (!f) return '';
  const menu = ui.menu ? `<div class="menu" role="menu"><button type="button" role="menuitem" class="danger" data-act="ask:friend">${c.remove}</button></div>` : '';
  return `<div class="title">${back}<div><h3>${escape(f.name)}</h3><p class="quiet"><i class="dot ${f.online ? 'on' : ''}"></i>${f.online ? c.online : c.offline}${f.cats.length ? ` · ${escape(f.cats.join('、'))}` : ''}</p></div>${v.home.duty ? `<span class="duty quiet">${stamp(v.home.duty.name, v.home.duty.id)}${escape(c.duty(v.home.duty.name))}</span>` : ''}<button type="button" class="icon more" data-act="menu" aria-label="${c.more}" aria-expanded="${ui.menu}">⋯</button>${menu}</div><label class="keep"><span>${c.note}</span><input id="note" maxlength="200" autocomplete="off" placeholder="${c.noteHint}" value="${escape(f.note)}"></label>`;
}

function notice(f: Friend | undefined): string {
  if (ui.adding) return '';
  if (f && ui.ask === 'friend') return `<div class="bar"><p>${escape(c.removeAsk(f.name))}</p>${button(`remove:${f.deviceId}`, c.remove, 'danger')}${button('unask', c.cancel, 'ghost')}</div>`;
  return ui.said && !ui.said.by ? `<div class="bar" role="status"><p class="${ui.said.bad ? 'bad' : ''}">${escape(ui.said.text)}</p></div>` : '';
}

function adding(v: PageView): string {
  const waiting = ui.busy === 'submit';
  const said = ui.said ? `<p id="said" class="note ${ui.said.bad ? 'bad' : ''}" role="${ui.said.bad ? 'alert' : 'status'}">${escape(ui.said.text)}</p>` : '';
  const card = v.home.friendId
    ? `<section class="form"><h4>${c.card}</h4><output class="id">${v.home.friendId}</output><p class="quiet">${c.cardHint}</p>${button('copy', ui.copied ? c.copied : c.copyCard)}</section>`
    : '';
  return `<div class="page"><div class="form"><label for="code">${c.theirId}</label><div class="inline"><input id="code" autocomplete="off" spellcheck="false" placeholder="XXXX-XXXX-XXXX-XXXX" ${ui.said?.bad ? 'aria-invalid="true" aria-describedby="said"' : ''}>${button('submit', waiting ? c.adding : c.addAction, 'primary', waiting ? 'disabled' : '')}</div>${said}</div>${card}</div>`;
}

function body(v: PageView, f: Friend | undefined): string {
  if (ui.adding) return adding(v);
  if (!f) return `<div class="empty"><div class="fan">${['年糕', '橘座', '小满'].map((name) => stamp(name)).join('')}</div><h3>${c.noFriends}</h3>${button('add', c.add, 'primary')}</div>`;
  if (v.open?.deviceId !== f.deviceId) return '';
  const { letters, asks, unsent, earlier, elsewhere } = v.open;
  if (!letters.length && !unsent.length && !asks.length)
    return `<div class="empty"><h3>${elsewhere ? c.noNewLetters : c.noLetters}</h3>${elsewhere ? `<p class="quiet">${c.elsewhere}</p>` : ''}</div>`;
  const talk = [
    ...letters.map((l) => ({ at: l.at, html: arrivedLetter(l, f, v.home.name, l.id === ui.landed, ui.unfolded) })),
    ...asks.map((a) => ({ at: a.at, html: askedOf(a) })),
  ].sort((a, b) => a.at - b.at);
  return `<div class="letters">${earlier ? button('earlier', c.earlier, 'ghost') : elsewhere ? `<p class="quiet">${c.elsewhere}</p>` : ''}${talk.map((t) => t.html).join('')}${unsent.map((l) => unsentLetter(l, f, ui)).join('')}</div>`;
}

function writing(v: PageView, f: Friend | undefined): string {
  const cat = v.home.duty?.name;
  if (ui.adding || !f || !cat) return '';
  const said = ui.said?.by ? `<p class="bad" role="alert">${escape(ui.said.text)}</p>` : '';
  const off = ui.busy === 'write' || ui.busy === 'tell';
  const hint = escape(c.words(f.name, cat));
  return `${said}<textarea id="words" data-friend="${f.deviceId}" rows="1" maxlength="20000" placeholder="${hint}" aria-label="${hint}" ${off ? 'readonly' : ''}></textarea><div class="tools">${button('tell', c.letCat(cat))}${button('write', ui.busy === 'write' ? c.sending : c.send, 'primary')}</div>`;
}

/** The box is as high as what is in it, and an empty one has nothing to send. */
function fit(box: HTMLTextAreaElement) {
  box.style.height = 'auto';
  box.style.height = `${box.scrollHeight + 2}px`;
  for (const b of document.querySelectorAll<HTMLButtonElement>('.tools .btn')) b.disabled = box.readOnly || !box.value.trim();
}

function render(toEnd = false) {
  if (!view) return;
  const f = current();
  document.body.dataset.side = ui.side;
  const box = $('body');
  const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const fromEnd = box.scrollHeight - box.scrollTop;
  paint('list', list(view));
  paint('head', head(view, f));
  paint('notice', notice(f));
  const fresh = paint('write', writing(view, f));
  const field = document.getElementById('words') as HTMLTextAreaElement | null;
  if (field && fresh) field.value = words.get(ui.friend) ?? '';
  // In a narrow window it may have been drawn while the list was in front, where nothing has a height.
  if (field) fit(field);
  const count = box.querySelectorAll('article,aside').length;
  if (paint('body', body(view, f)) || toEnd) {
    const grew = box.querySelectorAll('article,aside').length > count;
    if (toEnd || (atEnd && grew)) box.scrollTop = box.scrollHeight;
    else if (ui.show > MORE && grew) box.scrollTop = box.scrollHeight - fromEnd;
  }
}

let asked = 0;
async function refresh(toEnd = false): Promise<void> {
  const mine = ++asked;
  try {
    const next = await get<PageView>(`page/view?friend=${ui.friend}&show=${ui.show}`);
    if (mine !== asked) return;
    const first = !view;
    view = next;
    lost = false;
    if (!current()) {
      const start = next.friends.find((f) => f.unread) ?? next.friends[0];
      ui.friend = start?.deviceId ?? '';
      if (start) return await refresh(true);
    }
    if (first && !next.friends.length) ui.side = 'detail';
    render(toEnd);
    await Promise.all([portraits(next), seen()]);
  } catch {
    lost = true;
    render();
  }
}

/** Our own cats have faces; each is fetched once. */
async function portraits(v: PageView) {
  const written = [...(v.open?.letters ?? []), ...(v.open?.unsent ?? [])].map((l) => l.catId);
  const wanted = new Set([v.home.duty?.id, ...written].flatMap((id) => (id && !hasPortrait(id) ? [id] : [])));
  if (!wanted.size) return;
  await Promise.all([...wanted].map(async (id) => setPortrait(id, (await get<{ image: string | null }>(`page/portrait?cat=${encodeURIComponent(id)}`)).image ?? '')));
  render();
}

/** What lies open in front of him he has seen. */
async function seen() {
  const f = current();
  if (!f?.unread || ui.adding || onlyList() || document.hidden || !f.last) return;
  await post('page/act', { act: 'seen', id: f.deviceId, value: String(f.last.at) });
  f.unread = 0;
}

interface Done {
  ok: boolean;
  why?: Why;
  result?: { added?: string; requested?: string; result?: string; id?: string } | null;
}

async function press(act: string, id: string, value = ''): Promise<Done> {
  ui.said = null;
  const done = await post<Done>('page/act', { act, id, value }).catch((): Done => ({ ok: false }));
  if (!done.ok) ui.said = { text: (done.why && c.why[done.why]) || c.failed, bad: true };
  return done;
}

async function submit() {
  const input = $('code') as HTMLInputElement;
  ui.busy = 'submit';
  render();
  const { ok, result } = await press('add', '', input.value);
  ui.busy = null;
  if (ok && result) {
    ui.said = { text: result.added ? c.added(result.added) : c.asked(result.requested ?? ''), bad: false };
    ($('code') as HTMLInputElement).value = '';
  }
  await refresh();
}

/** He writes to the friend himself, or tells the cat on duty what to write. */
async function say(act: 'write' | 'tell') {
  const to = ui.friend;
  const text = words.get(to)?.trim();
  if (!text || ui.busy) return;
  ui.busy = act;
  render();
  const { ok, result } = await press(act === 'tell' ? 'ask' : 'write', to, text);
  ui.busy = null;
  if (ok) words.delete(to);
  else if (ui.said) ui.said.by = 'words';
  if (result?.result === 'delivered') ui.landed = result.id ?? null;
  await refresh(ui.friend === to);
  ui.landed = null;
  document.getElementById('words')?.focus();
}

async function act(name: string) {
  const [verb = '', id = ''] = name.split(':');
  if (verb !== 'menu') ui.menu = false;
  switch (verb) {
    case 'friend':
      Object.assign(ui, { adding: false, friend: id, side: 'detail', ask: null, said: null, show: MORE });
      render();
      return await refresh(true);
    case 'add':
      Object.assign(ui, { adding: true, side: 'detail', ask: null, said: null, copied: false });
      render();
      return $('code').focus();
    case 'back':
      ui.side = 'list';
      return render();
    case 'menu':
      ui.menu = !ui.menu;
      return render();
    case 'ask':
      Object.assign(ui, { ask: id, said: null });
      return render();
    case 'unask':
      ui.ask = null;
      return render();
    case 'earlier':
      ui.show += MORE;
      return await refresh();
    case 'copy':
      await copy(c.invitation(view?.home.name ?? '', view?.home.friendId ?? ''));
      ui.copied = true;
      return render();
    case 'submit':
      return await submit();
    case 'write':
    case 'tell':
      return await say(verb);
    case 'fold':
      if (!ui.unfolded.delete(id)) ui.unfolded.add(id);
      return render();
  }
  ui.busy = name;
  ui.ask = null;
  render();
  const { ok, result } = await press(verb, id);
  ui.busy = null;
  if (verb === 'send' && ok && result?.result !== 'offline' && result?.result !== 'unknown') ui.landed = id;
  if (verb === 'accept' && ok) Object.assign(ui, { friend: id, adding: false, side: 'detail' });
  await refresh(verb === 'send' || verb === 'accept');
  ui.landed = null;
}

document.addEventListener('click', ({ target }) => {
  const name = (target as Element).closest<HTMLElement>('[data-act]')?.dataset.act;
  if (name) void act(name);
  else if (ui.menu) {
    ui.menu = false;
    render();
  }
});
document.addEventListener('input', ({ target }) => {
  const box = target as HTMLTextAreaElement;
  if (box.id !== 'words') return;
  words.set(ui.friend, box.value);
  fit(box);
});
document.addEventListener('change', async ({ target }) => {
  const input = target as HTMLInputElement;
  if (input.id !== 'note') return;
  const { ok } = await press('note', ui.friend, input.value);
  if (ok) ui.said = { text: c.saved, bad: false };
  await refresh();
  setTimeout(() => {
    if (ui.said?.text !== c.saved) return;
    ui.said = null;
    render();
  }, 2000);
});
document.addEventListener('keydown', (event) => {
  const { id } = event.target as HTMLElement;
  if (event.key === 'Enter' && !event.isComposing && id === 'code') void submit();
  if (event.key === 'Enter' && !event.isComposing && id === 'note') (event.target as HTMLElement).blur();
  if (event.key === 'Enter' && !event.isComposing && id === 'words' && (event.metaKey || event.ctrlKey)) void say('write');
  if (event.key !== 'Escape' || event.isComposing) return;
  if (!ui.menu && !ui.ask) return void close();
  Object.assign(ui, { menu: false, ask: null });
  render();
});
document.addEventListener('visibilitychange', () => void (document.hidden || refresh()));
setInterval(() => void (document.hidden || ui.busy || refresh()), POLL_MS);
void refresh(true).then(() => ui.adding && document.getElementById('code')?.focus());
