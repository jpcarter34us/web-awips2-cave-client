import test from 'node:test'; import assert from 'node:assert/strict';
import { FIELDS, inUnit, toRows, thetaE, azimuths, type XS } from '../src/xscalc.ts';
const near = (a: number, b: number, e: number) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);
function xs(lon: number[], lat: number[], u: number, v: number): XS {
  const levels = [1000, 850, 700, 500], n = lon.length, fill = (x: number) => new Float32Array(levels.length * n).fill(x);
  const T = fill(0); levels.forEach((p, k) => { for (let i = 0; i < n; i++) T[k * n + i] = 300 * Math.pow(p / 1000, .2854); });
  return { model: 'x', n, levels, length: 1, dx: 1, lon: Float32Array.from(lon), lat: Float32Array.from(lat), ps: new Float32Array(n), f: { T, RH: fill(50), uW: fill(u), vW: fill(v) } };
}
test('west-east section: south wind blows into it, west wind along it', () => {
  const s = xs([-100, -99, -98], [40, 40, 40], 0, 10); near(FIELDS.norm.fn(s)[1], 19.44, .1); near(FIELDS.tang.fn(s)[1], 0, .4);
  const w = xs([-100, -99, -98], [40, 40, 40], 10, 0); near(FIELDS.tang.fn(w)[1], 19.44, .1); near(FIELDS.norm.fn(w)[1], 0, .4);
});
test('south-north section: west wind is out of the page', () => near(FIELDS.norm.fn(xs([-100, -100, -100], [38, 39, 40], 10, 0))[1], -19.44, .1));
test('azimuth of an eastward line', () => near(azimuths(xs([-100, -99], [0, 0], 0, 0))[0], Math.PI / 2, .001));
test('dry adiabatic profile has constant theta', () => { const t = FIELDS.theta.fn(xs([-100, -99], [40, 40], 0, 0)); for (const v of t) near(v, 300, .05); });
test('theta-e of 20C saturated air at 1000 mb is about 335 K', () => near(thetaE(20, 100, 1000), 335, 3));
test('rows interpolate in ln p and leave gaps missing', () => {
  const s = xs([-100, -99], [40, 40], 0, 0), v = new Float32Array(8); s.levels.forEach((p, k) => v.fill(Math.log(p), k * 2, k * 2 + 2)); const r = toRows(s, v, 21, 100, 1050);
  assert.ok(Number.isNaN(r[0])); assert.ok(Number.isNaN(r[40])); for (let i = 0; i < 21; i++) { const p = 100 * Math.pow(10.5, i / 20); if (p >= 500 && p <= 1000) near(r[i * 2], Math.log(p), 1e-4); }
});

const nearF = (a: number, b: number, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);
test('cross-section temperatures in °F', () => {
  const x = { n: 1, levels: [500], f: { T: new Float32Array([273.15]), RH: new Float32Array([100]) } } as unknown as XS;
  const t = inUnit(FIELDS.t, 'F'); assert.equal(t.unit, '°F'); nearF(t.fn(x)[0], 32, 1e-3); nearF(t.min, 104); nearF(t.max, -94); assert.equal(t.step, 10);
  nearF(inUnit(FIELDS.td, 'F').fn(x)[0], 32, .05);
  assert.equal(inUnit(FIELDS.theta, 'F'), FIELDS.theta); assert.equal(inUnit(FIELDS.t, 'C'), FIELDS.t);
});
import { fmtDist, fmtHt, fmtHtFine, snapTop, topChoices, distUnit, htUnit } from '../src/xscalc.ts';
test('cross-section units default to miles and kft', () => { assert.equal(distUnit(null), 'mi'); assert.equal(htUnit(undefined), 'kft'); assert.equal(distUnit('km'), 'km'); assert.equal(htUnit('km'), 'km'); });
test('distance and height formatting', () => {
  assert.equal(fmtDist(160934.4, 'mi'), '100 mi'); assert.equal(fmtDist(100e3, 'km'), '100 km'); assert.equal(fmtDist(185200, 'nm'), '100 nm');
  assert.equal(fmtDist(8400, 'km', true), '8.4 km'); assert.equal(fmtDist(8400, 'km'), '8 km');
  assert.equal(fmtHt(3048, 'kft'), '10 kft'); assert.equal(fmtHt(1524, 'kft'), '5.0 kft'); assert.equal(fmtHt(3048, 'km', true), '3.0 km');
  assert.equal(fmtHtFine(1000, 'kft'), '3281 ft'); assert.equal(fmtHtFine(1000, 'km'), '1000 m');
});
test('radar section top keeps about the same height when the unit changes', () => {
  assert.deepEqual(topChoices('km').map(t => t[1]), ['6 km', '9 km', '12 km', '15 km', '18 km']);
  assert.equal(snapTop(30 * 304.8, 'km'), 9000); assert.equal(snapTop(12000, 'kft'), Math.round(40 * 304.8));
});

test('placeNear prefers the biggest place in range and names the direction', async () => {
  const { placeNear, placeText } = await import('../src/xscalc.ts');
  const P = [{ lon: -97.34, lat: 37.69, name: 'Wichita', st: 'KS', pop: 397000 }, { lon: -97.30, lat: 37.75, name: 'Park City', st: 'KS', pop: 8000 }, { lon: -95.69, lat: 39.05, name: 'Topeka', st: 'KS', pop: 126000 }];
  const a = placeNear(P, -97.30, 37.75, 20e3)!; assert.equal(a.p.name, 'Wichita'); assert.equal(a.dir, 'NNE'); near(a.d, 7540, 100);
  assert.equal(placeNear(P, -97.30, 37.75, 3e3)!.p.name, 'Park City');
  assert.equal(placeNear(P, -100, 35, 40e3), null);
  assert.equal(placeText(placeNear(P, -97.34, 37.69, 10e3)!, 'mi'), 'Wichita, KS');
  assert.match(placeText(a, 'mi'), /^5(\.\d)? mi NNE of Wichita, KS$/);
});
