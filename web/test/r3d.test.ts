import test from 'node:test'; import assert from 'node:assert/strict';
import { FIELD_INFO, alphaOf, apiField, columns, dirSpd, envFrom, findCells, meanMotion, stopColor, stormRelative, trackCells, uvKt, type Cell, beamInfo, beamTo, clipLines, codeAt, codeValue, groundAt, gridProj, homeOrbit, invert, mul, neighbours, pick, rayAt, rayBox, rayZ, section, toScreen, valueCode, viewProj, KE, type Vol, type VolHeader, moveLine, windAt, vwpAt, windDirSpd, ptypeColor, type XsLine } from '../src/r3dcalc.ts';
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

test('freezing levels: highest 0 °C crossing, then −20 °C above it', () => {
  const L = [{ z: 300, t: 25 }, { z: 2000, t: 10 }, { z: 4000, t: 0 }, { z: 4500, t: -2 }, { z: 7000, t: -20 }, { z: 9000, t: -35 }];
  const e = envFrom(L)!; near(e.z0, 4000, 1e-6); near(e.z20, 7000, 1e-6);
  // A warm nose aloft: the upper crossing counts.
  const w = envFrom([{ z: 0, t: -2 }, { z: 1000, t: 3 }, { z: 2000, t: -1 }, { z: 6000, t: -21 }])!; near(w.z0, 1750, 1e-6); near(w.z20, 6000 - 4000 / 20, 1e-6);
  assert.equal(envFrom([{ z: 0, t: 30 }, { z: 9000, t: 5 }]), null);
});
/** A 20 x 20 x 20 grid over 40 km and 10 km (500 m levels), with value d (dBZ) in a column from k0 to k1 at i, j. */
function col(cols: [number, number, number, number, number][]): Vol {
  const h = hdr({ km: 40, n: 20, nz: 20, ztop: 10000 }), q = new Uint8Array(8000).fill(1);
  for (const [i, j, d, k0, k1] of cols) for (let k = k0; k <= k1; k++) q[(k * 20 + j) * 20 + i] = valueCode(h, d);
  return { h, q };
}
test('column products: tops, VIL and MESH', () => {
  const v = col([[5, 5, 60, 0, 15], [12, 12, 30, 0, 3]]), env = { z0: 4000, z20: 7000 }, c = columns(v, env), o = 5 * 20 + 5, o2 = 12 * 20 + 12;
  near(c.comp[o], 60, 1e-9); assert.ok(Number.isNaN(c.comp[0]));
  // 60 dBZ through level 15 (7.5-8 km), clear above: the top is interpolated into the cell above.
  assert.ok(c.top50[o] > 7750 && c.top50[o] < 8250, String(c.top50[o])); near(c.top18[o2], 1750 + 500 * 12 / 45, 1);
  assert.ok(Number.isNaN(c.top50[o2]));
  // VIL: 16 levels of 500 m at 56 dBZ (capped) = 16 * 500 * 3.44e-6 * (10^5.6)^(4/7)
  near(c.vil[o], 16 * 500 * 3.44e-6 * Math.pow(Math.pow(10, 5.6), 4 / 7), .01);
  assert.ok(c.mesh[o] > 25 && c.mesh[o] < 100, String(c.mesh[o])); near(c.mesh[o2], 0, 1e-9);
  assert.ok(Number.isNaN(columns(v, null).mesh[o]));
});
test('cells: one per core, split where an area holds two', () => {
  const v = col([[3, 3, 45, 0, 5], [3, 4, 45, 0, 5], [4, 3, 45, 0, 5], [4, 4, 55, 0, 5], [15, 15, 50, 0, 5], [15, 16, 50, 0, 5], [16, 15, 50, 0, 5], [16, 16, 50, 0, 5], [10, 10, 30, 0, 5]]);
  const cs = findCells(columns(v, null), 40, 8).sort((a, b) => a.x - b.x); assert.equal(cs.length, 2);
  assert.ok(cs[0].x > -12 && cs[0].x < -11, String(cs[0].x)); assert.equal(cs[0].maxZ, 55); // pulled toward the 55 dBZ column at -11 km near(cs[1].x, 12, .01); near(cs[1].y, 12, .01);
});
test('one area with two cores makes two cells', () => {
  const band: [number, number, number, number, number][] = [];
  for (let i = 2; i <= 13; i++) for (let j = 9; j <= 11; j++) band.push([i, j, [3, 4, 11, 12].includes(i) && j === 10 ? 55 : 45, 0, 5]);
  const cs = findCells(columns(col(band), null), 40, 8).sort((a, b) => a.x - b.x); assert.equal(cs.length, 2); near(cs[0].x, -12, .01); near(cs[1].x, 4, .01);
});
test('tracks follow moving cells and estimate their motion', () => {
  const cell = (x: number, y: number): Cell => ({ x, y, area: 20, maxZ: 55, top: 9000, top50: 6000, vil: 30, mesh: 20 });
  const fr = [0, 1, 2, 3].map(k => ({ t: k * 300000, cells: [cell(-20 + 2.5 * k, 0), cell(10, 10 + 1.5 * k)] }));
  const tr = trackCells(fr); assert.equal(tr.length, 2); const a = tr.find(t => t.pts[0].x === -20)!;
  assert.equal(a.pts.length, 4); near(a.u, .5, 1e-9); near(a.v, 0, 1e-9);
  const m = meanMotion(tr, 900000)!; near(m[0], .25, 1e-9); near(m[1], .15, 1e-9);
  // A cell too far away to be the same storm starts a new track.
  assert.equal(trackCells([{ t: 0, cells: [cell(0, 0)] }, { t: 300000, cells: [cell(40, 0)] }]).length, 2);
});
test('storm motion conversions', () => {
  const [d, s] = dirSpd(...uvKt(240, 30).map(k => k * 1852 / 60000) as [number, number]); near(d, 240, 1e-9); near(s, 30, 1e-9);
  const [u, v] = uvKt(270, 10); near(u, 10, 1e-9); near(v, 0, 1e-9);
});
test('storm-relative velocity removes the motion along each beam', () => {
  const h = hdr({ field: 'VEL', lo: -126, step: 1, km: 100, n: 10, nz: 1, radars: [{ id: 'kaaa', lat: 35, lon: -97, h: 300, t: 0, src: 'l2', vcp: 212, elevs: [.5] }] });
  const q = new Uint8Array(100).fill(valueCode(h, 20)); q[0] = 1; q[1] = 0; const out = stormRelative({ h, q }, [10, 0]);
  near(codeValue(h, out[5 * 10 + 9]), 10, 1);   // due east of the radar: 20 kt outbound less 10 kt eastward motion
  near(codeValue(h, out[9 * 10 + 5]), 20, 1.5); // due north: motion is across the beam
  near(codeValue(h, out[5 * 10 + 0]), 30, 1);   // due west: the storm moves toward the radar
  assert.equal(out[0], 1); assert.equal(out[1], 0); assert.equal(apiField('SRV'), 'VEL');
});
test('ground map colours step at their stops', () => {
  const st: [number, string][] = [[1, '#000010'], [5, '#ff0000']]; assert.equal(stopColor(st, .5), null); assert.deepEqual(stopColor(st, 3), [0, 0, 16]); assert.deepEqual(stopColor(st, 9), [255, 0, 0]);
});
test('the home view stands further back on narrow screens', () => {
  const wide = homeOrbit(240, 16, 1.6), tall = homeOrbit(240, 16, .45); assert.ok(tall.dist > wide.dist * 2); assert.ok(tall.pitch > wide.pitch);
});
test('cross-section lines shift, slide and turn, and stay in the box', () => {
  const l: XsLine = [[-10, 0], [10, 0]], near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  const r = moveLine(l, { side: 5 }, 50); assert.ok(near(r[0][1], -5) && near(r[1][1], -5) && near(r[0][0], -10)); // right of west→east is south
  const s = moveLine(l, { along: 4 }, 50); assert.ok(near(s[0][0], -6) && near(s[1][0], 14));
  const t = moveLine(l, { turn: 90 }, 50); assert.ok(near(t[0][0], 0) && near(t[0][1], 10) && near(t[1][1], -10)); // A (west) turns clockwise to the north
  assert.equal(moveLine(l, { side: 60 }, 50), l);
});
test('winds interpolate by height from model levels and the VWP', () => {
  const lev = [{ z: 1000, u: 0, v: -10 }, { z: 3000, u: -20, v: 0 }, { z: 5000, u: null, v: null }];
  const [d, s] = windDirSpd(...windAt(lev, 2000)!); assert.ok(Math.abs(d - Math.atan2(10, 5) * 180 / Math.PI) < 1e-6 && Math.abs(s - Math.hypot(10, 5)) < 1e-6);
  assert.equal(windAt(lev, 500), null); assert.deepEqual(windAt(lev, 600, 500), [0, -10]); assert.equal(windAt(lev, 4000), null);
  const vwp = [{ h: 3000, dir: 180, spd: 20 }, { h: 5000, dir: 270, spd: 20 }, { h: 20000, dir: 270, spd: 50 }];
  const m = vwpAt(vwp, 4000 * .3048)!; assert.ok(Math.abs(m[0] - 225) < 1e-6);
  assert.ok(Math.abs(vwpAt(vwp, 20000 * .3048 + 200)![1] - 50) < 1e-6);
  assert.equal(vwpAt(vwp, 12000 * .3048), null); // a 15 kft gap: no guess
});
test('base reflectivity is the lowest sampled cell of each column', () => {
  const h: VolHeader = { field: 'REF', name: 'R', unit: 'dBZ', lo: -32, step: .5, lat: 35, lon: -97, km: 2, n: 2, nz: 4, ztop: 4000, radars: [] };
  const q = new Uint8Array(16), at = (k: number, o: number, c: number) => { q[k * 4 + o] = c; };
  at(1, 0, valueCode(h, 30)); at(2, 0, valueCode(h, 50)); // echo from 1-2 km
  at(0, 1, 1); at(1, 1, valueCode(h, 45));                 // clear air at the bottom, echo above
  const c = columns({ h, q }, null);
  assert.equal(c.base[0], 30); assert.equal(c.baseZ[0], 1500);
  assert.ok(Number.isNaN(c.base[1])); assert.equal(c.baseZ[1], 500);
  assert.ok(Number.isNaN(c.baseZ[2]));
});
test('precipitation type colours shade from light to intense per class', () => {
  const cls: [number, number, number][][] = [[[0, 0, 0], [100, 100, 100], [200, 200, 200]], [[10, 0, 0], [20, 0, 0], [30, 0, 0]]];
  assert.equal(ptypeColor(0, cls), null); assert.deepEqual(ptypeColor(32, cls), [0, 0, 0]); assert.deepEqual(ptypeColor(63, cls), [200, 200, 200]); assert.deepEqual(ptypeColor(64 + 31, cls), [30, 0, 0]);
  assert.equal(ptypeColor(7 * 32, cls), null);
});
