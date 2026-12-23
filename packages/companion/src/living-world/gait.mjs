// How he runs (F336, 12-21; the owner 11-17 of 小牛马's chase and again of ours: 「真的猫会比如有十米全是一个姿势……跳吗」). A stretch
// of road is never one pose at one speed: he bursts away with short strides, opens up as he gains speed, and gathers himself
// before he springs or brakes. A cat goes faster by covering more ground a stride, at nearly the same beat (cats on a
// treadmill, 1977: doi 10.1016/S0091-6773(77)92279-9), so the length does most of the work here too. The beat is let vary
// more than theirs: kept even, the strides still read as one after another the same (two blind viewings, 12-21), so he
// scrabbles away on quick little steps, his back level, and hangs longer in the long ones, bent and stretched all the way.
//
// Counted in half strides: 0 = the fore paws land and he gathers over them, 1 = the hind paws land, push, and he reaches
// out. Pure functions: lengths in his heights, speeds in heights a second, times in ms. The clip says which drawings make up
// each half (weave-joins.mjs): halves[h] = { stance: [from, to), air: [from, to), go: the canvas px his planted paws pass
// under him to the next drawing, deep: the drawings furthest out or furthest in, furthest first }.
export const GAIT = {
  top: 8, topSpread: 0.08,      // his fastest, and how much it differs from run to run
  burst: 1.5, ease: 1.6,        // speed gained a half stride setting out, and given up coming in
  end: { pounce: 4.6, skid: 5.6, down: 2.6 },   // the speed he springs at, brakes from, and sinks into his crouch at
  beat: [100, 152],             // ms a half stride takes setting out and flat out
  pulse: 0.17, pulseStep: 1.05, // on a long run he surges and eases: how much, and how far along that wave a half stride is
  open: [0.4, 1.1],             // a half stride's length with the shortest and the fullest drawings
  stretch: 1.25,                // a planned half stride is lengthened at most this much to come out right
  brake: 300,                   // ms his paws skid for
};
const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), lerp = (a, b, u) => a + (b - a) * u;
export const beatMs = v => lerp(GAIT.beat[0], GAIT.beat[1], clamp((v - 2) / (GAIT.top - 2), 0, 1));
/** how far he skids when he brakes at v: evenly down to a stand */
export const skidLen = v => v * GAIT.brake / 2000;

/**
 * The half strides over D heights: from speed v, starting with half `half`, leaving by `out`: 'pounce' or 'down' (at the end
 * of a gather, half 0) or 'skid' (as the fore paws land, after a half 1; the skid's own length is part of D). `at` = how many
 * half strides this run has behind it, `top` and `phase` = this run's own. `slack` = [how much less, how much more] than D
 * will do: he takes the whole strides that come out most natural, and is a little nearer or further when he springs.
 */
export function planRun({ D, v, half, out, top = GAIT.top, phase = 0, at = 0, slack = [0, 0] }) {
  const vEnd = GAIT.end[out], last = out === 'skid' ? 1 : 0; let best = null;
  for (let n = 1; n <= 90; n++) {
    if ((half + n - 1) % 2 !== last) continue;
    const speeds = []; let sum = 0;
    for (let j = 0; j < n; j++) {
      const s = Math.min(v + GAIT.burst * (j + 0.5), vEnd + GAIT.ease * (n - 1 - j), top * (1 + GAIT.pulse * Math.sin((at + j) * GAIT.pulseStep + phase)));
      speeds.push(s); sum += s * beatMs(s) / 1000;
    }
    const want = Math.max(0.02, D - (out === 'skid' ? skidLen(speeds[n - 1]) : 0)), road = Math.max(0.02, clamp(sum, want + slack[0], want + slack[1]));
    const off = Math.abs(Math.log(road / sum)) + 0.1 * Math.abs(road - want);
    if (!best || off < best.off) best = { n, off, f: Math.min(road / sum, GAIT.stretch), speeds };
    if (sum > 1.6 * (want + slack[1])) break;
  }
  return { n: best.n, f: best.f, halves: best.speeds.map(s => ({ v: s, ms: beatMs(s), len: s * beatMs(s) / 1000 * best.f })) };
}
/** the half stride `len` that completes a third stride like the two before it, made shorter or longer (halves: those run so far) */
export function unlike(halves, len) {
  const n = halves.length; if (n < 5 || halves[n - 1].half !== 0) return len;
  const l = halves.map(h => h.len), a = l[n - 5] + l[n - 4], b = l[n - 3] + l[n - 2], c = l[n - 1] + len, near = (x, y) => Math.abs(Math.log(x / y)) < 0.08;
  return near(a, b) && near(b, c) ? len * (c > b ? 1.2 : 0.8) : len;
}
/** how long such a run takes, ms, up to the moment he springs or his paws start to skid */
export const runTime = q => planRun(q).halves.reduce((t, h) => t + h.ms, 0);

/**
 * The drawings of one half stride of `len` heights in `ms`, his speed going from v0 to v1 over it. A short one leaves out the
 * drawings furthest out (or in); while his paws are down each drawing lasts as long as the ground takes to pass under
 * them, and the rest of the time he is in the air. H = canvas px of his height; from = the first drawing to use.
 */
export function halfSteps(H, { stance, air, go, deep }, { len, ms, v0, v1 }, from = 0) {
  const full = clamp((len - GAIT.open[0]) / (GAIT.open[1] - GAIT.open[0]), 0, 1), left = new Set(deep.slice(0, Math.round((1 - full) * deep.length)));
  const pick = ([a, b]) => Array.from({ length: b - a }, (_, k) => a + k).filter(i => i >= from && !left.has(i));
  const down = pick(stance), up = pick(air), ground = down.map(i => go[i - stance[0]]), sum = ground.reduce((a, b) => a + b, 0);
  const on = !up.length ? ms : !down.length ? 0 : clamp(sum / H / Math.max(len, 1e-3) * ms, 0.4 * ms, 0.66 * ms);
  const steps = [...down.map((i, k) => ({ i, ms: on * ground[k] / sum, air: 0 })), ...up.map((i, k) => ({ i, ms: (ms - on) / up.length, air: (k + 1) / up.length }))];
  let t = 0; const at = u => (v0 * u + (v1 - v0) * u * u / 2) / ((v0 + v1) / 2);   // the share of len behind him at u of its time
  for (const s of steps) { const a = at(t / ms); t += s.ms; s.go = len * (at(t / ms) - a); }
  return steps;
}
/** the skid's drawings: `down` of them while his paws slide `len` heights to a stand, the others where he ends */
export function skidSteps(n, down, len, ms) {
  const x = k => { const u = clamp(k / down, 0, 1); return len * u * (2 - u); };
  return Array.from({ length: n }, (_, i) => ({ i, ms: i < down ? GAIT.brake / down : ms, go: x(i + 1) - x(i), air: 0 }));
}
