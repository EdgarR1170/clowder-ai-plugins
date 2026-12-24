import { CatFriends } from './friends.ts';
import type { Caller, CatFriendsHost, PageCall } from './host.ts';
import { requireOwnerMessage } from './owner.ts';
import { told } from './refusal.ts';
import { friendRows, letterRows } from './settings-rows.ts';

function requireCaller(caller: Caller | undefined): Caller {
  if (!caller?.userId || typeof caller.assertCurrent !== 'function') throw new Error('要由猫在对话里调用');
  return caller;
}

type RowInput = { input?: Record<string, unknown> } | null;

function field(params: RowInput, name: string): string {
  const value = params?.input?.[name];
  if (typeof value !== 'string') throw new Error(`缺少 ${name}`);
  return value;
}

export function createCatFriendsPlugin() {
  return {
    create() {
      let running: CatFriends | null = null;
      return {
        settings(host: CatFriendsHost) {
          const friends = () => running ?? new CatFriends(host);
          /** The Host only runs these for the owner, from the settings page. */
          const settle = async (params: RowInput, accept: boolean) => {
            await friends().befriend.settle(field(params, 'deviceId'), accept, async () => {});
            return friendRows(friends());
          };
          return {
            actions: {
              'catFriends.settings.list': () => friendRows(friends()),
              'catFriends.settings.letters': () => letterRows(friends()),
              'catFriends.settings.accept': (params: RowInput) => settle(params, true),
              'catFriends.settings.reject': (params: RowInput) => settle(params, false),
              'catFriends.settings.withdraw': async (params: RowInput) => {
                await friends().befriend.withdraw(field(params, 'deviceId'));
                return friendRows(friends());
              },
              'catFriends.settings.remove': async (params: RowInput) => {
                await friends().remove(field(params, 'deviceId'));
                return friendRows(friends());
              },
              'catFriends.settings.discard': async (params: RowInput) => {
                await friends().discard(field(params, 'draftId'));
                return letterRows(friends());
              },
            },
          };
        },
        async start(host: CatFriendsHost) {
          const friends = new CatFriends(host);
          running = friends;
          const begin = () =>
            friends.start().catch((error: Error) => {
              friends.failed(error.message);
              host.log('error', 'cat friends: start failed', { error: String(error) });
            });
          await begin();
          return {
            actions: {
              'catFriends.list': (input: { draftId?: string } | null) => friends.list(input?.draftId),
              'catFriends.add': (input: { code: string; note?: string }, caller?: Caller) =>
                told(friends.befriend.add(input.code, input.note, requireCaller(caller))),
              'catFriends.invite': (_input: unknown, caller?: Caller) => told(friends.befriend.invite(requireCaller(caller))),
              'catFriends.answerRequest': (input: { from: string; accept: boolean }, caller?: Caller) => {
                const by = requireCaller(caller);
                return told(friends.befriend.settle(input.from, input.accept, () => requireOwnerMessage(host, by)));
              },
              'catFriends.draft': (input: { friend: string; toCat?: string; text: string; replyTo?: string }, caller?: Caller) =>
                told(friends.post.draft(input, requireCaller(caller))),
              'catFriends.send': (input: { draftId: string }, caller?: Caller) => told(friends.post.send(input.draftId, requireCaller(caller))),
              'catFriends.reply': (input: { replyTo: string; text: string }, caller?: Caller) => told(friends.post.reply(input, requireCaller(caller))),
              'catFriends.tick': () => friends.tick(),
              'catFriends.page.open': ({ request }: PageCall) => friends.page.html(request, 'letters'),
              'catFriends.page.add': ({ request }: PageCall) => friends.page.html(request, 'add'),
              'catFriends.page.badge': () => friends.page.badge(),
              'catFriends.page.view': ({ request }: PageCall) => friends.page.view(request),
              'catFriends.page.portrait': ({ request }: PageCall) => friends.page.portrait(request),
              'catFriends.page.act': ({ request }: PageCall) => friends.page.act(request),
            },
            tick: (now: number) => friends.tick(now),
            configRefresh: begin,
            async stop() {
              friends.stop();
              if (running === friends) running = null;
            },
          };
        },
      };
    },
  };
}

export default createCatFriendsPlugin();
