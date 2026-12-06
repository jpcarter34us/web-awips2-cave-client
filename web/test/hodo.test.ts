import test from 'node:test'; import assert from 'node:assert/strict';
import { hodoFit, hodoZoom, nearestPt, ringStep, windDir, windText } from '../src/hodocalc.ts';
const near = (a: number, b: number, e: number) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);
test('fit is centred on calm and at least 40 kt wide', () => { assert.deepEqual(hodoFit(10), { cu: 0, cv: 0, r: 44 }); near(hodoFit(80).r, 88, 1e-9); });
test('zooming keeps the wind under the cursor in place', () => {
  const h = hodoFit(50), z = hodoZoom(h, 20, 10, .4, .2, 2); near(z.r, h.r / 2, 1e-9);
  near(z.cu + .4 * z.r, 20, 1e-9); near(z.cv + .2 * z.r, 10, 1e-9);
  assert.equal(hodoZoom(h, 0, 0, 0, 0, 1e6).r, 5); assert.equal(hodoZoom(h, 0, 0, 0, 0, 1e-6).r, 250);
});
test('nearest trace point, ring steps and wind text', () => {
  assert.equal(nearestPt([[0, 0, 0], [10, 10, 1000], [30, 10, 3000]], 28, 12), 2); assert.equal(nearestPt([], 0, 0), -1);
  assert.equal(ringStep(100), 20); assert.equal(ringStep(15), 5);
  near(windDir(0, -10), 0, 1e-9); near(windDir(-10, 0), 90, 1e-9); assert.equal(windText(10, 0), '270° 10 kt'); assert.equal(windText(0, 0), 'calm');
});
