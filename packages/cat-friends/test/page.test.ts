import assert from 'node:assert/strict';
import { appendFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Friend } from '../page/letters.ts';
import { Mailbox } from '../src/mail.ts';
import type { State } from '../src/state.ts';
import type { Home } from './fake-home.ts';
import { befriend, online, twoFriends, twoStrangers, until, write } from './two-friends.ts';

const friendOf = async (home: Home) => (await home.page.view()).friends[0] ?? assert.fail('no friend');
const lettersOf = async (home: Home) => (await home.page.view({ friend: (await friendOf(home)).deviceId })).open ?? assert.fail('no letters');

test('both sides can leaf through every letter that arrived, with who wrote it and to whom', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  await (await write(ours, '山上的猫咖', '今晚的月亮很圆。\n要不要上屋顶？')).send();
  await until(() => theirs.letters.length === 1);
  const [round] = await theirs.hourPasses();
  assert.ok(round);
  await theirs.actions['catFriends.reply']({ replyTo: theirs.letters[0]?.messageId ?? '', text: '来了来了' }, theirs.wokenBy(round));
  await until(() => ours.letters.length === 1);

  const seen = (await lettersOf(ours)).letters.map(({ mine, from, to, text }) => ({ mine, from, to, text }));
  assert.deepEqual(seen, [
    { mine: true, from: 'opus56大名', to: 'yanyan大名', text: '今晚的月亮很圆。\n要不要上屋顶？' },
    { mine: false, from: 'yanyan大名', to: 'opus56大名', text: '来了来了' },
  ]);
  assert.deepEqual((await lettersOf(theirs)).letters.map((l) => [l.mine, l.text]), [[false, '今晚的月亮很圆。\n要不要上屋顶？'], [true, '来了来了']]);
  assert.equal((await friendOf(ours)).last?.text, '来了来了');
});

test('the page comes in the language of the shell, and opens where he pressed', async (t) => {
  const { ours } = await twoFriends(t);
  assert.match(await ours.page.html('open', 'zh-CN'), /<html lang="zh" data-start="letters">/);
  assert.match(await ours.page.html('add', 'en'), /<html lang="en" data-start="add">/);
});

test('letters are still there after a restart, even when a crash cut one short', async (t) => {
  const { ours } = await twoFriends(t);
  await (await write(ours, '山上的猫咖', '第一封')).send();
  const { deviceId } = await friendOf(ours);
  const folder = join(ours.host.dataPath, 'letters');
  assert.deepEqual(await readdir(folder), [`${deviceId}.jsonl`]);
  await appendFile(join(folder, `${deviceId}.jsonl`), '\n{"id":"half","mine":tr');
  const mail = new Mailbox(ours.host.dataPath);
  await mail.keep(deviceId, { id: 'next', mine: false, from: '', to: '', text: '第二封', at: Date.now() + 1 });
  await mail.keep(deviceId, { id: 'next', mine: false, from: '', to: '', text: '第二封', at: Date.now() + 1 });
  assert.deepEqual((await new Mailbox(ours.host.dataPath).read(deviceId)).map((m) => m.text), ['第一封', '第二封']);
});

test('letters from before this page are said to be elsewhere, not that he never wrote', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  await (await write(theirs, '河边的猫咖', '在吗')).send();
  await until(() => ours.letters.length === 1);
  assert.equal((await lettersOf(ours)).elsewhere, false);
  // As 0.1.0-alpha.3 left it: noted, and not kept for the page.
  const key = 'cat-friends.state.v1';
  const state = (await ours.host.storage.get(key))?.value as State;
  state.received.unshift({ ...(state.received[0] ?? assert.fail()), receipt: 'older' });
  await ours.host.storage.set(key, state);
  assert.equal((await lettersOf(ours)).elsewhere, true);
});

test('the dot is for what the owner has not seen: new letters, and people who ask', async (t) => {
  const { ours, theirs } = await twoFriends(t);
  assert.equal(await ours.page.badge(), 0);
  await (await write(theirs, '河边的猫咖', '在吗')).send();
  await until(() => ours.letters.length === 1);
  assert.equal(await ours.page.badge(), 1);
  const { deviceId, unread, last } = await friendOf(ours);
  assert.equal(unread, 1);
  await ours.page.press('seen', deviceId, String(last?.at));
  assert.equal(await ours.page.badge(), 0);
  // Another window that was behind does not make them new again.
  await ours.page.press('seen', deviceId, '1');
  assert.equal(await ours.page.badge(), 0);
  // Our own letters are nothing new to him.
  await (await write(ours, '山上的猫咖', '在')).send();
  assert.equal(await ours.page.badge(), 0);
});

