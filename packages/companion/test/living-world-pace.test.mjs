// The road (F336, 12-21; the owner, twice: 11-17 of 小牛马's even chase, 12-21 of ours: 「真的猫会比如有十米全是一个姿势……跳吗」).
// On the way to a toy he may not go along in one pose at one speed. Measured from outside, on what is drawn and where he is,
// so any way of running has to pass it: thrown balls (they go far) on a wide desktop, at the sizes the setting offers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GAIT, halfSteps, planRun, runTime, skidLen, skidSteps, unlike } from '../src/living-world/gait.mjs';
import { saved, until, world, WORLD } from './living-world-fixture.mjs';

const TICK = 16, SEEDS = Array.from({ length: 24 }, (_, k) => k + 1), SIZES = [150, 90, 64];

/** A ball thrown across the floor; every tick of his play after it: { x, clip, i, size, dir }. */
function chase(seed, stand) {
  const w = world({ seed, stand });
  w.engine.layout(1728, 1000, stand);
  w.engine.restoreScene(saved({ pose: { hub: 'SS', facing: 'right', x: 0.5 }, ball: { x: 0.2 + 0.15 * (seed % 5), h: 0, ceil: false }, paper: null }));
  w.run(500);
  const b = w.brain.ballState(), y = w.brain.segs().find(s => s.id === 'floorL').y - 8, dir = seed % 2 ? 1 : -1, ticks = [];
  assert.ok(w.engine.pointerDown(b.x, y));
  for (let k = 1; k <= 8; k++) { w.run(TICK); w.engine.pointerMove(b.x + dir * 14 * k, y - 10 * k); }
  w.engine.pointerUp();
  let seen = false;
  until(w, 25000, i => { if (i.play) { seen = true; ticks.push({ x: i.fx, clip: i.clip, i: i.i, size: i.size }); } return seen && !i.play; });
  return ticks;
}
/** the drawing on the screen: two places in a clip may hold the same one */
const drawn = q => WORLD.clips[q.clip].frames[q.i];
/** The strides and springs he covers ground by: a new one when a looping clip starts over or another clip takes over. */
function beats(ticks) {
  const out = []; let cur = null, was = null;
  for (const q of ticks) {
    const moving = q.clip === 'run' || q.clip === 'ball-pounce';
    if (!moving) cur = null;
    else if (!cur || q.clip !== cur.clip || q.i < was.i) out.push(cur = { clip: q.clip, len: 0, ms: 0, after: cur });
    if (cur && was) { cur.len += Math.abs(q.x - was.x) / q.size; cur.ms += TICK; }
    was = q;
  }
  return out;
}
const chases = SIZES.flatMap(stand => SEEDS.map(seed => ({ name: `size ${stand}, seed ${seed}`, ticks: chase(seed, stand) }))).map(c => ({ ...c, beats: beats(c.ticks) }));
/** runs of strides with nothing in between */
const runs = chases.flatMap(c => c.beats.reduce((all, b) => { if (b.clip !== 'run') return all; if (b.after && b.after.clip === 'run') all.at(-1).strides.push(b); else all.push({ name: c.name, strides: [b] }); return all; }, []));
const alike = (a, b) => a.clip === b.clip && Math.abs(Math.log(a.len / b.len)) < 0.05 && Math.abs(a.ms - b.ms) <= TICK;

test('no three strides or springs in a row are alike', () => {
  const same = chases.flatMap(c => c.beats.filter(b => b.after && b.after.after && alike(b, b.after) && alike(b.after, b.after.after)).map(b => `${c.name}: ${b.clip} ${b.len.toFixed(2)} heights in ${b.ms} ms, three times`));
  assert.deepEqual(same.slice(0, 6), [], `${same.length} times`);
});

test('a run bursts away, opens up, and gathers or brakes: its longest stride is far longer than its shortest, and takes longer', () => {
  // whole strides only: the first piece of a run (sinking and the first push) and the last (up to the spring or the brake) are short by nature
  const long = runs.map(({ name, strides }) => ({ name, all: strides, whole: strides.slice(1, -1) })).filter(r => r.whole.length >= 3), flat = [];
  assert.ok(long.length >= 20, `enough long runs to tell (${long.length})`);
  for (const { name, whole } of long) {
    const len = whole.map(s => s.len), ms = whole.map(s => s.ms), top = Math.max(...len);
    if (Math.min(...len) > 0.7 * top || len[0] > 0.8 * top || Math.max(...ms) - Math.min(...ms) < 2 * TICK) flat.push(`${name}: ${whole.map(s => `${s.len.toFixed(2)}/${s.ms}`).join(' ')}`);
  }
  assert.deepEqual(flat.slice(0, 6), [], `${flat.length} of ${long.length}`);
});

