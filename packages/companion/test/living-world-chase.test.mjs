// A play is a chase, not a list of steps (12-21). The owner 12-15, the fifth time he said it: 「扑的时候感觉很多的动作都太死板、太刻意了……
// 一板一眼的去执行某一些很优雅的礼仪」. Every clip is drawn from one standing pose to the next, so played end to end he came
// to a full stop at each. These hold what took its place: joins inside the movement, a run, a ball that gets away, and no
// two plays alike. That a join does not show is measured on the drawings (living-world-joins.browser.mjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORLD, saved, until, world } from './living-world-fixture.mjs';

const SEEDS = Array.from({ length: 40 }, (_, i) => 13 * (i + 1));
/** one play from the gift to its end: the clips he went through, when he first sprang, how long he stood in a hub pose */
function play(kind, seed, { x = 0.15 + 0.7 * ((seed * 37) % 100) / 100, planeHigh = 0 } = {}) {
  const w = world({ seed });
  w.engine.setBehaviorEnabled(false);
  w.brain.S.planeHigh = planeHigh;
  w.engine.restoreScene(saved({ pose: { hub: seed % 3 ? 'SS' : 'FS', facing: seed % 2 ? 'right' : 'left', x }, ball: null, paper: null }));
  w.run(400);
  const t0 = w.now(), seq = [];
  assert.equal(w.engine.give(kind), true);
  let sprang = null, hubMs = 0, playing = false, ended = false;
  for (let ms = 0; ms < 25000 && !ended; ms += 16) {
    w.run(16);
    const i = w.brain.info(), fl = w.brain.segs().find(s => s.id === 'floorL');
    assert.ok(i.fx >= -0.4 * w.brain.S.size && i.fx <= w.engine.view.W + 0.4 * w.brain.S.size && i.fy <= fl.y + 1, `on the desktop (${i.fx}, ${i.fy})`);
    if (seq.at(-1) !== i.clip) seq.push(i.clip);
    if (sprang == null && /^(ball-pounce|leap-catch)$/.test(i.clip)) sprang = w.now() - t0;
    if (i.play) { playing = true; if (sprang == null && i.kind === 'hub') hubMs += 16; } else if (playing) ended = true;
  }
  return { w, seq, sprang, hubMs, ended, ms: w.now() - t0, motion: w.brain.motion() };
}
const median = a => [...a].sort((p, q) => p - q)[a.length >> 1];

test('the joins name real clips and frames, and each can only lead on, never back into its own start', () => {
  for (const [name, c] of Object.entries(WORLD.clips)) {
    let at = 0;
    for (const [i, hub, into] of c.joins || []) {
      assert.ok(i > at && i < c.frames.length, `${name}: leaves at ${i}`); at = i;
      assert.ok(['ST', 'CROUCH', 'PIN', 'UP', 'SS'].includes(hub), `${name}: ${hub}`);
      for (const [to, [frame, dx]] of Object.entries(into)) {
        assert.ok(WORLD.clips[to] && frame >= 0 && frame < WORLD.clips[to].frames.length - 1, `${name} > ${to}:${frame}`);
        assert.ok(Math.abs(dx) <= (name === 'run' ? 48 : 24), `${name} > ${to}: he moves on ${dx} canvas px`);   // flat out: two frames' way
      }
    }
    if (c.enter) assert.ok(c.enter < c.frames.length / 2, `${name}: enters at ${c.enter}`);
  }
});

test('纸团: he is after it in about a second, every play ends, and none stands about in a hub pose on the way', () => {
  const all = SEEDS.map(seed => play('ball', seed));
  assert.ok(all.every(p => p.ended), 'every play comes to its end');
  assert.ok(median(all.map(p => p.sprang)) < 1500, `springs after ${median(all.map(p => p.sprang))} ms (4 s and more before)`);
  assert.equal(median(all.map(p => p.hubMs)), 0, 'no stop between his movements before he springs');
});

test('纸团: it gets away from under his paws and he is after it again; how often, and by which movements, differs', () => {
  const all = SEEDS.map(seed => play('ball', seed)), springs = all.map(p => p.motion.pounces.length);
  assert.ok(all.filter(p => p.motion.squirts.length).length > 25, 'mostly it squirts out at least once');
  assert.ok(new Set(springs).size >= 4, `from one spring to many (${springs})`);
  assert.ok(Math.max(...springs) <= 9, `and he has it in the end (${springs})`);
  assert.ok(new Set(all.map(p => p.seq.join())).size > 30, 'hardly two plays alike');
  for (const p of all) for (const q of p.motion.squirts) assert.ok(q.from + q.dir * q.dist > 0 && q.from + q.dir * q.dist < p.w.engine.view.W, 'it stays on the desktop');
});

