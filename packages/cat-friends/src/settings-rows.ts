import type { CatFriends } from './friends.ts';
import type { LetterStatus } from './letters.ts';
import { cut } from './names.ts';

const LIST_POLL_MS = 5 * 60_000;
const STATUS: Record<LetterStatus, string> = { draft: '草稿，等主人说发', unknown: '待核实，可能已经送到', archived: '好友删除过，只能看' };

interface Row {
  key: string;
  label: string;
  detail: string;
  actions?: { action: string; input: Record<string, string>; confirm: string }[];
}

/** The Host drops the whole list if one cell is too long, and names and errors here come from other homes. */
function page(rows: Row[], empty: string) {
  const fitted = rows.map((row) => ({ ...row, label: cut(row.label, 200), detail: cut(row.detail, 500) }));
  return { render: 'rows', data: { rows: fitted, empty, pollUntil: Date.now() + LIST_POLL_MS } };
}

export async function friendRows(friends: CatFriends) {
  const { problem, friends: list, fingerprint, drafts } = await friends.list();
  const unsent = (deviceId: string) => drafts.filter((d) => d.deviceId === deviceId && d.state === 'draft').length;
  const rows = list.map((f) => ({
    key: f.deviceId,
    label: f.name,
    detail: `${f.online ? '在线' : '不在线'} · 指纹 ${f.fingerprint} · ${f.cats.join('、') || '没有公开的猫'}`,
    actions: [
      {
        action: 'remove',
        input: { deviceId: f.deviceId },
        confirm: `删除好友「${f.name}」？对方的信会被拒收，要重新交换邀请码才能加回来。${unsent(f.deviceId)} 封没发出的信会留着，但只能看，不能再发。`,
      },
    ],
  }));
  const home = { key: 'home', label: problem ? '没连上' : '已就绪', detail: problem ?? `我家的指纹 ${fingerprint}` };
  return page([home, ...rows], '还没有好友');
}

/** Apart from the friends: a full letter box fills a whole list by itself. */
export async function letterRows(friends: CatFriends) {
  const { drafts } = await friends.list();
  const rows = drafts.map((d) => ({
    key: d.draftId,
    label: `给${d.to}的信`,
    detail: `${STATUS[d.state]} · ${d.text}`,
    actions: [{ action: 'discard', input: { draftId: d.draftId }, confirm: '删掉这封信？删了就找不回来了。' }],
  }));
  return page(rows, '没有留着的信');
}
