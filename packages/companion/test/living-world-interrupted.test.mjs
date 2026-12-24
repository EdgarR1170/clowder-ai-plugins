// A toy given while he is busy with something of his own (12-21): he takes it where he stands, and nothing he was at is
// lost by it or goes on for something no longer there. (Astra #378: the sheet laid mid-play was left behind as he walked
// back to his old seat; a ball on the top edge was forgotten, or climbed for when it was gone.)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gripPoint, saved, until, world } from './living-world-fixture.mjs';

function at(seed, scene = {}, { quiet = false } = {}) {
  const w = world({ seed });
  if (quiet) w.engine.setBehaviorEnabled(false);
  w.engine.restoreScene(saved({ pose: { hub: 'FS', facing: 'right', x: 0.3 }, ball: null, paper: null, ...scene }));
  w.run(1500);
  return w;
}
/** your hand sets the ball against the top edge, slowly, so it stays up there */
function setOnTop(w) {
  const b = w.brain.ballState(), y = w.brain.segs().find(s => s.id === 'floorL').y - (b.h || 0) - 10;
  assert.ok(w.engine.pointerDown(b.x, y), 'the ball in your hand');
  for (let Y = y; Y > 4;) { Y = Math.max(4, Y - 20); w.engine.pointerMove(b.x, Y); w.run(16); }
  w.run(200); w.engine.pointerMove(b.x, 4); w.run(200); w.engine.pointerUp();
  assert.ok(w.brain.ballState().ceil, 'it stays on the top edge');
}
const TOOK = {
  draft: (w, i) => i.clip === 'fs-draft',
  box: (w, i) => i.seg === 'box',
  plane: w => w.brain.planeState().phase === 'caught',
  ball: (w, i) => i.clip === 'ball-pounce',
};
const wentOff = w => w.brain.motion().walks.length + w.brain.motion().climbs.length;

test('his sheet given in the middle of a play: he sits down by it where he is and studies it', () => {
  // seed 2 with the ball and seed 1 with the plane are Astra's: he laid it and walked back to where he had sat before
  for (const first of ['ball', 'plane']) for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const w = at(seed), what = `${first}, seed ${seed}`;
    w.engine.give(first);
    w.run(seed <= 2 ? 1400 : 600 + 350 * seed);
    assert.equal(w.engine.give('draft'), true);
    assert.ok(until(w, 12000, i => i.clip === 'fs-draft'), `${what}: he studies it (${w.brain.info().clip})`);
  }
});

for (const [when, clip] of [['before he has set off', null], ['on his way to the wall', 'walk'], ['as he climbs', 'climb']]) {
  test(`a toy given while a ball waits on the top edge, ${when}: he takes the toy, then the ball comes down; none left up there`, () => {
    for (const toy of ['draft', 'box', 'plane']) for (const seed of [1, 2, 3, 4]) {
      const w = at(seed, { ball: { x: 0.3 + 0.05 * seed, h: 0, ceil: false } }, { quiet: true }), what = `${toy}, seed ${seed}`;
      setOnTop(w);
      if (clip) { assert.ok(until(w, 20000, i => i.clip === clip), `${what}: ${when}`); w.run(128); }
      assert.equal(w.engine.give(toy), true);
      let took = false;
      until(w, 90000, i => { took ||= TOOK[toy](w, i); return took && !w.brain.ballState().ceil; });
      assert.ok(took, `${what}: he takes it`);
      assert.equal(w.brain.ballState().ceil, false, `${what}: and has fetched the ball`);
    }
  });
}

test('a new ball given on his way to the one on the top edge: that one is gone, so he plays with the new one and does not climb for it', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const w = at(seed, { ball: { x: 0.3 + 0.05 * seed, h: 0, ceil: false } }, { quiet: true });
    setOnTop(w);
    assert.ok(until(w, 20000, i => i.clip === 'walk'));
    w.run(128);
    w.engine.give('ball');
    assert.ok(until(w, 12000, i => TOOK.ball(w, i)), `seed ${seed}: after the new one`);
    w.run(60000);
    assert.equal(w.brain.motion().climbs.length, 0, `seed ${seed}: nothing up there to climb for`);
  }
});