test('out of reach he runs, and springs straight out of the run', () => {
  const joins = SEEDS.flatMap(seed => play('ball', seed).motion.joins).map(j => `${j.from}>${j.to}`);
  for (const j of ['ss-to-ws>run', 'run>ball-pounce', 'ws-turn>run', 'ball-pounce>ball-pounce', 'pounce-to-ss>ws-turn']) assert.ok(joins.includes(j), j);
  assert.ok(!SEEDS.some(seed => play('ball', seed).seq.includes('walk')), 'never at a walk');
});

test('纸飞机 that comes down far off: it passes over him first, then he is off after it, never ahead of it', () => {
  let chased = 0;
  for (const seed of SEEDS) {
    const w = world({ seed });
    w.brain.S.planeHigh = 0;
    w.engine.restoreScene(saved({ pose: { hub: 'SS', facing: 'right', x: 0.25 }, ball: null, paper: null }));
    w.run(400); w.engine.give('plane');
    const Q = w.brain.planeState(); if (Q.nd !== w.brain.info().facing) continue;
    let ran = false;
    for (let ms = 0; ms < 6000 && w.brain.planeState().phase === 'fly'; ms += 16) {
      w.run(16); const i = w.brain.info();
      if (i.clip === 'run' && !ran) { ran = true; chased++; assert.ok((Q.x - i.fx) * i.facing > 0, `seed ${seed}: it is ahead of him as he sets off`); }
    }
  }
  assert.ok(chased >= 8, `he ran after ${chased} of them`);
});

test('纸飞机 high: now and then he runs to meet it and claps it out of the air at the end of the run', t => {
  if (!WORLD.clips['leap-catch']) return t.skip('this skin has no leap-catch');
  const met = SEEDS.map(seed => play('plane', seed, { x: 0.5, planeHigh: 1 })).filter(p => p.motion.joins.some(j => j.from === 'run' && j.to === 'leap-catch'));
  assert.ok(met.length >= 8, `${met.length} of ${SEEDS.length}`);
  const held = met.filter(p => p.motion.catches[0].result === 'caught').length;
  assert.ok(held >= met.length * 0.75, `clapped ${held} of ${met.length}`);
});

test('taken from him mid-run: he pulls up and sits, and the ball is yours', () => {
  const w = world({ seed: 26 });
  w.engine.restoreScene(saved({ pose: { hub: 'SS', facing: 'right', x: 0.15 }, ball: { x: 0.8, h: 0, ceil: false }, paper: null }));
  w.engine.setBehaviorEnabled(false);
  w.run(400); w.engine.give('ball');
  for (let ms = 0; ms < 6000 && w.brain.info().clip !== 'run'; ms += 16) w.run(16);
  assert.equal(w.brain.info().clip, 'run');
  const b = w.brain.ballState(), fl = w.brain.segs().find(s => s.id === 'floorL');
  assert.ok(w.engine.pointerDown(b.x, fl.y - 8), 'you take it');
  w.run(4000);
  const i = w.brain.info();
  assert.equal(i.play, null); assert.equal(i.seg, 'floorL'); assert.ok(['SS', 'FS', 'LOAF'].includes(i.hub), i.hub);
});

test('the desktop resized mid-run: he sits where he was, on the floor', () => {
  const w = world({ seed: 26 });
  w.engine.restoreScene(saved({ pose: { hub: 'SS', facing: 'right', x: 0.15 }, ball: null, paper: null }));
  w.run(400); w.engine.give('ball');
  for (let ms = 0; ms < 6000 && w.brain.info().clip !== 'run'; ms += 16) w.run(16);
  w.engine.layout(1100, 700);
  w.run(32);
  assert.notEqual(w.brain.info().clip, 'run'); assert.equal(w.brain.info().seg, 'floorL');
});

test('a plane that comes down by a wall, just too close for a spring: he gets at it another way or lets it be, never down and up for good', () => {
  // 12-22: 25 of 1500 throws by the walls on alpha.46 never ended (these seeds among them)
  for (const seed of [9, 81, 153, 201, 267, 387, 399, 501, 507, 657, 663, 789, 819, 921, 939, 951]) {
    const w = world({ seed }), W = w.engine.view.W; w.brain.S.planeHigh = 0; w.engine.setBehaviorEnabled(false);
    w.engine.restoreScene(saved({ pose: { hub: 'SS', facing: seed % 4 < 2 ? 'left' : 'right', x: 0.3 }, ball: null, paper: null }));
    w.run(1200); w.brain.walkTo(seed % 2 ? 40 : W - 40); w.run(500 + (seed * 137) % 1800);
    w.engine.give('plane');
    if (seed % 5 === 0) { w.run(700 + (seed * 91) % 1500); w.engine.give('plane'); }
    assert.ok(until(w, 40000, i => !i.play && !i.gift && i.settled), `seed ${seed}: still at it (${JSON.stringify(w.brain.info())})`);
  }
});
