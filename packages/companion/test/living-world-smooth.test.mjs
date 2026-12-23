// He walks, climbs and swings along as smoothly as he does everything else (the owner 12-22, alpha.46: 「往左走往右走是一个 GIF
// 的那种感觉」 beside his other movements). The walk had four drawings a cycle, each held 200 ms, and his body stood still
// between them and then jumped 18 px; the climb and the bar were made the same way. Two things are held here for every
// movement that carries him along on his paws: how many drawings a second, and how far his body goes in one step on screen.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORLD, saved, until, world } from './living-world-fixture.mjs';

const CARRIED = new Set(['walk-start', 'walk', 'walk-stop', 'walk-stop-far', 'climb', 'climb-down', 'shimmy']);
const DRAWINGS = 16;       // a second, as his other clips
const TICK = 16;           // ms, as the fixture steps
/** every stretch he was carried along: [{ clip, ms, drawings, steps: px each tick, slip }] */
function stretches(w, ms) {
  const out = []; let at = null, cur = null, tile = null;
  w.run(ms, () => {
    const { cat, C } = w.brain, clip = cat.clip, x = cat.fx, y = cat.fy, id = C[clip].frames[cat.i];
    if (cur && cur.clip !== clip) { out.push(cur); cur = null; }
    if (CARRIED.has(clip)) {
      if (!cur) cur = { clip, ms: 0, drawings: 0, steps: [] };
      cur.ms += TICK; if (id !== tile) cur.drawings++;
      if (at && at.clip === clip) cur.steps.push(Math.hypot(x - at.x, y - at.y));
    }
    tile = id; at = { clip, x, y };
  });
  return out;
}

const walks = () => [1, 2, 3].flatMap(seed => {
  const w = world({ seed }), W = w.engine.view.W, all = [];
  w.engine.restoreScene(saved({ pose: { hub: 'SS', facing: 'right', x: 0.15 }, ball: null, paper: null }));
  w.run(1500);
  for (const to of [0.8, 0.3, 0.55]) { w.brain.walkTo(W * to); all.push(...stretches(w, 12000)); }
  return all;
});
const wallTrips = () => [1, 2, 3, 4].flatMap(seed => {
  const w = world({ seed });
  w.engine.restoreScene(saved({ pose: { hub: 'SS', facing: 'right', x: 0.8 }, ball: null, paper: null }));
  w.run(1500);
  w.brain.wallTrip(1);
  return stretches(w, 40000);
});

for (const [name, trips, clips] of [['walking', walks, ['walk-start', 'walk', 'walk-stop']], ['on the wall and the bar', wallTrips, ['climb', 'shimmy']]]) {
  test(`${name}: at least ${DRAWINGS} drawings a second, as in his other movements`, () => {
    const all = trips();
    for (const clip of clips) {
      const some = all.filter(s => s.clip === clip), ms = some.reduce((a, s) => a + s.ms, 0), drawings = some.reduce((a, s) => a + s.drawings, 0);
      assert.ok(ms > 500, `${clip}: he did it`);
      assert.ok(drawings / ms * 1000 >= DRAWINGS, `${clip}: ${(drawings / ms * 1000).toFixed(1)} drawings a second`);
    }
  });
  test(`${name}: his body goes along evenly, never a stop and a jump`, () => {
    for (const s of trips()) {
      if (s.steps.length < 6) continue;
      const mean = s.steps.reduce((a, b) => a + b, 0) / s.steps.length, most = Math.max(...s.steps);
      assert.ok(most <= Math.max(3 * mean, 0.02 * 150), `${s.clip}: ${most.toFixed(1)} px in one step, ${mean.toFixed(1)} on average`);
      if (s.clip === 'walk') assert.ok(s.steps.filter(v => v < 0.2 * mean).length <= 0.1 * s.steps.length, `${s.clip}: he stands still between drawings`);
    }
  });
}

test('while a paw is down it stays where it is: the body is never more than half a drawing\'s step from where it was drawn', () => {
  const { walk } = WORLD.clips, k = 150 / WORLD.standH;
  assert.ok(Math.max(...walk.dx) * k / 2 <= 4, `half a step is ${(Math.max(...walk.dx) * k / 2).toFixed(1)} px`);
});

test('along the bar the paw that holds stays where it took hold, and he swings about it without a jerk', () => {
  const w = world({ seed: 1 }), half = WORLD.clips.shimmy.frames.length / 2, beats = [], turns = [];
  w.engine.restoreScene(saved({ pose: { hub: 'SS', facing: 'right', x: 0.8 }, ball: null, paper: null }));
  w.run(1500); w.brain.wallTrip(1);
  let beat = -1;
  w.run(40000, () => {
    const { cat } = w.brain, q = w.brain.sway(), now = cat.clip === 'shimmy' ? Math.floor(cat.i / half) : -1;
    if (now !== beat) { beat = now; if (now >= 0) beats.push([]); }
    if (now >= 0) beats.at(-1).push(q.x);
    if (q) turns.push(q.turn);
  });
  assert.ok(beats.length >= 4, `${beats.length} beats`);
  for (const xs of beats) assert.ok(Math.max(...xs) - Math.min(...xs) <= 4.5, `it slides ${(Math.max(...xs) - Math.min(...xs)).toFixed(1)} px`);
  assert.ok(Math.max(...turns) > 0.1 && Math.min(...turns) < -0.1, 'he swings both ways');
  const jerk = Math.max(...turns.slice(1).map((v, i) => Math.abs(v - turns[i])));
  assert.ok(jerk < 0.045, `${jerk.toFixed(3)} rad in one step`);
});

test('called away on a walk he stops within half a stride\'s time', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const w = world({ seed }), W = w.engine.view.W;
    w.engine.restoreScene(saved({ pose: { hub: 'SS', facing: 'right', x: 0.1 }, ball: null, paper: null }));
    w.run(1500); w.brain.walkTo(W * 0.85);
    assert.ok(until(w, 6000, i => i.clip === 'walk'));
    w.run(120 * seed);
    const at = w.now(); w.brain.walkTo(W * 0.1);
    assert.ok(until(w, 3000, i => i.clip.startsWith('walk-stop')));
    assert.ok(w.now() - at <= 480, `seed ${seed}: ${w.now() - at} ms`);
  }
});

test('a walk ends where it was meant to, its strides close to their drawn length', () => {
  const w = world({ seed: 1 }), W = w.engine.view.W;
  w.engine.restoreScene(saved({ pose: { hub: 'SS', facing: 'right', x: 0.1 }, ball: null, paper: null }));
  w.run(1500);
  for (let n = 0; n < 24; n++) {
    const to = W * (0.08 + 0.84 * ((n * 0.382) % 1)), from = w.brain.cat.fx; w.brain.walkTo(to);
    if (Math.abs(to - from) < 150) continue;
    assert.ok(until(w, 20000, i => i.settled && Math.abs(i.fx - to) < 12), `${Math.round(from)} to ${Math.round(to)}: he is at ${w.brain.info().fx}`);
  }
  const f = w.brain.motion().walks.map(q => q.f).filter((_, i, a) => i < a.length);
  assert.ok(f.length >= 10 && f.every(v => v > 0.75 && v < 1.3), `strides ${f.join(' ')}`);
});
