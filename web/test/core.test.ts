import test from 'node:test'; import assert from 'node:assert/strict';
import { lcc, geos, azimuthal, polar, mercator, latlon, distAz, dest, fromCrs } from '../src/proj.ts';
import { contours, gridIJ, gridLL, pip } from '../src/geom.ts';
const near = (a: number, b: number, e: number) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);
const P = { semi_major: 6371229, central_meridian: -95, latitude_of_origin: 25, scale_factor: 1 };
// Reference corners are lat/lon values EDEX itself returned for these grids.
test('GFS20 corners match EDEX', () => {
  const g = { crs: { name: 'Lambert_Conformal_Conic_1SP', params: P, a: 6378137, rf: 298 }, nx: 369, ny: 257, extent: [-4236265.809415473, -842857.073517565, 3260937.815584529, 4378772.551482437] as [number, number, number, number] };
  let p = gridLL(g, 0, 0); near(p[0], -152.85529, .001); near(p[1], 54.53558, .001);
  p = gridLL(g, 368, 256); near(p[0], -65.09168, .001); near(p[1], 14.334731, .001);
  const ij = gridIJ(g, -152.85529, 54.53558); near(ij[0], 0, .01); near(ij[1], 0, .01);
});
test('HRRR corners match EDEX', () => {
  const g = { crs: { name: 'Lambert_Conformal_Conic_1SP', params: P, a: 0, rf: 0 }, nx: 2145, ny: 1377, extent: [-2764486.8253743495, -265060.5412884901, 2683176.109625651, 3232110.4897115133] as [number, number, number, number] };
  let p = gridLL(g, 0, 0); near(p[0], -130.10338, .001); near(p[1], 49.939598, .001);
  p = gridLL(g, 2144, 1376); near(p[0], -69.20839, .001); near(p[1], 20.331814, .001);
});
test('GOES-19 CONUS corner matches EDEX', () => {
  const c = { name: 'Geostationary', params: { semi_minor: 6356752.31414, central_meridian: -75, orbital_height: 35786023 }, a: 6378137, rf: 298.257223563 };
  const g = { crs: c, nx: 2500, ny: 1500, extent: [-3627271.2950717076, 1583173.6591749433, 1382771.930165457, 4589199.5943172425] as [number, number, number, number] };
  const p = gridLL(g, 2499, 1499); near(p[0], -61.909695, .01); near(p[1], 14.638473, .01);
});
test('round trips', () => {
  for (const p of [lcc(-97, 38), lcc(-100, 40, 33, 45), geos(-75, 35786023), azimuthal('st', -97, 35), azimuthal('ae', -97, 35), polar(-105, 60), mercator(-100, 20), latlon(-100, 6371229)])
    for (const [lo, la] of [[-97.4, 35.2], [-70, 44], [-120, 47]]) { const a = p.inv(...p.fwd(lo, la)); near(a[0], lo, 1e-6); near(a[1], la, 1e-6); }
});
test('great circle', () => { const d = dest(-97, 35, 63, 123456), r = distAz(-97, 35, ...d); near(r[0], 123456, .5); near(r[1], 63, 1e-4); });
test('contours close and join', () => {
  const n = 41, g = new Float32Array(n * n); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) g[j * n + i] = Math.hypot(i - 20, j - 20);
  const c = contours(g, n, n, [10.5]); assert.equal(c.length, 1); const p = c[0].pts;
  near(p[0], p[p.length - 2], 1e-5); near(p[1], p[p.length - 1], 1e-5);
  for (let i = 0; i < p.length; i += 2) near(Math.hypot(p[i] - 20, p[i + 1] - 20), 10.5, .02);
});
test('contours skip missing data', () => { const g = new Float32Array([0, 1, NaN, 0, 1, 1, 0, 1, 1]); assert.equal(contours(g, 3, 3, [.5]).length, 1); });
test('unknown projection is an error', () => assert.throws(() => fromCrs({ name: 'Bonne', params: {}, a: 1, rf: 1 })));
test('pip', () => assert.ok(pip(.5, .5, [[0, 0], [1, 0], [1, 1], [0, 1]]) && !pip(2, 2, [[0, 0], [1, 0], [1, 1], [0, 1]])));
test('RRFS polar stereographic corners match EDEX', () => {
  const g = { crs: { name: 'Stereographic_North_Pole', params: { semi_major: 6371229, central_meridian: -112, Standard_Parallel_1: 60, scale_factor: 1 }, a: 0, rf: 0 }, nx: 23, ny: 25, extent: [1355929.7500178963, -6166383.449168081, 1654929.7500178963, -5841383.449168081] as [number, number, number, number] };
  let p = gridLL(g, 0, 0); near(p[0], -98.88527, .001); near(p[1], 36.407745, .001); p = gridLL(g, 22, 24); near(p[0], -97.01828, .001); near(p[1], 33.58595, .001);
});

test('text products: ages and find-in-text pieces', async () => {
  const { ageOf, splitMatches } = await import('../src/textcalc.ts');
  const now = Date.UTC(2026, 11, 20, 21, 0);
  assert.equal(ageOf(now - 20e3, now), 'just now'); assert.equal(ageOf(now - 17 * 60e3, now), '17 min ago'); assert.equal(ageOf(now - 5 * 3600e3, now), '5 h ago'); assert.equal(ageOf(now - 4 * 86400e3, now), '4 d ago'); assert.equal(ageOf(null, now), '');
  assert.deepEqual(splitMatches('Heavy snow, SNOW and snowfall', 'snow'), ['Heavy ', 'snow', ', ', 'SNOW', ' and ', 'snow', 'fall']);
  assert.deepEqual(splitMatches('abc', ''), ['abc']); assert.deepEqual(splitMatches('abc', 'x'), ['abc']);
});
