import { readFile } from 'node:fs/promises';
import type { CatFriends } from './friends.ts';
import type { Home } from './home.ts';
import type { PageRequest } from './host.ts';
import { shorten, statusOf } from './letters.ts';
import type { Mail, Mailbox } from './mail.ts';
import { cut } from './names.ts';
import { Refusal } from './refusal.ts';
import type { Friend, Letter } from './state.ts';

const PREVIEW = 60;
const LETTERS_AT_A_TIME = 40;
const MAX_NOTE = 200;

const answer = (contentType: string, body: unknown) => ({ status: 200, headers: { 'content-type': contentType }, body });
const json = (body: unknown) => answer('application/json; charset=utf-8', body);
const text = (value: unknown) => (typeof value === 'string' ? value : '');

export type PageView = Awaited<ReturnType<Page['read']>>;

/** What the owner sees and does himself. No cat is involved, and nothing here asks for his word: he is the one pressing. */
export class Page {
  readonly #friends: CatFriends;
  readonly #home: Home;
  readonly #mail: Mailbox;

  constructor(friends: CatFriends, home: Home, mail: Mailbox) {
    this.#friends = friends;
    this.#home = home;
    this.#mail = mail;
  }

  /** `start` is where the page begins: at the letters, or at adding a friend. */
  async html({ headers }: PageRequest, start: 'letters' | 'add') {
    const page = await readFile(new URL('../dist/page.html', import.meta.url), 'utf8');
    const lang = text(headers?.['accept-language']).toLowerCase().startsWith('en') ? 'en' : 'zh';
    return answer('text/html; charset=utf-8', page.replace('<html lang="zh">', `<html lang="${lang}" data-start="${start}">`));
  }

  async view({ query }: PageRequest) {
    return json(await this.read(text(query?.friend), Number(query?.show) || LETTERS_AT_A_TIME));
  }

  /** Friends with something new, and people waiting for an answer. */
  async badge() {
    const { friends, requests } = await this.read();
    return json({ count: friends.filter((f) => f.unread).length + requests.filter((r) => r.from === 'them').length });
  }

  async portrait({ query }: PageRequest) {
    const cat = text(query?.cat);
    const member = cat ? await this.#home.host.members?.get(cat) : null;
    return json({ image: member?.avatar?.startsWith('data:image/') ? member.avatar : null });
  }

  async read(open = '', show = LETTERS_AT_A_TIME) {
    const { problem, ourFriendId, friends: listed, requests } = await this.#friends.list();
    const { friends } = await this.#home.state.read();
    const { settings } = this.#home;
    const unsent = await this.#home.state.letters();
    const rows = await Promise.all(
      listed.map(async ({ deviceId, name, friendId, online, cats }) => {
        const friend = friends.find((f) => f.deviceId === deviceId);
        const mail = await this.#mail.read(deviceId);
        const last = mail.at(-1);
        return {
          deviceId,
          name,
          friendId,
          online,
          cats,
          note: friend?.note ?? '',
          unread: mail.filter((m) => !m.mine && m.at > (friend?.seenAt ?? 0)).length,
          /** Letters our cats wrote that wait for the owner. */
          drafts: unsent.filter((l) => l.deviceId === deviceId && statusOf(l, friends) === 'draft').length,
          last: last ? { from: last.from, mine: last.mine, at: last.at, text: shorten(last.text.split('\n', 1)[0] ?? '', PREVIEW) } : null,
        };
      }),
    );
    return {
      problem,
      home: { name: settings?.homeName ?? '', friendId: ourFriendId, duty: settings?.receptionCat ? { id: settings.receptionCat, name: await this.#home.catName(settings.receptionCat) } : null },
      friends: rows.sort((a, b) => (b.last?.at ?? 0) - (a.last?.at ?? 0)),
      requests,
      open: rows.some((r) => r.deviceId === open) ? await this.#letters(open, show, unsent) : null,
    };
  }

  async #letters(deviceId: string, show: number, unsent: Letter[]) {
    const { friends, received, exchanges, asks } = await this.#home.state.read();
    const mail = await this.#mail.read(deviceId);
    const shown = mail.slice(-show);
    const earlier = mail.length > show;
    const kept = new Set(mail.filter((m) => !m.mine).map((m) => `${deviceId}:${m.id}`));
    return {
      deviceId,
      earlier,
      /** Some letters lie only in their conversations: until 0.1.0-alpha.4 none were kept for this page. */
      elsewhere:
        received.some((r) => r.deviceId === deviceId && !kept.has(r.receipt)) ||
        (!mail.length && exchanges.some((e) => e.deviceId === deviceId)),
      letters: shown satisfies Mail[],
      /** What he told our cats to write, next to what came of it. */
      asks: await Promise.all(
        asks
          .filter((a) => a.deviceId === deviceId && (!earlier || a.at > (shown[0]?.at ?? 0)))
          .map(async ({ id, catId, text, at }) => ({ id, to: await this.#home.catName(catId), text, at })),
      ),
      unsent: await Promise.all(
        unsent.filter((l) => l.deviceId === deviceId).map(async (l) => ({
          id: l.id,
          state: statusOf(l, friends),
          from: l.catId ? await this.#home.catName(l.catId) : '',
          to: l.toCat,
          catId: l.catId,
          text: l.text,
          at: l.at,
          room: l.exchange?.room === true,
        })),
      ),
    };
  }

  async act({ body }: PageRequest) {
    const { act, id = '', value = '' } = (body ?? {}) as Record<string, string | undefined>;
    const { befriend, post, rounds } = this.#friends;
    const free = async () => {};
    const does: Record<string, () => Promise<unknown>> = {
      add: () => befriend.add(value, undefined),
      accept: () => befriend.settle(id, true, free),
      reject: () => befriend.settle(id, false, free),
      withdraw: () => befriend.withdraw(id),
      remove: () => this.#friends.remove(id),
      write: () => post.write(id, value),
      ask: () => rounds.ask(id, value),
      send: () => post.sendFromPage(id),
      discard: () => this.#friends.discard(id),
      note: () => this.#edit(id, (f) => void (f.note = cut(value.replace(/\s+/g, ' ').trim(), MAX_NOTE))),
      // Two windows may be open, and the one that is behind takes nothing back.
      seen: () => this.#edit(id, (f) => void (f.seenAt = Math.max(f.seenAt ?? 0, Number(value) || 0))),
    };
    const work = act && Object.hasOwn(does, act) ? does[act] : undefined;
    if (!work) return { ...json({ ok: false, reason: 'unknown act' }), status: 400 };
    try {
      return json({ ok: true, result: (await work()) ?? null });
    } catch (error) {
      if (error instanceof Refusal) return json({ ok: false, reason: error.message, why: error.why });
      this.#home.host.log('error', 'cat friends: the page could not do something', { act, error: String(error) });
      return json({ ok: false, reason: '' });
    }
  }

  #edit(deviceId: string, edit: (friend: Friend) => void): Promise<void> {
    return this.#home.state.change((s) => {
      for (const f of s.friends) if (f.deviceId === deviceId) edit(f);
    });
  }
}