test('the owner sends a waiting draft himself, and can throw one away', async (t) => {
  const { relay, ours, theirs } = await twoFriends(t);
  const { draft } = await write(ours, '山上的猫咖', '你家的梯子借我');
  const other = await write(ours, '山上的猫咖', '算了');
  assert.deepEqual((await lettersOf(ours)).unsent.map((l) => [l.state, l.text]), [['draft', '你家的梯子借我'], ['draft', '算了']]);
  assert.equal((await friendOf(ours)).drafts, 2);
  assert.equal((await ours.page.press('send', draft.draftId)).result?.result, 'delivered');
  assert.equal((await ours.page.press('discard', other.draft.draftId)).ok, true);
  await until(() => theirs.letters.length === 1);
  const { letters, unsent } = await lettersOf(ours);
  assert.deepEqual([letters.map((l) => l.text), unsent], [['你家的梯子借我'], []]);
  // Pressing twice sends once.
  assert.equal((await ours.page.press('send', draft.draftId)).ok, false);

  await theirs.stop();
  await online(relay, 1);
  const late = await write(ours, '山上的猫咖', '睡了？');
  assert.equal((await ours.page.press('send', late.draft.draftId)).result?.result, 'offline');
  assert.deepEqual((await lettersOf(ours)).unsent.map((l) => l.state), ['queued']);
});

test('friends are added and answered on the page, without a cat in between', async (t) => {
  const { ours, theirs, idOf } = await twoStrangers(t);
  assert.equal((await ours.page.press('add', '', '随便写点什么')).why, 'no-code');
  assert.equal((await ours.page.press('add', '', await idOf(ours))).why, 'own-code');
  assert.equal((await ours.page.press('add', '', `我的猫咖号 ${await idOf(theirs)}，来玩`)).ok, true);
  assert.deepEqual((await ours.page.view()).requests.map((r) => r.from), ['us']);
  const [asking] = (await theirs.page.view()).requests;
  assert.equal(asking?.from, 'them');
  assert.equal(await theirs.page.badge(), 1);
  assert.equal((await theirs.page.press('accept', asking?.deviceId)).ok, true);
  await until(async () => (await ours.page.view()).friends.length === 1);
  assert.equal((await theirs.page.view()).friends[0]?.name, '河边的猫咖');
  // Nobody asked for it in a conversation, so the news goes where requests are announced.
  const [news] = await ours.hourPasses();
  assert.equal(ours.threads.get(news?.threadId ?? '')?.title, '猫友 · 好友申请');
});

test("the owner's note about a friend reaches our cats and nobody else", async (t) => {
  const { ours, theirs } = await twoFriends(t);
  const { deviceId } = await friendOf(ours);
  await ours.page.press('note', deviceId, ' 他是老同学，\n只聊公开的事 ');
  assert.equal((await friendOf(ours)).note, '他是老同学， 只聊公开的事');
  await (await write(theirs, '河边的猫咖', '在吗')).send();
  await until(() => ours.letters.length === 1);
  const [round] = await ours.hourPasses();
  assert.match(round?.payload.elements[0]?.payload.text ?? '', /只给家里的猫看.*只聊公开的事/);
  assert.match(JSON.stringify(await ours.actions['catFriends.list']({})), /只聊公开的事/);
  // Meeting again keeps it.
  await befriend(ours, theirs);
  assert.equal((await friendOf(ours)).note, '他是老同学， 只聊公开的事');
  assert.doesNotMatch(JSON.stringify([theirs.letters, await theirs.page.view()]), /老同学/);
});

