// What he leaves lying about (the owner 12-22, alpha.46 on his desktop: 「就是这张纸散落在这里有点碍事了」: he had walked off and
// his sheet lay over the window behind for good). While he is by it, or means to come back to it, a thing of his lies
// where it is; once he has gone it goes too. The ball lasts longer: you can still pick it up and throw it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saved, until, world } from './living-world-fixture.mjs';

const settledAt = (x, extra = {}, options) => {
  const w = world(options);
  w.brain.S.planeHigh = 0;
  w.engine.restoreScene(saved({ pose: { hub: 'FS', facing: 'right', x }, ball: null, paper: null, ...extra }));
  w.run(1500);
  return w;
};
/** how far (his heights) he is from the span x0..x1 on the floor; off the floor he is not by it at all */
const gap = (w, x0, x1) => { const { cat, S } = w.brain; return cat.seg !== 'floorL' ? Infinity : Math.max(0, x0 - cat.fx, cat.fx - x1) / S.size; };
const FAR = 1.5;

test('his sheet: he studies it, gets up and walks off; it is gone within a few seconds, and out of the kept scene', () => {
  for (const seed of [1, 2, 3, 4]) {
    const w = settledAt(0.2, {}, { seed });
    w.engine.give('draft');
    assert.ok(until(w, 15000, i => i.draft), 'he studies it');
    assert.ok(until(w, 20000, i => !i.draft), 'and is done');
    assert.ok(w.brain.info().sheet, 'it lies by him while he sits there');
    w.brain.walkTo(w.engine.view.W * 0.75);
    assert.ok(until(w, 20000, () => { const s = w.brain.info().sheet; return !s || gap(w, ...s) > FAR; }), 'he walks off');
    w.run(4000);
    assert.equal(w.brain.info().sheet, null, `seed ${seed}: the sheet is not left on the desktop`);
    assert.equal(w.engine.snapshot().paper, null, 'nor kept in the scene');
  }
});

test('a scene kept by an earlier version with his sheet far off: it goes soon after it opens', () => {
  const w = settledAt(0.2, { paper: { x: 0.7, side: 1, key: 'here' } });
  w.run(4000);
  assert.equal(w.brain.info().sheet, null);
});

test('called away from his sheet half-way: it waits for him, and he comes back and studies it', () => {
  for (const seed of [1, 2, 3, 4]) {
    const w = settledAt(0.2, {}, { seed });
    w.engine.give('draft');
    assert.ok(until(w, 15000, i => i.draft));
    w.run(900);
    w.engine.give('ball');
    assert.ok(until(w, 5000, i => !i.draft), 'off after the ball');
    const drafts = w.brain.motion().drafts.length;
    assert.ok(until(w, 60000, i => { if (w.brain.motion().drafts.length === drafts) assert.ok(i.sheet, `seed ${seed}: it lies there while it waits`); return w.brain.motion().drafts.length > drafts; }), 'and back to it');
  }
});

test('the plane he caught: he walks off and it goes too', () => {
  const w = settledAt(0.3);
  w.engine.give('plane');
  assert.ok(until(w, 30000, i => i.plane && i.plane.phase === 'caught' && !i.play), 'caught, and done with');
  w.brain.walkTo(w.brain.info().plane.x < w.engine.view.W / 2 ? w.engine.view.W * 0.85 : w.engine.view.W * 0.1);
  assert.ok(until(w, 20000, i => !i.plane || gap(w, i.plane.x, i.plane.x) > FAR), 'he walks off');
  w.run(4000);
  assert.equal(w.brain.info().plane, null);
});

test('the ball: still there to throw a minute after he has gone, not for good; picked up, it starts anew', () => {
  const w = settledAt(0.2, { ball: { x: 0.8, h: 0, ceil: false } });
  w.brain.setBehavior(false);
  w.run(60000);
  assert.ok(w.brain.info().ball, 'a minute on it is there');
  const { x } = w.brain.info().ball, y = w.brain.V.H - 8;
  assert.equal(w.engine.pointerDown(x, y), 'ball');
  w.run(200); w.engine.pointerUp();
  const back = w.brain.motion().pounces.length;
  until(w, 40000, i => i.ball && !i.ball.v && !i.ball.air && !i.play && w.brain.motion().pounces.length > back);
  w.brain.walkTo(w.engine.view.W * 0.1);
  w.run(70000);
  assert.ok(w.brain.info().ball, 'a minute after that play it is still there');
  w.run(90000);
  assert.equal(w.brain.info().ball, null, 'then it goes');
});

test('his own life for ten minutes with a toy now and then: nothing of his lies about without him', () => {
  let sheets = 0, planes = 0;
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const w = settledAt(0.4, {}, { seed });
    const since = { sheet: null, plane: null };
    for (let k = 0; k < 20; k++) {
      if (k % 4 === 1) w.engine.give(['plane', 'draft', 'ball'][(k >> 2) % 3]);
      if (k % 5 === 2) w.brain.draftNext(true);
      w.run(30000, () => {
        const i = w.brain.info(), waits = w.engine.snapshot().activity.kind === 'draft';
        const idle = i.plane && !i.gift && !(i.play || '').startsWith('plane') && ['rest', 'caught'].includes(i.plane.phase);
        const left = { sheet: i.sheet && !waits && gap(w, ...i.sheet) > FAR, plane: idle && gap(w, i.plane.x, i.plane.x) > FAR };
        for (const key of ['sheet', 'plane']) {
          if (!left[key]) { since[key] = null; continue; }
          if (since[key] == null) { since[key] = w.now(); if (key === 'sheet') sheets++; else planes++; }
          assert.ok(w.now() - since[key] < 4000, `seed ${seed} at ${w.now()}: his ${key} lies there without him (${JSON.stringify(i)})`);
        }
      });
    }
  }
  assert.ok(sheets >= 6 && planes >= 3, `he did leave some (${sheets} sheets, ${planes} planes)`);
});
