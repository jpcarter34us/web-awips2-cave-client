import test from 'node:test'; import assert from 'node:assert/strict';
import { parcel, analyze, lcl, moistStep, mixr, type Lev } from '../src/thermo.ts';
const near = (a: number, b: number, e: number) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);
// Weisman-Klemp style profile: warm and moist, with quarter-circle-ish shear.
function wk(): Lev[] {
  const o: Lev[] = []; let p = 1000; const ztr = 12000, thtr = 343, Ttr = 213;
  for (let z = 0; z <= 16000; z += 250) {
    const th = z <= ztr ? 300 + (thtr - 300) * Math.pow(z / ztr, 1.25) : thtr * Math.exp(9.81 / (1005 * Ttr) * (z - ztr));
    if (z) { const T = th * Math.pow(p / 1000, .2854); p *= Math.exp(-250 * 9.81 / (287 * T)); }
    const T = th * Math.pow(p / 1000, .2854) - 273.15, rh = z <= ztr ? 1 - .75 * Math.pow(z / ztr, 1.25) : .25;
    const e = Math.max(.001, rh * 6.112 * Math.exp(17.67 * T / (T + 243.5))), q = Math.min(.622 * e / (p - e), .014), e2 = q * p / (.622 + q), l = Math.log(e2 / 6.112);
    o.push({ p, z, t: T, td: 243.5 * l / (17.67 - l), u: 60 * Math.min(1, z / 6000), v: 0 });
  }
  return o;
}
test('Bolton LCL', () => { const c = lcl(30, 20, 1000); near(c.t, 17.8, .4); near(c.p, 866, 8); });
test('moist adiabat: 20C at 1000 mb cools to about -8C at 500 mb', () => near(moistStep(20, 1000, 500), -8, 1.2));
test('saturation mixing ratio', () => near(mixr(20, 1000) * 1000, 14.9, .2));
test('Weisman-Klemp q=14 CAPE is near 2200 J/kg', () => { const L = wk(), a = analyze(L); near(a.sb.cape, 2200, 450); assert.ok(a.sb.lfc! < a.sb.lcl.p + 5 && a.sb.el! < 250); assert.ok(a.sb.cin <= 0); });
test('unidirectional shear: magnitude and Bunkers deviation', () => { const a = analyze(wk()); near(a.shr6!, 60, .5); near(a.rm![1], -14.58, .2); near(a.lm![1], 14.58, .2); assert.ok(a.srh3! > 0); });
test('cold stable sounding has no CAPE', () => {
  const L: Lev[] = [[1000, 100, -5, -8], [850, 1450, 0, -10], [700, 2950, -8, -20], [500, 5500, -25, -40], [300, 9000, -48, -60], [150, 13300, -55, -75]].map(([p, z, t, td]) => ({ p, z, t, td, u: 0, v: 0 }));
  assert.equal(parcel(L, 1000, -5, -8).cape, 0); assert.equal(analyze(L).fzl, null);
});
test('missing wind and dewpoint do not throw', () => { const L = wk().map(l => ({ ...l, u: null, v: null, td: l.z > 5000 ? null : l.td })); const a = analyze(L); assert.equal(a.shr6, null); assert.ok(a.pw > 0); });
import { srhFor, thetaE, theta, wetBulb, thetaW } from '../src/thermo.ts';
test('SRH for a set storm motion matches the Bunkers SRH at the Bunkers motion', () => { const L = wk(), a = analyze(L); near(srhFor(L, a.rm!, 3000)!, a.srh3!, 1e-6); near(srhFor(L, a.rm!, 1000)!, a.srh1!, 1e-6); });
test('wet-bulb lies between dewpoint and temperature; theta-E exceeds theta', () => {
  const tw = wetBulb(30, 20, 1000); assert.ok(tw > 20 && tw < 30); near(wetBulb(15, 15, 900), 15, .05);
  assert.ok(thetaE(30, 20, 1000) > theta(30, 1000) + 40); near(thetaW(20, 1000), 20, 1e-9); assert.ok(thetaW(-10, 600) > 10);
});
