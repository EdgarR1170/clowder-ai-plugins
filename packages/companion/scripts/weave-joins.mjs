// The living body's joins (F336, 12-21): which frame of a movement leads into which frame of the next, so that he need not
// come to a stop in a standing pose between them (brain.mjs, joinStep), and three clips cut from frames in the atlases:
// `run`, 奶盖's gallop; `launch`, the first frames of his ball-pounce, up out of the crouch into the run; `brake`, his skid
// from the fore paws' landing down into the crouch. The exported world.json has none of this; run this on it after an export:
//   node scripts/weave-joins.mjs        (writes assets/skins/xianxian-director/world.json; a second run changes nothing)
// How the frames were chosen: every frame drawn small (60 x 60, his paws' anchor at the same place), coverage and shade
// compared, he may move on a few canvas px (the second number); of the pairs that lie as close as neighbouring frames do,
// the one that leaves out the most standing still; then by eye, for what a small outline cannot tell (12-21: off the pin into
// the turn at 18 lay closest, and he was suddenly seen from behind; at 12 his head is still where it was). test/living-world-joins.browser.mjs measures them again on the atlases.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const CLIPS = {
  // idx 0-14 his stride from the fore paws' landing (gait.mjs, halves; go: how far the planted paws' tips move back to the next
  // drawing, measured), then the lead: how he sets out from a stand, sinking (ws-to-crouch) till his hind paws push
  run: { cut: [...[4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 0, 1, 2, 3].map(i => ['gallop', i]), ...[3, 5, 7, 9, 11].map(i => ['ws-to-crouch', i])], fps: 16, speed: 1, kind: 'transition', frm: 'ST', to: 'ST',
    halves: [{ stance: [0, 5], air: [5, 8], go: [21, 15, 29, 45, 45], deep: [0, 1, 5, 6] }, { stance: [8, 13], air: [13, 15], go: [25, 41, 39, 51, 40], deep: [14, 13, 12] }], lead: { from: 15, ms: 24, go: [4, 8, 14, 20, -16] } },
  launch: { cut: [3, 4, 5, 6, 7].map(i => ['ball-pounce', i]), fps: 16, speed: 2.6, kind: 'transition', frm: 'CROUCH', to: 'ST' },
  brake: { cut: [['gallop', 4], ['gallop', 5], ...[0, 1, 2, 3, 4, 5, 7, 8, 9, 10].map(i => ['skid', i])], fps: 16, speed: 2, kind: 'transition', frm: 'ST', to: 'CROUCH', slide: 8 },
};
/** the first frame that moves, for a clip entered from its standing pose */
export const ENTER = { 'ss-to-ws': 10, 'fs-to-ws': 8, 'ws-turn': 9, 'ws-to-crouch': 2, 'ball-pounce': 2, 'leap-catch': 1, 'ball-bat': 4 };
/** [from this frame on, the hub it is making for, { next clip: [its frame, canvas px he moves on by, the height he comes in with] }] */
export const JOINS = {
  'ss-to-ws': [[31, 'ST', { 'walk-start': [0, -8], run: [15, -8], 'ws-to-crouch': [1, -8], 'ws-turn': [13, 0] }]],
  'fs-to-ws': [[45, 'ST', { 'walk-start': [0, -8], run: [15, -8], 'ws-to-crouch': [0, -8], 'ws-turn': [7, -8] }]],
  'ws-turn': [[36, 'ST', { 'walk-start': [0, -8], run: [15, 0], 'ws-to-crouch': [4, -8] }]],   // drawn facing the other way by then
  run: [[5, 'ST', { run: [8, 0], 'ball-pounce': [10, 48, 0.89], 'leap-catch': [2, 16], 'ws-to-crouch': [13, 24] }]],   // over the gather
  brake: [[11, 'CROUCH', { 'ball-pounce': [2, 0], 'leap-catch': [1, 0], launch: [0, 0], 'crouch-wait': [0, 0] }]],
  'ws-to-crouch': [
    [13, 'CROUCH', { 'ball-pounce': [6, 8], 'leap-catch': [2, 0], launch: [1, 0] }],
    [15, 'CROUCH', { 'ball-pounce': [2, 0], 'leap-catch': [1, 0], launch: [0, 0] }],
    [18, 'CROUCH', { 'ball-pounce': [2, 0], 'leap-catch': [1, 0], launch: [0, 0], 'crouch-wait': [0, 0] }],
  ],
  launch: [[4, 'ST', { run: [8, -16] }]],
  'ball-pounce': [[38, 'PIN', { 'pounce-to-ss': [0, 8], 'ball-pounce': [10, 8] }]],
  'leap-catch': [[30, 'PIN', { 'pounce-to-ss': [1, 0] }]],
  'pounce-to-ss': [
    [5, 'UP', { run: [17, -24] }], [6, 'UP', { run: [16, -24], 'ws-turn': [12, -24] }], [7, 'UP', {}],
    [12, 'SS', { 'ss-to-loaf': [7, 0], 'ball-bat': [7, 0], 'ss-to-ws': [13, -8] }],
  ],
  'ball-bat': [[36, 'SS', { 'ss-to-ws': [14, 0, 0.9] }], [42, 'SS', { 'ss-to-ws': [10, 0] }]],
  'loaf-to-ss': [[21, 'SS', { 'ss-to-ws': [13, -16] }]],
};

