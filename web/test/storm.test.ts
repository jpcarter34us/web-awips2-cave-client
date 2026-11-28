import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dest } from '../src/proj.ts';
import { NM, compass, heading, pastTrack, stormPath, townsAhead, type Storm } from '../src/stormcalc.ts';

const R: [number, number] = [-82.4, 27.7];
const storm = (o: Partial<Storm> = {}): Storm => ({ id: 'A1', az: 90, rng: 10, dir: 270, spd: 30, fc: [], err: 1, errMean: 1, ...o });
const at = (az: number, nm: number, from = dest(R[0], R[1], 90, 10 * NM)) => dest(from[0], from[1], az, nm * NM);

test('STI motion is the direction the storm comes from', () => {
  assert.equal(heading(storm()), 90);
  assert.equal(heading(storm({ dir: null })), null);
  assert.equal(compass(250), 'WSW'); assert.equal(compass(359), 'N');
});

test('path uses RPG forecasts, then extrapolates the motion to an hour', () => {
  const p = stormPath(storm({ fc: [[15, 90, 17.5]] }), ...R);
  assert.deepEqual(p.map(x => [x.min, x.ex]), [[0, false], [15, false], [30, true], [45, true], [60, true]]);
  // 30 kt for 15 minutes past the forecast point is 7.5 nm further east.
  const [, , a] = p, k = Math.cos(R[1] * Math.PI / 180) * 60;
  assert.ok(Math.abs((a.ll[0] - p[1].ll[0]) * k - 7.5) < .05);
  assert.equal(stormPath(storm({ spd: null, dir: null }), ...R).length, 1);
});

test('towns in the corridor get arrival times; others are left out', () => {
  const p = stormPath(storm(), ...R);
  const town = (name: string, ll: [number, number]) => ({ name, st: 'FL', lon: ll[0], lat: ll[1], lev: 1 });
  const hits = townsAhead(p, [town('OnTrack', at(90, 5)), town('RightSide', at(110, 12)), town('FarNorth', at(0, 20)), town('Behind', at(270, 8)), town('Beyond', at(90, 40))]);
  assert.deepEqual(hits.map(h => h.town.name), ['OnTrack', 'RightSide']);
  assert.ok(Math.abs(hits[0].min - 10) < .3, 'five nm at 30 kt is ten minutes');
  assert.ok(hits[1].cross > 0, 'south of an eastbound storm is to its right');
});

test('past track collects the same storm from earlier volumes', () => {
  const vols = [{ t: 0, storms: [storm({ rng: 6 })] }, { t: 300e3, storms: [storm({ rng: 8 }), storm({ id: 'B2' })] }, { t: 600e3, storms: [storm()] }];
  assert.equal(pastTrack(vols, 600e3, 'A1', ...R).length, 2);
  assert.equal(pastTrack(vols, 600e3, 'B2', ...R).length, 1);
});
