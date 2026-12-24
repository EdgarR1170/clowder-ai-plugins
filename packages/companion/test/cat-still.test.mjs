import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CatStill } from '../src/cat-still.mjs';

function clock() {
  let id = 0;
  const timers = new Map();
  return {
    setTimer: (callback, delay) => { timers.set(++id, { callback, delay }); return id; },
    clearTimer: key => timers.delete(key),
    get waiting() { return [...timers.values()].map(timer => timer.delay); },
    run() { for (const [key, timer] of [...timers]) { timers.delete(key); timer.callback(); } },
  };
}
function fixture() {
  const time = clock();
  const element = { dataset: {} };
  const seen = [];
  return { time, element, seen, still: new CatStill(element, { ...time, changed: cat => seen.push(cat) }) };
}

test('nothing is drawn while his window opens, and nothing once he is on screen', () => {
  const f = fixture();
  assert.equal(f.element.dataset.cat, 'waiting');
  f.still.setSkin('xianxian-codex');
  f.still.setSkin('xianxian-codex');
  assert.deepEqual(f.time.waiting, [8_000], 'repeated replies do not restart the wait');
  f.still.setSkin('xianxian-living');
  assert.equal(f.element.dataset.cat, 'living');
  assert.deepEqual(f.time.waiting, [], 'no stand-in can appear beside him later');
});

test('a body that never appears, or no reply at all, ends in a still of him until he comes', () => {
  const f = fixture();
  f.time.run();
  assert.equal(f.element.dataset.cat, 'still');
  f.still.setSkin(undefined);
  f.still.setSkin('yarn-ball');
  assert.equal(f.element.dataset.cat, 'still', 'an old saved look is only his absence');
  assert.deepEqual(f.time.waiting, []);
  f.still.setSkin('xianxian-living');
  assert.equal(f.element.dataset.cat, 'living');
  f.still.setSkin('xianxian-codex');
  assert.equal(f.element.dataset.cat, 'waiting', 'gone again: wait before standing in');
  assert.deepEqual(f.seen, ['waiting', 'still', 'living', 'waiting']);
  f.still.close();
  assert.deepEqual(f.time.waiting, []);
});