test('a ball set on the top edge while he sits on his box: he comes down off it and fetches the ball', () => {
  const w = at(3, { ball: { x: 0.6, h: 0, ceil: false } }, { quiet: true });
  w.engine.give('box');
  assert.ok(until(w, 15000, i => i.seg === 'box'));
  w.run(3000);
  setOnTop(w);
  assert.ok(until(w, 60000, () => !w.brain.ballState().ceil));
});

test('he goes on with his own life after a toy taken on a stroll, after a fetch, and once autonomy is switched off and on', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const stroll = at(seed);
    stroll.brain.walkTo(1100);
    assert.ok(until(stroll, 6000, i => i.clip === 'walk'));
    stroll.engine.give('ball');
    const fetch = at(seed, { ball: { x: 0.4, h: 0, ceil: false } });
    setOnTop(fetch);
    const toggled = at(seed);
    toggled.engine.setBehaviorEnabled(false); toggled.run(5000); toggled.engine.setBehaviorEnabled(true);
    for (const [what, w, played] of [['a stroll', stroll, true], ['a fetch', fetch, true], ['autonomy off and on', toggled, false]]) {
      if (played) { assert.ok(until(w, 60000, i => !!i.play), `${what}, seed ${seed}: at play`); assert.ok(until(w, 40000, i => !i.play)); }
      w.run(2000);
      const n = wentOff(w);
      assert.ok(until(w, 90000, () => wentOff(w) > n), `after ${what}, seed ${seed}: he moves on again (he stayed where the play left him for good)`);
    }
  }
});

test('a toy given while he sniffs your resting hand: he leaves it for the toy, though the hand stays', () => {
  const w = world({ seed: 7 });
  w.engine.restoreScene(saved({ pose: { hub: 'FS', facing: 'right', x: 0.3 }, ball: null, paper: null }));
  w.run(300);
  const r = w.brain.catRect();
  w.engine.pointerMove(r.x + r.w + 12, r.y + 0.35 * r.h);
  assert.ok(until(w, 8000, i => i.clip === 'fs-sniff'), 'he sniffs it');
  w.run(1000);
  w.engine.give('plane');
  assert.ok(until(w, 12000, i => TOOK.plane(w, i)), 'after the plane');
});

test('called away in the middle of a run: he pulls up within a few strides, and does not run on to where the ball was going', () => {
  // Astra #380: the box dragged, or a walk asked for; he set out to pull up, then planned the rest of the way to the old ball
  const AWAY = {
    walk: w => w.brain.walkTo(800),
    box: w => { const [x, y] = gripPoint(w); assert.ok(w.engine.pointerDown(x, y)); w.engine.pointerMove(x - 30, y); w.engine.pointerUp(); },
    taken: w => { const b = w.brain.ballState(); assert.ok(w.engine.pointerDown(b.x, w.brain.segs().find(s => s.id === 'floorL').y - (b.h || 0) - 8)); },
  };
  let checked = 0;
  for (const [how, away] of Object.entries(AWAY)) for (const stand of [150, 64]) for (const seed of [21, 22, 23, 24, 25, 26]) {
    const w = world({ seed, stand });
    w.engine.layout(1728, 1000, stand);
    w.engine.restoreScene(saved({ pose: { hub: 'SS', facing: 'right', x: 0.12 }, ball: { x: 0.2, h: 0, ceil: false }, box: how === 'box' ? { x: 0.91 } : null, paper: null }));
    w.run(500);
    const b = w.brain.ballState(), y = w.brain.segs().find(s => s.id === 'floorL').y - 8;
    assert.ok(w.engine.pointerDown(b.x, y));
    for (let k = 1; k <= 8; k++) { w.run(16); w.engine.pointerMove(b.x + 14 * k, y - 10 * k); }
    w.engine.pointerUp();
    if (!until(w, 4000, i => i.clip === 'run')) continue;
    w.run(160);
    if (w.brain.info().clip !== 'run') continue;
    const from = w.brain.info().fx; away(w); checked++;
    assert.ok(until(w, 3000, i => i.clip !== 'run' && i.clip !== 'brake'), `${how}, size ${stand}, seed ${seed}: he comes to a stand`);
    const far = Math.abs(w.brain.info().fx - from) / stand;
    assert.ok(far < 3.5, `${how}, size ${stand}, seed ${seed}: ${far.toFixed(1)} heights further`);
  }
  assert.ok(checked >= 30, `running in enough of them to tell (${checked})`);
});
