import test from 'node:test'; import assert from 'node:assert/strict';
import { ageText, checkLoc, geoErrorText, locText } from '../src/geoloc.ts';
test('stored locations are checked', () => {
  assert.deepEqual(checkLoc({ lat: 35.2, lon: -97.4, acc: 30, t: 1 }), { lat: 35.2, lon: -97.4, acc: 30, t: 1 });
  assert.deepEqual(checkLoc({ lat: 35.2, lon: -97.4, t: 1 }), { lat: 35.2, lon: -97.4, acc: 0, t: 1 });
  assert.equal(checkLoc({ lat: 95, lon: 0, t: 1 }), null); assert.equal(checkLoc({ lat: '35', lon: 0, t: 1 }), null); assert.equal(checkLoc(null), null);
});
test('location and age text', () => {
  assert.equal(locText({ lat: 35.222, lon: -97.444, acc: 30, t: 0 }), '35.22N 97.44W (±30 m)');
  assert.equal(locText({ lat: -33.9, lon: 151.2, acc: 2500, t: 0 }), '33.90S 151.20E (±2.5 km)');
  assert.equal(locText({ lat: 1, lon: 1, acc: 0, t: 0 }), '1.00N 1.00E');
  assert.equal(ageText(0, 20e3), 'just now'); assert.equal(ageText(0, 12 * 60e3), '12 min ago'); assert.equal(ageText(0, 3 * 3600e3), '3 h ago'); assert.equal(ageText(0, 3 * 86400e3), '3 days ago');
  assert.match(geoErrorText(1), /denied/); assert.match(geoErrorText(3), /too long/);
});