test('he covers the road running, and never leaps along it: at most two springs one after the other', () => {
  const road = { run: 0, 'ball-pounce': 0 }, rows = [];
  for (const c of chases) for (const b of c.beats) { road[b.clip] += b.len; if (b.clip !== 'run' && b.after?.clip === b.clip && b.after.after?.clip === b.clip) rows.push(c.name); }
  assert.deepEqual(rows.slice(0, 6), [], `${rows.length} times`);
  assert.ok(road.run > 2 * road['ball-pounce'], `ran ${road.run.toFixed(0)} heights, sprang ${road['ball-pounce'].toFixed(0)}`);
});

test('a spring out of the run carries his speed on: never less than half of it', () => {
  const plant = WORLD.clips['ball-pounce'].plant, kept = [];
  for (const c of chases) for (const [k, q] of c.ticks.entries()) {
    if (q.clip !== 'ball-pounce' || k < 6 || c.ticks[k - 1].clip !== 'run') continue;
    let end = k; while (c.ticks[end + 1] && c.ticks[end + 1].clip === 'ball-pounce' && c.ticks[end + 1].i < plant) end++;
    const speed = (a, b) => Math.abs(c.ticks[b].x - c.ticks[a].x) / q.size / (b - a) / TICK * 1000;   // from the first tick on: the join's own step is no speed
    kept.push({ at: `${c.name}, tick ${k}: ${speed(k - 5, k - 1).toFixed(2)} heights/s in, ${speed(k, end).toFixed(2)} on`, share: speed(k, end) / speed(k - 5, k - 1) });
  }
  assert.ok(kept.length >= 40, `enough springs to tell (${kept.length})`);
  const lost = kept.filter(q => q.share < 0.5).map(q => q.at);
  assert.deepEqual(lost.slice(0, 6), [], `${lost.length} of ${kept.length}`);
});

test('while he covers ground his pose changes all the time', () => {
  let worst = { ms: 0 };
  for (const c of chases) {
    let ms = 0;
    c.ticks.forEach((q, k) => {
      const p = c.ticks[k - 1]; if (!p) return;
      ms = drawn(p) === drawn(q) && Math.abs(q.x - p.x) / q.size * 1000 / TICK > 1.5 ? ms + TICK : 0;
      if (ms > worst.ms) worst = { ms, at: `${c.name}: ${q.clip} ${q.i}` };
    });
  }
  assert.ok(worst.ms <= 64, `one drawing gliding along for ${worst.ms} ms (${worst.at})`);
});

test('gait: a planned run covers its distance and leaves on the right paws', () => {
  for (const out of ['pounce', 'down', 'skid']) for (const half of [0, 1]) for (const D of [2.5, 4, 7, 12, 27]) {
    const run = planRun({ D, v: 2.4, half, out }), road = run.halves.reduce((n, h) => n + h.len, 0) + (out === 'skid' ? skidLen(run.halves.at(-1).v) : 0), at = `${out}, half ${half}, ${D} heights`;
    assert.ok(Math.abs(road - D) < 0.02 * D || run.f === GAIT.stretch, `${at}: ${road.toFixed(2)}`);
    assert.equal((half + run.n - 1) % 2, out === 'skid' ? 1 : 0, `${at}: he springs over the gather, and brakes as his fore paws land`);
    assert.equal(runTime({ D, v: 2.4, half, out }), run.halves.reduce((t, h) => t + h.ms, 0));
  }
});

test('gait: the drawings of a half stride take its time and its way; a short one leaves out the furthest reach', () => {
  for (const [k, half] of WORLD.clips.run.halves.entries()) for (const len of [0.3, 0.6, 1]) {
    const steps = halfSteps(328, half, { len, ms: 140, v0: 3, v1: 5 }), sum = key => steps.reduce((n, s) => n + s[key], 0);
    assert.ok(Math.abs(sum('ms') - 140) < 1e-6 && Math.abs(sum('go') - len) < 1e-6, `half ${k}, ${len}: ${sum('ms')} ms, ${sum('go')}`);
    if (len !== 0.6) assert.equal(half.deep.some(i => steps.some(s => s.i === i)), len > 0.6, `half ${k}, ${len}`);
    assert.ok(steps.every((s, n) => !n || s.i > steps[n - 1].i));
  }
  const skid = skidSteps(12, 8, 0.8, 30);
  assert.ok(Math.abs(skid.reduce((n, s) => n + s.go, 0) - 0.8) < 1e-6 && skid.every((s, n) => !n || s.go <= skid[n - 1].go + 1e-9), 'the skid only ever slows');
  const two = [0, 1, 0, 1, 0].map(half => ({ half, len: 0.9 }));
  assert.notEqual(unlike(two, 0.9), 0.9, 'a third stride like the two before it is changed');
  assert.equal(unlike(two, 0.6), 0.6, 'one that differs anyway is not');
});
