import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Caller, CatFriendsHost } from '../src/host.ts';
import { createCatFriendsPlugin } from '../src/index.ts';

type Letter = Parameters<CatFriendsHost['messaging']['send']>[0] & { messageId: string };
type Message = NonNullable<Awaited<ReturnType<CatFriendsHost['messaging']['get']>>>;
const OWNER = 'owner';
const MAX_VALUE_BYTES = 1024 * 1024;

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

/** One home: a Host with conversations and an owner who can speak in them. */
export async function openHome(homeName: string, receptionCat: string, relayUrl: string) {
  const dataPath = await mkdtemp(join(tmpdir(), 'cat-friends-'));
  const stored = new Map<string, unknown>();
  const threads = new Map<string, { title: string; createdBy: string }>(
    ['work', 'second'].map((id) => [id, { title: '干活的对话', createdBy: OWNER }]),
  );
  const messages = new Map<string, Message>();
  const letters: Letter[] = [];
  /** Things that go wrong in a real Host at the worst moment. */
  const faults: { afterPlacing?: () => Promise<void>; beforeStoring?: (value: unknown) => void } = {};
  let count = 0;
  const entry = (key: string) => (stored.has(key) ? { revision: 1, value: structuredClone(stored.get(key)) } : undefined);
  const host: CatFriendsHost = {
    dataPath,
    config: { get: async (key) => ({ homeName, receptionCat, relayUrl })[key] },
    storage: {
      get: async (key) => entry(key),
      list: async () => Object.fromEntries([...stored.keys()].map((key) => [key, entry(key) ?? { revision: 1, value: null }])),
      set: async (key, value) => {
        faults.beforeStoring?.(value);
        if (Buffer.byteLength(JSON.stringify(value)) > MAX_VALUE_BYTES) throw new TypeError('plugin storage value exceeds 1048576 bytes');
        stored.set(key, structuredClone(value));
      },
      delete: async (key) => ({ deleted: stored.delete(key) }),
    },
    members: { get: async (id) => ({ displayName: '布偶猫', nickname: `${id}大名` }) },
    threads: {
      get: async (id) => {
        const thread = threads.get(id);
        return thread ? { id, createdBy: thread.createdBy } : null;
      },
      create: async ({ title }) => {
        const id = `thread-${threads.size}`;
        threads.set(id, { title, createdBy: OWNER });
        return { id };
      },
    },
    messaging: {
      get: async (id) => messages.get(id) ?? null,
      send: async (input) => {
        const messageId = `m${++count}`;
        messages.set(messageId, { threadId: input.threadId, userId: OWNER, timestamp: Date.now(), from: { kind: 'plugin' } });
        letters.push({ ...input, messageId });
        await faults.afterPlacing?.();
        return { messageId };
      },
    },
    log: () => {},
  };
  const definition = createCatFriendsPlugin().create();
  const running = await definition.start(host);
  const turn = (threadId: string, originTriggerMessageId: string): Caller => ({
    userId: OWNER,
    threadId,
    catId: receptionCat,
    originTriggerMessageId,
    ownerAuthProvenance: 'strict',
    assertCurrent: async () => {},
  });
  return {
    host,
    letters,
    threads,
    messages,
    faults,
    actions: asSeenByACat(running.actions),
    settings: definition.settings(host).actions,
    stop: () => running.stop(),
    refresh: () => running.configRefresh(),
    /** The owner types something; the cat's turn starts from it. */
    says(threadId: string, later = 5, extra: Partial<Message> = {}) {
      const id = `m${++count}`;
      messages.set(id, { threadId, userId: OWNER, timestamp: Date.now() + later, from: { kind: 'user', userId: OWNER }, ...extra });
      return turn(threadId, id);
    },
    /** A turn started by a letter that just arrived. */
    wokenBy: (letter: Letter) => turn(letter.threadId, letter.messageId),
  };
}
export type Home = Awaited<ReturnType<typeof openHome>>;

export const textOf = (letter: Letter | undefined) => letter?.payload.elements[0]?.payload.text ?? '';