export function weave(world) {
  const clips = Object.fromEntries(Object.entries(world.clips).filter(([name]) => !CLIPS[name]).map(([name, { enter, joins, ...clip }]) => [name, clip]));
  for (const [name, { cut, ...rest }] of Object.entries(CLIPS)) clips[name] = { frames: cut.map(([from, i]) => clips[from].frames[i]), ...rest };
  for (const [name, frame] of Object.entries(ENTER)) clips[name].enter = frame;
  for (const [name, joins] of Object.entries(JOINS)) clips[name].joins = joins;
  return { ...world, clips };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = new URL('../assets/skins/xianxian-director/world.json', import.meta.url), text = await readFile(file, 'utf8');
  // the export writes its floats as 1.0 and -0.0, which JSON.parse forgets: put the woven clips into its own text
  const at = text.indexOf('"clips":{'), world = JSON.parse(text), woven = weave(world);
  let out = text;
  if (at < 0) throw new Error('no clips in world.json');
  for (const [name, clip] of Object.entries(woven.clips)) {
    const head = `${JSON.stringify(name)}:{`, start = out.indexOf(head, at), extra = [clip.enter != null && `"enter":${clip.enter}`, clip.joins && `"joins":${JSON.stringify(clip.joins)}`].filter(Boolean).join(',');
    if (CLIPS[name]) {
      const body = `${head}${JSON.stringify({ ...clip, joins: undefined }).slice(1, -1)}${extra ? `,${extra}` : ''}}`;
      if (start >= 0) { const end = closing(out, start + head.length - 1); out = out.slice(0, start) + body + out.slice(end + 1); }
      else { const end = closing(out, at + '"clips":'.length); out = `${out.slice(0, end)},${body}${out.slice(end)}`; }
      continue;
    }
    const end = closing(out, start + head.length - 1), was = out.slice(start, end).replace(/,"(?:enter":\d+|joins":\[\[.*\]\])/gu, '');
    out = out.slice(0, start) + was + (extra ? `,${extra}` : '') + out.slice(end);
  }
  if (JSON.stringify(JSON.parse(out)) !== JSON.stringify(woven)) throw new Error('the text and the woven data differ');
  if (out !== text) await writeFile(file, out);
  console.log(out === text ? 'unchanged' : 'woven');
}
/** the index of the brace that closes the one at `open` (no braces inside this file's strings) */
function closing(text, open) { let depth = 0; for (let i = open; i < text.length; i++) { if (text[i] === '{') depth++; else if (text[i] === '}' && !--depth) return i; } throw new Error('unbalanced'); }
