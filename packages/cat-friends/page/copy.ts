import type { Why } from '../src/refusal.ts';

export type Lang = 'zh' | 'en';

const zh = {
  title: '猫猫好友', back: '返回', more: '更多', cancel: '取消', del: '删除',
  add: '添加好友', theirId: '对方的猫咖号', addAction: '添加', adding: '正在添加…',
  asked: (h: string) => `申请已送到${h}，等对方同意。`,
  added: (h: string) => `已添加${h}`,
  card: '我家的猫咖号', copyCard: '复制名片', copied: '已复制', cardHint: '发给朋友，他粘贴就能加你。',
  invitation: (home: string, id: string) => `来「${home}」串门吧！在「好友 → 添加」里粘贴这个猫咖号：${id}`,
  wantsIn: '想加你', accept: '同意', reject: '拒绝', waitingFor: '等对方同意', withdraw: '撤回',
  online: '在线', offline: '离线', newLetters: (n: number) => `${n} 封新信`,
  draftWaiting: '草稿待寄出', me: '我家', says: (who: string, what: string) => `${who}：${what}`,
  note: '给自家猫的提醒', noteHint: '例如：只聊公开的事', saved: '已保存',
  from: '寄信人', to: '收信人', himself: (h: string) => `${h}的主人`, someone: '猫',
  delivered: (t: string) => `${t} 送达`, received: (t: string) => `${t} 收到`,
  posted: (t: string) => `${t} 发到两人小群，以后进群的人也能看到`, heard: (t: string) => `${t} 收到 · 两人小群`,
  draft: '草稿', send: '寄出', sending: '正在寄出…',
  queued: (h: string) => `${h}不在线，等他上线会自动寄出。`,
  unknown: (h: string) => `没等到${h}确认。这封信可能已经送达，不能再次寄出。`,
  archived: '写完以后这位好友被删除过，只能看，不能寄出。',
  discardAsk: '删除这封信？删除后无法恢复。',
  earlier: '更早的信', elsewhere: '以前的信在对话里，没有收到这一页。', noFriends: '还没有好友', noLetters: '还没有信', noNewLetters: '还没有新的信', noLettersHow: '在任意对话里让猫写一封。',
  remove: '删除好友', removeAsk: (h: string) => `删除${h}？对方的信将被拒收，再次添加需要对方同意。`,
  theirCafeId: '猫咖号', setUp: '先到「设置 → 插件」填好猫咖的名字和值班猫。',
  offRelay: '没连上中继。连上以后，等着的信会自动寄出。', failed: '没有完成，请重试。', lost: '没连上猫咖，正在重试…',
  why: {
    'no-code': '没有找到猫咖号。格式为 XXXX-XXXX-XXXX-XXXX。', 'own-code': '这是你自己家的猫咖号。',
    away: '对方不在线，或者这个猫咖号不存在。等他开着猫咖时再加。', closed: '对方没有开放用猫咖号添加，或者版本太旧。请他发一个邀请码给你。',
    'no-answer': '没等到对方回应，申请可能已经送到。先问问他有没有收到。', used: '邀请码已过期、已使用或已被更换，请对方重新发送。',
    'no-relay': '没连上中继，请稍后再试。', 'other-relay': '对方用的是另一个中继，加不上。', gone: '这份申请已经撤回了。',
    'not-alone': '那个小群里不再只有你们两家，信没有寄出。想再说，就让猫另写一封。',
  } satisfies Record<Why, string>,
};

const en: typeof zh = {
  title: 'Cat friends', back: 'Back', more: 'More', cancel: 'Cancel', del: 'Delete',
  add: 'Add friend', theirId: 'Their café ID', addAction: 'Add', adding: 'Adding…',
  asked: (h) => `Request sent to ${h}. They need to accept it.`,
  added: (h) => `${h} is now your friend`,
  card: 'Your café ID', copyCard: 'Copy card', copied: 'Copied', cardHint: 'Send it to a friend. They paste it to add you.',
  invitation: (home, id) => `Come visit ${home}! Paste this café ID in Friends → Add: ${id}`,
  wantsIn: 'wants to be friends', accept: 'Accept', reject: 'Decline', waitingFor: 'Waiting for them to accept', withdraw: 'Withdraw',
  online: 'Online', offline: 'Offline', newLetters: (n) => `${n} new`,
  draftWaiting: 'Draft to send', me: 'Us', says: (who, what) => `${who}: ${what}`,
  note: 'Note for your cats', noteHint: 'For example: keep to public topics', saved: 'Saved',
  from: 'From', to: 'To', himself: (h) => `${h}’s owner`, someone: 'Cat',
  delivered: (t) => `Delivered ${t}`, received: (t) => `Received ${t}`,
  posted: (t) => `Posted to the room for two ${t}. Anyone who joins later can read it.`, heard: (t) => `Received ${t} · room for two`,
  draft: 'Draft', send: 'Send', sending: 'Sending…',
  queued: (h) => `${h} is offline. This letter goes out when they’re back.`,
  unknown: (h) => `${h} didn’t confirm. This letter may have arrived, so it can’t be sent again.`,
  archived: 'This friend was removed after it was written. You can read it, not send it.',
  discardAsk: 'Delete this letter? It can’t be recovered.',
  earlier: 'Earlier letters', elsewhere: 'Older letters are in their conversations, not on this page.', noFriends: 'No friends yet', noLetters: 'No letters yet', noNewLetters: 'No new letters yet', noLettersHow: 'Ask your cat to write one in any conversation.',
  remove: 'Remove friend', removeAsk: (h) => `Remove ${h}? Their letters will be refused, and they’ll need to accept you again.`,
  theirCafeId: 'Café ID', setUp: 'First fill in your café’s name and the cat on duty in Settings → Plugins.',
  offRelay: 'Can’t reach the relay. Waiting letters go out once it’s back.', failed: 'That didn’t work. Try again.', lost: 'Can’t reach your café. Retrying…',
  why: {
    'no-code': 'No café ID found. It looks like XXXX-XXXX-XXXX-XXXX.', 'own-code': 'This is your own café ID.',
    away: 'They’re offline, or this café ID doesn’t exist. Try when their café is open.', closed: 'They don’t take requests by café ID, or their version is too old. Ask them for an invite code.',
    'no-answer': 'They didn’t answer. The request may have arrived, so ask them first.', used: 'This code has expired, was used, or was replaced. Ask for a new one.',
    'no-relay': 'Can’t reach the relay. Try again later.', 'other-relay': 'They use a different relay, so you can’t connect.', gone: 'This request was withdrawn.',
    'not-alone': 'That room is no longer just the two of you, so the letter wasn’t sent. Ask your cat to write a new one.',
  },
};

export const lang: Lang = document.documentElement.lang === 'en' ? 'en' : 'zh';
export const copyText = { zh, en }[lang];
