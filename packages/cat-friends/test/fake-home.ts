import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Caller, CatFriendsHost, PageRequest } from '../src/host.ts';
import { createCatFriendsPlugin } from '../src/index.ts';
import type { PageView } from '../src/page.ts';

type Letter = Parameters<CatFriendsHost['messaging']['send']>[0] & { messageId: string };
type Message = NonNullable<Awaited<ReturnType<CatFriendsHost['messaging']['get']>>>;
const OWNER = 'owner';
const MAX_VALUE_BYTES = 1024 * 1024;
const MAX_ELEMENT_BYTES = 64 * 1024;

type Refused = { result: 'refused'; reason: string };
type Told<A> = { [K in keyof A]: A[K] extends (...args: infer P) => Promise<infer R> ? (...args: P) => Promise<Exclude<R, Refused>> : never };

/** Like the Host, hides the message of anything a tool throws: a cat only learns what the tool returns. */
function asSeenByACat<A extends object>(actions: A): Told<A> {
  const wrap = (action: (...args: unknown[]) => Promise<unknown>) => async (...args: unknown[]) => {
    const answer = await action(...args).catch(() => {
      throw new Error('500 CONTRIBUTION_FAILED');
    });
    if ((answer as Partial<Refused>).result === 'refused') throw new Error((answer as Refused).reason);
    return answer;
  };
  return Object.fromEntries(Object.entries(actions).map(([name, action]) => [name, wrap(action)])) as Told<A>;
}

/** How the Host hands a webhook's request to the action that the manifest names for it. */
const asWebhook = (request: Partial<PageRequest>) => ({ request: { query: {}, headers: {}, ...request } });

