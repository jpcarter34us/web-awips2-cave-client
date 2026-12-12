import test from 'node:test'; import assert from 'node:assert/strict';
import { FIELD_INFO, alphaOf, beamInfo, beamTo, clipLines, codeAt, codeValue, groundAt, gridProj, homeOrbit, invert, mul, neighbours, pick, rayAt, rayBox, rayZ, section, toScreen, valueCode, viewProj, KE, type Vol, type VolHeader } from '../src/r3dcalc.ts';
const near = (a: number, b: number, e: number) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);
const hdr = (o: Partial<VolHeader> = {}): VolHeader => ({ field: 'REF', name: 'Reflectivity', unit: 'dBZ', lo: -32, step: .5, lat: 35, lon: -97, km: 100, n: 10, nz: 10, ztop: 10000, radars: [], ...o });
/** A 10 x 10 x 10 grid over 100 km and 10 km: one 50 dBZ cell column at i=5, j=5 from 3 to 6 km, the rest "no echo". */
function vol(): Vol {
  const h = hdr(), q = new Uint8Array(1000).fill(1);
  for (let k = 3; k < 6; k++) q[(k * 10 + 5) * 10 + 5] = valueCode(h, 50);
  return { h, q };
}

test('value codes round trip, and 0/1 carry no value', () => {
  const h = hdr(); near(codeValue(h, valueCode(h, 47.5)), 47.5, 1e-9); assert.ok(Number.isNaN(codeValue(h, 1))); assert.ok(Number.isNaN(codeValue(h, 0)));
  assert.equal(valueCode(h, -99), 2); assert.equal(valueCode(h, 999), 255);
});
test('cells by position: x east, y north, metres up; outside is -1', () => {
  const v = vol(); assert.equal(codeAt(v, 5.5, 5.5, 4500), valueCode(v.h, 50)); assert.equal(codeAt(v, 5.5, 5.5, 2500), 1); assert.equal(codeAt(v, 51, 0, 100), -1); assert.equal(codeAt(v, 0, 0, -1), -1);
});
test('opacity rises above the threshold, falls for CC, and follows speed for velocity', () => {
  const up = { lo: 20, hi: 60, ramp: 'up' as const, opacity: 1 };
  assert.equal(alphaOf(up, 10), 0); near(alphaOf(up, 20), .12, 1e-9); near(alphaOf(up, 60), 1, 1e-9); assert.equal(alphaOf(up, NaN), 0);
  const down = { lo: .2, hi: .8, ramp: 'down' as const, opacity: 1 }; assert.equal(alphaOf(down, .95), 0); assert.ok(alphaOf(down, .3) > alphaOf(down, .7));
  const abs = { lo: 30, hi: 90, ramp: 'abs' as const, opacity: .5 }; assert.equal(alphaOf(abs, alphaOf(abs, -60)), 0); near(alphaOf(abs, -60), alphaOf(abs, 60), 1e-12); assert.equal(alphaOf(abs, 10), 0);
});
test('every field has a colour range and a sensible default window', () => {
  for (const f of Object.values(FIELD_INFO)) { assert.ok(f.max > f.min); assert.ok(f.hi > f.lo); assert.ok(f.iso.length >= 1 && f.iso.length <= 3); }
});
test('matrix inverse and the camera ray through the screen centre hits the target', () => {
  const o = homeOrbit(240, 16), { vp, inv, eye } = viewProj(o, 1.5), id = mul(vp, invert(vp));
  for (let i = 0; i < 16; i++) near(id[i], i % 5 === 0 ? 1 : 0, 1e-4);
  const r = rayAt(inv, 0, 0), t = Math.hypot(o.tx - eye[0], o.ty - eye[1], o.tz - eye[2]);
  near(r.o[0] + r.d[0] * (t - Math.hypot(r.o[0] - eye[0], r.o[1] - eye[1], r.o[2] - eye[2])), o.tx, .05);
  const s = toScreen(vp, [o.tx, o.ty, o.tz], 300, 200)!; near(s[0], 150, .5); near(s[1], 100, .5);
});
test('rays meet boxes and planes', () => {
  assert.deepEqual(rayBox([-10, 0, 1], [1, 0, 0], [-1, -1, 0], [1, 1, 2]), [9, 11]); assert.equal(rayBox([-10, 5, 1], [1, 0, 0], [-1, -1, 0], [1, 1, 2]), null);
  assert.deepEqual(rayZ([0, 0, 10], [0, 0, -1], 0), [0, 0, 0]); assert.equal(rayZ([0, 0, 10], [0, 0, 1], 0), null);
});
test('picking finds the echo column, else the ground', () => {
  const v = vol(), t = { lo: 20, hi: 60, ramp: 'up' as const, opacity: 1 }, exag = 1;
  const hit = pick(v, t, exag, [5.5, -80, 4.5], [0, 1, 0])!; assert.equal(hit.what, 'echo'); near(hit.y, 0, 10.1); near(codeValue(v.h, hit.code), 50, 1e-9);
  const g = pick(v, t, exag, [-20, -20, 20], [0, 0, -1])!; assert.equal(g.what, 'ground'); near(g.zm, 0, 1e-9);
  const hidden = pick(v, { ...t, lo: 55 }, exag, [5.5, -80, 4.5], [0, 1, 0]); assert.equal(hidden, null);
});
test('a section through the column sees it between 3 and 6 km only', () => {
  const v = vol(), s = section(v, [-49, 5.5], [49, 5.5], 99), col = 54;
  for (let k = 0; k < 10; k++) assert.equal(s[k * 99 + col] >= 2, k >= 3 && k < 6, `row ${k}`);
});
test('beam elevation and slant range invert the 4/3 earth beam height', () => {
  const r = 100e3, e = 2.4, hgt = Math.sqrt(r * r + KE * KE + 2 * r * KE * Math.sin(e * Math.PI / 180)) - KE, s = KE * Math.asin(r * Math.cos(e * Math.PI / 180) / (KE + hgt));
  const b = beamTo(s, hgt); near(b.elev, e, 1e-6); near(b.slant, r, 1e-3);
});
test('beam info names the nearest radar and the tilts around the point', () => {
  const h = hdr({ radars: [{ id: 'kaaa', lat: 35, lon: -97, h: 300, t: 0, src: 'l2', vcp: 212, elevs: [.5, .9, 1.3, 1.8, 2.4, 3.1, 4, 5.1, 6.4] }, { id: 'kbbb', lat: 37, lon: -97, h: 300, t: 0, src: 'l2', vcp: 212, elevs: [.5, .9, 1.3, 1.8, 2.4, 3.1, 4, 5.1, 6.4] }] });
  const b = beamInfo(h, -97, 35.5, 4000)!; assert.equal(b.id, 'kaaa'); near(b.km, 56, 2); assert.ok(b.below! <= b.elev && b.above! > b.elev);
  // Right above kaaa its beams cannot reach, so the farther radar that filled the cell is named.
  assert.equal(beamInfo(h, -97, 35.01, 15000)!.id, 'kbbb'); assert.equal(beamInfo({ ...h, radars: [h.radars[0]] }, -97, 35.01, 15000)!.above, null);
});
test('neighbours: nearest NEXRADs, not TDWRs, not the site itself', () => {
  const ss = [{ id: 'ktlx', lon: -97.28, lat: 35.33 }, { id: 'kinx', lon: -95.56, lat: 36.18 }, { id: 'kvnx', lon: -98.13, lat: 36.74 }, { id: 'tokc', lon: -97.51, lat: 35.28, tdwr: true }, { id: 'kfws', lon: -97.3, lat: 32.57 }];
  assert.deepEqual(neighbours(ss, -97.28, 35.33, 2, 230, 'ktlx').map(s => s.id), ['kvnx', 'kinx']); assert.deepEqual(neighbours(ss, -97.28, 35.33, 5, 230, 'ktlx').map(s => s.id), ['kvnx', 'kinx']);
});
test('map lines are clipped to the box', () => {
  const p = gridProj({ lat: 35, lon: -97 }), out = clipLines([[[-98, 35], [-97, 35], [-96, 35]]] as unknown as number[][][], p, 50);
  // Both ends outside, so the piece is the crossing itself, cut at the box edges.
  assert.equal(out.length, 1); assert.equal(out[0].length, 6); near(out[0][0], -50, 1e-6); near(out[0][2], 0, 1e-6); near(out[0][4], 50, 1e-6);
  const two = clipLines([[[-97.2, 35], [-97.1, 35], [-90, 35], [-97, 35.1], [-97, 35.2]]] as unknown as number[][][], p, 50); assert.equal(two.length, 2);
  assert.equal(clipLines([[[-90, 40], [-89, 40]]] as unknown as number[][][], p, 50).length, 0);
});
test('ground height interpolates between terrain cells', () => {
  const t = new Int16Array([0, 100, 200, 300]); near(groundAt(t, 2, 100, 0, 0), 150, 1e-9); near(groundAt(t, 2, 100, -25, -25), 0, 1e-9); near(groundAt(t, 2, 100, 25, 25), 300, 1e-9);
});
