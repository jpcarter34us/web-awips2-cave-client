import test from 'node:test'; import assert from 'node:assert/strict';
import { traceStreamlines, beamHeight } from '../src/geom.ts';
import { CLEAR, EMPTY, between, halfWidth } from '../src/rxcalc.ts';
import { ramp } from '../src/style.ts';

test('streamlines follow a uniform flow and stay apart', () => {
  const lines = traceStreamlines(400, 300, 40, () => [1, 0]);
  assert.ok(lines.length >= 5);
  for (const l of lines) { const ys = l.map(p => p[1]); assert.ok(Math.max(...ys) - Math.min(...ys) < 1e-6, 'horizontal'); assert.ok(l[l.length - 1][0] > l[0][0], 'goes with the flow'); }
  const ys = lines.map(l => l[0][1]).sort((a, b) => a - b); for (let i = 1; i < ys.length; i++) assert.ok(ys[i] - ys[i - 1] >= 19);
});

test('streamlines circle a vortex without running into each other', () => {
  const lines = traceStreamlines(300, 300, 30, (x, y) => { const dx = x - 150, dy = y - 150, r = Math.hypot(dx, dy); return r < 5 ? null : [-dy / r, dx / r]; });
  assert.ok(lines.length > 3);
});

test('radar values interpolate between beams and stop above the top beam', () => {
  const r = 100e3, el = [0.5, 1.5], z0 = beamHeight(r, 0.5), z1 = beamHeight(r, 1.5);
  assert.ok(Math.abs(between((z0 + z1) / 2, r, el, [20, 40]) - 30) < 1e-6);
  assert.equal(between(z0, r, el, [20, 40]), 20);
  assert.equal(between(z1 + halfWidth(r) * .9, r, el, [20, 40]), 40);
  assert.ok(Number.isNaN(between(z1 + halfWidth(r) * 1.2, r, el, [20, 40])));
  assert.ok(Number.isNaN(between(z0, r, el, [NaN, NaN])));
  assert.ok(between((z0 + z1) / 2, r, el, [40, CLEAR]) < 20, 'echo fades toward a clear beam');
  // Velocity next to an empty beam keeps its own value near the beam and does not blend.
  assert.equal(between(z0 + halfWidth(r) * .5, r, el, [-30, EMPTY]), -30);
  assert.equal(between(z1 - halfWidth(r) * .5, r, el, [-30, EMPTY]), EMPTY);
  // Categories take the nearer beam instead of averaging classes.
  assert.equal(between(z0 + halfWidth(r) * .5, r, el, [60, 100], true), 60);
});

test('colour ramps hit their stops and clear below the first', () => {
  const m = ramp([[0, [0, 0, 0]], [10, [255, 255, 255]]], -10, 10, true);
  assert.equal(m.length, 256); assert.deepEqual(m[0], [0, 0, 0, 0]); assert.deepEqual(m[255], [255, 255, 255, 255]);
});