/** One home: a Host with conversations and an owner who can speak in them. */
export async function openHome(homeName: string, receptionCat: string, relayUrl: string, options: Record<string, string> = {}) {
  const dataPath = await mkdtemp(join(tmpdir(), 'cat-friends-'));
  const stored = new Map<string, unknown>();
  /** Cats the Host cannot reach right now. */
  const away = new Set<string>();
  const threads = new Map<string, { title: string; createdBy: string }>(
    ['work', 'second'].map((id) => [id, { title: '干活的对话', createdBy: OWNER }]),
  );
  const messages = new Map<string, Message>();
  /** Letters from friends, as they lie in the conversations. */
  const letters: Letter[] = [];
  /** What the plugin itself lays in a conversation for the owner to read. */
  const shown: Letter[] = [];
  /** Everything that started a cat's turn. */
  const rounds: (Letter & { wake: { catId: string; exact: true } })[] = [];
  const config: Record<string, string> = { homeName, receptionCat, relayUrl, ...options };
  /** Things that go wrong in a real Host at the worst moment. */
  const faults: { afterPlacing?: () => Promise<void>; beforeStoring?: (value: unknown) => void; afterOpening?: () => void } = {};
  let count = 0;
  /** Once a send went through, the Host answers a repeat with the same message, and wakes nobody. After a failure it goes on where it was. */
  const placed = new Map<string, { messageId: string; settled: boolean }>();
  const entry = (key: string) => (stored.has(key) ? { revision: 1, value: structuredClone(stored.get(key)) } : undefined);
  const host: CatFriendsHost = {
    dataPath,
    config: { get: async (key) => config[key] },
    storage: {
      get: async (key) => entry(key),
      list: async () => Object.fromEntries([...stored.keys()].map((key) => [key, entry(key) ?? { revision: 1, value: null }])),
      set: async (key, value) => {
        faults.beforeStoring?.(value);
        if (Buffer.byteLength(JSON.stringify(value)) > MAX_VALUE_BYTES) throw new TypeError('plugin storage value exceeds 1048576 bytes');
        stored.set(key, structuredClone(value));
      },
      delete: async (key) => {
        faults.beforeStoring?.(undefined);
        return { deleted: stored.delete(key) };
      },
    },
    members: { get: async (id) => ({ displayName: '布偶猫', nickname: `${id}大名` }) },
    threads: {
      get: async (id) => {
        const thread = threads.get(id);
        return thread ? { id, createdBy: thread.createdBy } : null;
      },
      create: async ({ title, participants }) => {
        if (participants?.some((id) => away.has(id))) throw new TypeError('preferredCats contains an unknown or unavailable cat');
        const id = `thread-${threads.size}`;
        threads.set(id, { title, createdBy: OWNER });
        faults.afterOpening?.();
        return { id };
      },
    },
    messaging: {
      get: async (id) => messages.get(id) ?? null,
      send: async (input) => {
        if (input.wake && away.has(input.wake.catId)) throw new Error('explicit plugin recipient is unavailable');
        if (input.payload.elements.some((e) => Buffer.byteLength(JSON.stringify(e.payload)) > MAX_ELEMENT_BYTES)) throw new Error('element payload exceeds 65536 bytes');
        const before = placed.get(input.idempotencyKey);
        if (before?.settled) return { messageId: before.messageId };
        const messageId = before?.messageId ?? `m${++count}`;
        placed.set(input.idempotencyKey, { messageId, settled: false });
        messages.set(messageId, { threadId: input.threadId, userId: OWNER, timestamp: Date.now(), from: { kind: 'plugin' } });
        if (input.wake) rounds.push({ ...input, wake: input.wake, messageId });
        else if (!before) (input.sender.id === 'cat-friends' ? shown : letters).push({ ...input, messageId });
        await faults.afterPlacing?.();
        placed.set(input.idempotencyKey, { messageId, settled: true });
        return { messageId };
      },
    },
    log: () => {},
  };
  const definition = createCatFriendsPlugin().create();
  const running = await definition.start(host);
  let clock = 0;
  const turn = (threadId: string, originTriggerMessageId: string, catId = receptionCat): Caller => ({
    userId: OWNER,
    threadId,
    catId,
    originTriggerMessageId,
    ownerAuthProvenance: 'strict',
    assertCurrent: async () => {},
  });
  return {
    host,
    letters,
    shown,
    rounds,
    config,
    threads,
    messages,
    faults,
    away,
    actions: asSeenByACat(running.actions),
    settings: definition.settings(host).actions,
    /** What the page shows, and what the owner presses on it. */
    page: {
      html: async (start: 'open' | 'add', language: string) =>
        (await running.actions[`catFriends.page.${start}`](asWebhook({ headers: { 'accept-language': language } }))).body as string,
      view: async (query: { friend?: string; show?: string } = {}) => (await running.actions['catFriends.page.view'](asWebhook({ query }))).body as PageView,
      badge: async () => ((await running.actions['catFriends.page.badge']()).body as { count: number }).count,
      press: async (act: string, id = '', value = '') =>
        (await running.actions['catFriends.page.act'](asWebhook({ body: { act, id, value } }))).body as { ok: boolean; result?: { result?: string }; reason?: string; why?: string },
    },
    stop: () => running.stop(),
    refresh: () => running.configRefresh(),
    /** The owner types something; the cat's turn starts from it. */
    says(threadId: string, later = 5, extra: Partial<Message> = {}) {
      const id = `m${++count}`;
      messages.set(id, { threadId, userId: OWNER, timestamp: Date.now() + later, from: { kind: 'user', userId: OWNER }, ...extra });
      return turn(threadId, id);
    },
    /** A turn started by a message from the plugin. */
    wokenBy: (letter: Letter) => turn(letter.threadId, letter.messageId, letter.wake?.catId),
    tick: (now: number) => running.tick(now),
    /** An hour passes, and the Host's timer runs. */
    async hourPasses() {
      const before = rounds.length;
      clock += 60 * 60_000;
      await running.tick(Date.now() + clock);
      return rounds.slice(before);
    },
  };
}
export type Home = Awaited<ReturnType<typeof openHome>>;

/** As the Host shows it: one element under the other. */
export const textOf = (letter: Letter | undefined) => letter?.payload.elements.map((e) => e.payload.text).join('\n') ?? '';
