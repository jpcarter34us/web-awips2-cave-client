import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloudText, cloudTop, nearestPoint, profileAt, type CloudTile, type Lvl } from '../src/cloudcalc.ts';

// Standard-ish atmosphere: 288 K at sea level, 6.5 K/km to an 11 km tropopause at 216.5 K, isothermal above.
const P = [1000, 900, 800, 700, 600, 500, 400, 300, 250, 200, 150, 100];
const Z = [110, 990, 1950, 3010, 4200, 5570, 7180, 9160, 10360, 11780, 13610, 16180];
const T = Z.map(z => z <= 11000 ? 288 - 6.5 * z / 1000 : 216.5);
const prof: Lvl[] = P.map((p, i) => ({ p, t: T[i], z: Z[i] }));

test('cloud top where the profile reaches the brightness temperature', () => {
  const c = cloudTop(prof, 250); assert.equal(c?.kind, 'cloud');
  if (c?.kind === 'cloud') { assert.ok(Math.abs(c.z - (288 - 250) / 6.5 * 1000) < 120, String(c.z)); assert.ok(c.p < 500 && c.p > 400); }
  assert.equal(cloudTop(prof, 287.5)?.kind, 'surface');
  const o = cloudTop(prof, 205); assert.equal(o?.kind, 'above'); if (o?.kind === 'above') assert.equal(o.p, 200);
});
test('a low cloud under an inversion takes the first crossing above the ground', () => {
  const inv: Lvl[] = [{ p: 1000, t: 274, z: 110 }, { p: 950, t: 268, z: 520 }, { p: 900, t: 275, z: 990 }, { p: 800, t: 268, z: 1950 }, { p: 500, t: 245, z: 5570 }, { p: 250, t: 220, z: 10360 }, { p: 150, t: 216, z: 13610 }];
  const c = cloudTop(inv, 268.5); assert.equal(c?.kind, 'cloud'); if (c?.kind === 'cloud') assert.ok(c.z < 990, String(c.z));
});
test('tile point lookup drops levels below the ground', () => {
  const tl: CloudTile = { model: 'RAP13', ref: 0, fcst: 7200, lat: [39, 39, 40], lon: [-105, -104, -105], ps: [820, 1010, null], p: P, t: P.map((_, k) => [T[k], T[k], null]), z: P.map((_, k) => [Z[k], Z[k], Z[k]]) };
  assert.equal(nearestPoint(tl, -104.9, 39.1), 0);
  assert.equal(profileAt(tl, 0)[0].p, 800); assert.equal(profileAt(tl, 1)[0].p, 1000); assert.equal(profileAt(tl, 2).length, 0);
  assert.match(cloudText(cloudTop(prof, 230), 'RAP13 F02'), /^cloud top ~\d+ kft \/ \d+ mb \(RAP13 F02\)$/);
});
