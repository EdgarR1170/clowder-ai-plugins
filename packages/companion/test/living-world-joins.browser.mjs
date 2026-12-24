// The joins (12-21) measured on the drawings: a clip he leaves half way through and the frame of the next one he enters must
// lie as close as neighbouring frames of one movement do, or he would flicker from pose to pose. Neighbours differ by up to
// 0.29 in his turn and 0.43 in his leap; so 0.3 for what he does standing, 0.5 where he is springing or running flat out.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { WORLD } from './living-world-fixture.mjs';

const FAST = new Set(['run>ball-pounce', 'run>ws-to-crouch', 'run>leap-catch', 'ball-pounce>ball-pounce', 'launch>run', 'pounce-to-ss>run', 'pounce-to-ss>ws-turn', 'run>run']);

// walking and along the bar: from any drawing to the next, over every seam too (12-22). Up and down the wall he takes three
// strokes a second and each drawing is there for one screen frame, so a paw goes further from one to the next
const ALONG = { climb: 0.32, 'climb-down': 0.32 }, ALONG_ELSE = 0.2;

test('every join is as close as two neighbouring frames', async () => {
  const skin = new URL('../assets/skins/xianxian-director/', import.meta.url);
  const atlases = await Promise.all(WORLD.atlases.map(async name => `data:image/webp;base64,${(await readFile(new URL(name, skin))).toString('base64')}`));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const gaps = await page.evaluate(async ({ world, sources }) => {
      const N = 60, z = N / 480, images = await Promise.all(sources.map(async src => { const im = new Image(); im.src = src; await im.decode(); return im; }));
      const canvas = Object.assign(document.createElement('canvas'), { width: N, height: N }), g = canvas.getContext('2d', { willReadFrequently: true });
      const pose = (name, i, mirrored = false) => {
        const [ax, ay, w, h, ox, oy, atlas] = world.frames[world.clips[name].frames[i]], s = world.scale;
        g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, N, N); if (mirrored) g.setTransform(-1, 0, 0, 1, N, 0);
        g.drawImage(images[atlas || 0], ax, ay, w, h, ox * z, oy * z, w / s * z, h / s * z);
        const d = g.getImageData(0, 0, N, N).data, out = new Float32Array(N * N * 2);
        for (let k = 0; k < N * N; k++) { const a = d[k * 4 + 3]; out[k * 2] = a; out[k * 2 + 1] = (d[k * 4] + d[k * 4 + 1] + d[k * 4 + 2]) / 3 * a / 255; }
        return out;
      };
      const gap = (a, b, shift) => {   // b moved on by shift small px
        let diff = 0, area = 0;
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) for (let c = 0; c < 2; c++) {
          const p = a[(y * N + x) * 2 + c], q = x - shift >= 0 && x - shift < N ? b[(y * N + x - shift) * 2 + c] : 0; diff += Math.abs(p - q); if (!c) area += p;
        }
        return diff / (2 * area);
      };
      const out = [];
      for (const [name, clip] of Object.entries(world.clips)) for (const [at, , into] of clip.joins || []) for (const [to, [frame, dx]] of Object.entries(into))
        out.push({ join: `${name}>${to}`, at, frame, gap: gap(pose(name, at, name === 'ws-turn'), pose(to, frame), Math.round(dx * z)) });
      for (const [name, clip] of Object.entries(world.clips)) if (clip.enter) out.push({ join: `${name} enters`, at: 0, frame: clip.enter, gap: gap(pose(name, 0), pose(name, clip.enter), 0) });
      // along on his paws: every drawing and the one after it
      const step = (from, i, to, j) => out.push({ join: `along: ${from}>${to}`, at: i, frame: j, gap: gap(pose(from, i), pose(to, j), 0) });
      const { walk } = world.clips, stops = Object.entries(walk.stops), start = world.clips['walk-start'];
      for (const name of ['walk', 'walk-start', 'climb', 'climb-down', 'shimmy', ...Object.values(walk.stops)]) {
        const n = world.clips[name].frames.length; for (let i = 1; i < n; i++) step(name, i - 1, name, i);
        if (world.clips[name].loop) step(name, n - 1, name, 0);
      }
      step('hub-ST', 0, 'walk-start', 0); step('walk-start', start.frames.length - 1, 'walk', walk.enterFromStart);
      for (const [i, stop] of stops) { step('walk', +i, stop, 0); step(stop, world.clips[stop].frames.length - 1, 'hub-ST', 0); }
      return out;
    }, { world: WORLD, sources: atlases });
    assert.ok(gaps.length > 40, `${gaps.length} joins measured`);
    const wide = gaps.filter(q => q.gap > (q.join.startsWith('along: ') ? ALONG[q.join.slice(7).split('>')[0]] || ALONG_ELSE : FAST.has(q.join) ? 0.5 : 0.3)).map(q => `${q.join} ${q.at}>${q.frame}: ${q.gap.toFixed(2)}`);
    assert.deepEqual(wide, []);
  } finally {
    await browser.close();
  }
});

// Until alpha.46 his left paw never let go of the bar: it slid along it while the right one waved past his face (12-22).
test('along the bar he goes hand over hand: one paw stays where it holds while the other goes on', async () => {
  const { shimmy } = WORLD.clips, skin = new URL('../assets/skins/xianxian-director/', import.meta.url), n = shimmy.frames.length;
  const sources = await Promise.all(WORLD.atlases.map(async name => `data:image/webp;base64,${(await readFile(new URL(name, skin))).toString('base64')}`));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const paws = await page.evaluate(async ({ world, sources }) => {   // each drawing: the middle of what is just under the bar, left and right of him
      const images = await Promise.all(sources.map(async src => { const im = new Image(); im.src = src; await im.decode(); return im; })), s = world.scale;
      const g = Object.assign(document.createElement('canvas'), { width: 480, height: 480 }).getContext('2d', { willReadFrequently: true });
      return world.clips.shimmy.frames.map(id => {
        const [ax, ay, w, h, ox, oy, atlas] = world.frames[id]; g.clearRect(0, 0, 480, 480); g.drawImage(images[atlas || 0], ax, ay, w, h, ox, oy, w / s, h / s);
        const { barY } = world.clips.shimmy, d = g.getImageData(0, barY + 2, 480, 12).data, mid = (from, to) => { let a = 0, m = 0; for (let y = 0; y < 12; y++) for (let x = from; x < to; x++) { const v = d[(y * 480 + x) * 4 + 3]; a += v; m += v * x; } return a ? m / a : NaN; };
        return [mid(0, 240), mid(240, 480)];
      });
    }, { world: WORLD, sources });
    let at = 0; const on = [paws[0]];   // along the bar itself
    for (let i = 1; i <= n; i++) { at += shimmy.dx[i % n]; on.push(paws[i % n].map(x => x + at)); }
    const spread = (paw, from, to) => { const x = on.slice(from, to + 1).map(p => p[paw]); return Math.max(...x) - Math.min(...x); };
    const half = n / 2;
    assert.ok(spread(1, 0, half) <= 6, `the right paw holds while the left one reaches on: it moves ${spread(1, 0, half).toFixed(1)}`);
    assert.ok(spread(0, half, n) <= 6, `the left paw holds while the right one closes up: it moves ${spread(0, half, n).toFixed(1)}`);
    for (const paw of [0, 1]) assert.ok(on[0][paw] - on[n][paw] > 60, `${paw ? 'right' : 'left'} paw goes on with him`);
  } finally {
    await browser.close();
  }
});
