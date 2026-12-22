import { CatFriends } from './friends.ts';
import type { Caller, CatFriendsHost } from './host.ts';
import { told } from './refusal.ts';
import { friendRows, letterRows } from './settings-rows.ts';

function requireCaller(caller: Caller | undefined): Caller {
  if (!caller?.userId || typeof caller.assertCurrent !== 'function') throw new Error('要由猫在对话里调用');
  return caller;
}

export function createCatFriendsPlugin() {
  return {
    create() {
      let running: CatFriends | null = null;
      return {
        settings(host: CatFriendsHost) {
          const friends = () => running ?? new CatFriends(host);
          return {
            actions: {
              'catFriends.settings.list': () => friendRows(friends()),
              'catFriends.settings.letters': () => letterRows(friends()),
              'catFriends.settings.remove': async (params: { input?: { deviceId?: unknown } } | null) => {
                const deviceId = params?.input?.deviceId;
                if (typeof deviceId !== 'string') throw new Error('缺少好友');
                await friends().remove(deviceId);
                return friendRows(friends());
              },
              'catFriends.settings.discard': async (params: { input?: { draftId?: unknown } } | null) => {
                const draftId = params?.input?.draftId;
                if (typeof draftId !== 'string') throw new Error('缺少要删的信');
                await friends().discard(draftId);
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
              friends.problem = error.message;
              host.log('error', 'cat friends: start failed', { error: String(error) });
            });
          await begin();
          return {
            actions: {
              'catFriends.list': (input: { draftId?: string } | null) => friends.list(input?.draftId),
              'catFriends.add': (input: { invite: string }, caller?: Caller) => told(friends.add(input.invite, requireCaller(caller))),
              'catFriends.invite': (_input: unknown, caller?: Caller) => told(friends.invite(requireCaller(caller))),
              'catFriends.draft': (input: { friend: string; toCat?: string; text: string; replyTo?: string }, caller?: Caller) =>
                told(friends.draft(input, requireCaller(caller))),
              'catFriends.send': (input: { draftId: string }, caller?: Caller) => told(friends.send(input.draftId, requireCaller(caller))),
            },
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