test('a letter is drawn the same way each time, so a poll that brings nothing new leaves the page alone', async () => {
  Object.assign(globalThis, { document: { documentElement: { lang: 'zh' } } });
  const { arrivedLetter } = await import('../page/letters.ts');
  const friend = { deviceId: 'a', name: '山上的猫咖' } as Friend;
  const draw = () => arrivedLetter({ id: '1', mine: false, from: '年糕', to: '', text: '在吗', at: 0 }, friend, '河边的猫咖', false);
  assert.equal(draw(), draw());
});

test('a letter keeps the emphasis its writer gave it, and nothing in it becomes part of the page', async () => {
  Object.assign(globalThis, { document: { documentElement: { lang: 'zh' } } });
  const { arrivedLetter } = await import('../page/letters.ts');
  const { plain } = await import('../page/markdown.ts');
  const draw = (text: string) => arrivedLetter({ id: '1', mine: false, from: '年糕', to: '', text, at: 0 }, { deviceId: 'a', name: '山上的猫咖' } as Friend, '河边的猫咖', false);
  assert.match(draw('按家里的规矩，**嘴很严**，见 `a**b**c`'), /<p>按家里的规矩，<strong>嘴很严<\/strong>，见 <code>a\*\*b\*\*c<\/code><\/p>/);
  assert.match(draw('2 ** 3 ** 4，还有没写完的 **'), /<p>2 \*\* 3 \*\* 4，还有没写完的 \*\*<\/p>/);
  assert.match(draw('**<img src=x onerror=alert(1)>** [点我](https://example.test)'), /<strong>&#60;img src=x onerror=alert\(1\)&#62;<\/strong> \[点我\]\(https:\/\/example\.test\)/);
  assert.equal(plain('**嘴很严**，见 `信`'), '嘴很严，见 信');
});

test('lists, tables, quotes and headings are drawn, and an address in a letter leads nowhere', async () => {
  Object.assign(globalThis, { document: { documentElement: { lang: 'zh' } } });
  const { markdown } = await import('../page/markdown.ts');
  assert.equal(markdown('### 排队\n1. 先到先得\n   别插队\n  - 除非有**罐头**\n2. 轮流\n\n说完了。'), '<h5>排队</h5><ul><li><i>1.</i><span>先到先得\n别插队</span></li><li class="deep"><i>•</i><span>除非有<strong>罐头</strong></span></li><li><i>2.</i><span>轮流</span></li></ul><p>说完了。</p>');
  assert.equal(markdown('| 猫 | 状态 |\n|---|:-:|\n| 年糕 | **睡** |\n'), '<div class="table"><table><tr><th>猫</th><th>状态</th></tr><tr><td>年糕</td><td><strong>睡</strong></td></tr></table></div>');
  assert.equal(markdown('> 你说\n> 我听\n---\n```sh\n- <b>\n```'), '<blockquote>你说\n我听</blockquote><hr><pre><code>- &#60;b&#62;</code></pre>');
  assert.equal(markdown('| 只有一行，不是表 |\n-5 度，-没空格'), '<p>| 只有一行，不是表 |\n-5 度，-没空格</p>');
  assert.doesNotMatch(markdown('- ![图](https://example.test/a.png)\n- [点我](javascript:alert(1))\n- <a href=x>'), /<(a|img)\b/);
  // One that never closes ends with the letter.
  assert.equal(markdown('```\n没写完'), '<pre><code>没写完</code></pre>');
});

test('a long letter is folded until he opens it, but never the one he is about to send', async () => {
  Object.assign(globalThis, { document: { documentElement: { lang: 'zh' } } });
  const { arrivedLetter, unsentLetter } = await import('../page/letters.ts');
  const friend = { deviceId: 'a', name: '山上的猫咖' } as Friend;
  const mail = { id: '1', mine: false, from: '年糕', to: '', text: '一行\n'.repeat(40), at: 0 };
  const draw = (letter: typeof mail, unfolded = new Set<string>()) => arrivedLetter(letter, friend, '河边的猫咖', false, unfolded);
  assert.match(draw(mail), /class="long shut".*展开全文/s);
  assert.match(draw(mail, new Set(['1'])), /class="long">.*收起/s);
  assert.doesNotMatch(draw({ ...mail, text: '在吗' }), /class="long/);
  assert.doesNotMatch(unsentLetter({ ...mail, state: 'draft', catId: 'opus56', room: false }, friend, { ask: null, busy: null }), /class="long/);
});
