import test from 'node:test'; import assert from 'node:assert/strict';
import { codeHeight, checkView, stdKm, VIEW_DEFAULT } from '../src/plotcalc.ts';

test('upper air heights are coded like the chart', () => {
  assert.equal(codeHeight(850, 1557), '557');
  assert.equal(codeHeight(700, 3012), '012');
  assert.equal(codeHeight(500, 5690), '569');
  assert.equal(codeHeight(250, 10460), '046');
  assert.equal(codeHeight(200, 11850), '185');
});

test('skew-T view keeps sane limits', () => {
  assert.deepEqual(checkView({}), VIEW_DEFAULT);
  assert.deepEqual(checkView({ tmin: 30, tmax: 35 }), { ...VIEW_DEFAULT, tmin: 30, tmax: 50 });
  assert.deepEqual(checkView({ pb: 1000, pt: 950 }), { ...VIEW_DEFAULT, pb: 1000, pt: 850 });
  assert.equal(checkView({ tmin: NaN }).tmin, VIEW_DEFAULT.tmin);
});

test('standard atmosphere heights', () => {
  assert.ok(Math.abs(stdKm(500) - 5.57) < .03); assert.ok(Math.abs(stdKm(100) - 16.18) < .05);
});
