import test from 'node:test';
import assert from 'node:assert/strict';
import { LINE_STYLES, isLineStyle, linePattern, vcpDetail, vcpLabel } from '../src/linestyle.ts';

test('default keeps the product pattern, solid has none', () => {
  assert.deepEqual(linePattern('default', 1.2, 2, [12, 12]), [12, 12]);
  assert.deepEqual(linePattern('solid', 3, 2, [12, 12]), []);
});
test('patterns scale with device pixels and thick lines', () => {
  assert.deepEqual(linePattern('dashed', 1.2, 1), [6, 4]);
  assert.deepEqual(linePattern('dashed', 1.2, 2), [12, 8]);
  assert.deepEqual(linePattern('dashed', 2.8, 1), [12, 8]);
});
test('every pattern has on/off pairs and fits the shader', () => {
  for (const [k, , p] of LINE_STYLES) { assert.equal(p.length % 2, 0, k); assert.ok(p.length <= 8, k); assert.ok(isLineStyle(k)); }
  assert.equal(isLineStyle('wiggly'), false);
});
test('VCP labels name the mode', () => {
  assert.equal(vcpLabel(212), 'VCP212 Precip');
  assert.equal(vcpLabel(35), 'VCP35 Clear Air');
  assert.equal(vcpLabel(90), 'VCP90');
  assert.equal(vcpLabel(0), '');
  assert.equal(vcpLabel(undefined), '');
  assert.match(vcpDetail(215), /^VCP 215: Precip mode/);
});
