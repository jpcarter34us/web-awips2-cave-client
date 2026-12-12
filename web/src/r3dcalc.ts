// 3D Radar: grid geometry, camera maths, transfer functions and sampling. DOM-free so it can be tested.
import { azimuthal, distAz, type Proj } from './proj.ts';

/** Earth radius the gateway grids with (sphere), and the 4/3 radius for beam paths. */
export const RE = 6371000, KE = RE * 4 / 3;
export type Field = 'REF' | 'VEL' | 'SRV' | 'SW' | 'ZDR' | 'RHO' | 'KDP';
/** How opacity follows the value: higher is more solid (up), lower (down), or by magnitude (abs, velocity). */
export type Ramp = 'up' | 'down' | 'abs';
export interface FieldInfo { name: string; short: string; cmap: string; min: number; max: number; ramp: Ramp; lo: number; hi: number; iso: number[]; single?: boolean; neutral: number; dec: number }
/** Colour range matches D2D's Level III products; lo/hi are the default visible window. */
export const FIELD_INFO: Record<Field, FieldInfo> = {
  REF: { name: 'Reflectivity', short: 'Z', cmap: 'Radar/8 bit Refl', min: -32, max: 95.5, ramp: 'up', lo: 20, hi: 70, iso: [30, 50, 60], neutral: -32, dec: 1 },
  VEL: { name: 'Velocity', short: 'V', cmap: 'Radar/8 bit Vel', min: -123.5, max: 123.5, ramp: 'abs', lo: 35, hi: 100, iso: [50], single: true, neutral: 0, dec: 0 },
  SRV: { name: 'Storm-Relative Velocity', short: 'SRV', cmap: 'Radar/8 bit Vel', min: -123.5, max: 123.5, ramp: 'abs', lo: 30, hi: 90, iso: [40], single: true, neutral: 0, dec: 0 },
  SW: { name: 'Spectrum Width', short: 'SW', cmap: 'Radar/Spectrum Width', min: 0, max: 60, ramp: 'up', lo: 15, hi: 50, iso: [25], single: true, neutral: 0, dec: 1 },
  ZDR: { name: 'Differential Reflectivity', short: 'ZDR', cmap: 'Radar/DualPol/Differential Refl', min: -8, max: 8, ramp: 'up', lo: 2, hi: 6, iso: [3], neutral: 0, dec: 2 },
  RHO: { name: 'Correlation Coefficient', short: 'CC', cmap: 'Radar/DualPol/Correlation Coeff', min: .2, max: 1.05, ramp: 'down', lo: .2, hi: .85, iso: [.8], neutral: 1, dec: 3 },
  KDP: { name: 'Specific Differential Phase', short: 'KDP', cmap: 'Radar/DualPol/Spec Differential Phase', min: -2, max: 10.75, ramp: 'up', lo: 1, hi: 6, iso: [2], neutral: 0, dec: 2 },
};
export const isField = (v: unknown): v is Field => typeof v === 'string' && v in FIELD_INFO;
/** The field the gateway grids: storm-relative velocity is made here from velocity. */
export const apiField = (f: Field): Exclude<Field, 'SRV'> => f === 'SRV' ? 'VEL' : f;

/** partial: a real-time volume whose scan is still going (elevs holds the tilts so far). */
export interface VolRadar { id: string; lat: number; lon: number; h: number; t: number; src: 'l2' | 'edex'; vcp: number; elevs: number[]; partial?: boolean }
export interface VolHeader { field: Field; name: string; unit: string; lo: number; step: number; lat: number; lon: number; km: number; n: number; nz: number; ztop: number; radars: VolRadar[] }
/** Codes per cell, index (k * n + j) * n + i: k up from 0 m MSL, j north, i east. 0 no beam, 1 nothing there. */
export interface Vol { h: VolHeader; q: Uint8Array }

export const codeValue = (h: Pick<VolHeader, 'lo' | 'step'>, c: number) => c < 2 ? NaN : h.lo + (c - 2) * h.step;
export const valueCode = (h: Pick<VolHeader, 'lo' | 'step'>, v: number) => Math.max(2, Math.min(255, Math.round((v - h.lo) / h.step) + 2));

/** The grid's projection: azimuthal equidistant about its centre, metres (the gateway uses the same). */
export const gridProj = (h: Pick<VolHeader, 'lat' | 'lon'>): Proj => azimuthal('ae', h.lon, h.lat, RE);
/** Half the box width, km. */
export const halfKm = (h: Pick<VolHeader, 'km'>) => h.km / 2;

/** Cell code nearest a point (km east, km north of the centre, m MSL); -1 outside the grid. */
export function codeAt(v: Vol, xk: number, yk: number, zm: number): number {
  const { n, nz, km, ztop } = v.h, H = km / 2;
  const i = Math.floor((xk + H) / km * n), j = Math.floor((yk + H) / km * n), k = Math.floor(zm / ztop * nz);
  if (i < 0 || j < 0 || k < 0 || i >= n || j >= n || k >= nz) return -1;
  return v.q[(k * n + j) * n + i];
}

export interface Transfer { lo: number; hi: number; ramp: Ramp; opacity: number }
/** Opacity of a value per km of path (0 = invisible), the same rule as the volume shader. */
export function alphaOf(t: Transfer, v: number): number {
  if (!Number.isFinite(v)) return 0;
  const x = t.ramp === 'abs' ? Math.abs(v) : v, span = Math.max(1e-6, t.hi - t.lo);
  if (t.ramp === 'down') { if (x > t.hi || x < t.lo) return 0; return t.opacity * (.12 + .88 * Math.min(1, (t.hi - x) / span)); }
  if (x < t.lo) return 0;
  return t.opacity * (.12 + .88 * Math.min(1, (x - t.lo) / span));
}

// ------------------------------------------------------------ 4x4 matrices (column-major, as WebGL takes them)
export type M4 = Float32Array;
export type V3 = [number, number, number];
export function perspective(fovy: number, aspect: number, near: number, far: number): M4 {
  const f = 1 / Math.tan(fovy / 2), m = new Float32Array(16);
  m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1; m[14] = 2 * far * near / (near - far); return m;
}
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export function lookAt(eye: V3, at: V3, up: V3): M4 {
  const z = norm(sub(eye, at)), x = norm(cross(up, z)), y = cross(z, x), m = new Float32Array(16);
  m.set([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]); return m;
}
export function mul(a: M4, b: M4): M4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; }
  return o;
}
export function invert(m: M4): M4 {
  const a = Array.from(m), inv = new Float32Array(16);
  inv[0] = a[5] * a[10] * a[15] - a[5] * a[11] * a[14] - a[9] * a[6] * a[15] + a[9] * a[7] * a[14] + a[13] * a[6] * a[11] - a[13] * a[7] * a[10];
  inv[4] = -a[4] * a[10] * a[15] + a[4] * a[11] * a[14] + a[8] * a[6] * a[15] - a[8] * a[7] * a[14] - a[12] * a[6] * a[11] + a[12] * a[7] * a[10];
  inv[8] = a[4] * a[9] * a[15] - a[4] * a[11] * a[13] - a[8] * a[5] * a[15] + a[8] * a[7] * a[13] + a[12] * a[5] * a[11] - a[12] * a[7] * a[9];
  inv[12] = -a[4] * a[9] * a[14] + a[4] * a[10] * a[13] + a[8] * a[5] * a[14] - a[8] * a[6] * a[13] - a[12] * a[5] * a[10] + a[12] * a[6] * a[9];
  inv[1] = -a[1] * a[10] * a[15] + a[1] * a[11] * a[14] + a[9] * a[2] * a[15] - a[9] * a[3] * a[14] - a[13] * a[2] * a[11] + a[13] * a[3] * a[10];
  inv[5] = a[0] * a[10] * a[15] - a[0] * a[11] * a[14] - a[8] * a[2] * a[15] + a[8] * a[3] * a[14] + a[12] * a[2] * a[11] - a[12] * a[3] * a[10];
  inv[9] = -a[0] * a[9] * a[15] + a[0] * a[11] * a[13] + a[8] * a[1] * a[15] - a[8] * a[3] * a[13] - a[12] * a[1] * a[11] + a[12] * a[3] * a[9];
  inv[13] = a[0] * a[9] * a[14] - a[0] * a[10] * a[13] - a[8] * a[1] * a[14] + a[8] * a[2] * a[13] + a[12] * a[1] * a[10] - a[12] * a[2] * a[9];
  inv[2] = a[1] * a[6] * a[15] - a[1] * a[7] * a[14] - a[5] * a[2] * a[15] + a[5] * a[3] * a[14] + a[13] * a[2] * a[7] - a[13] * a[3] * a[6];
  inv[6] = -a[0] * a[6] * a[15] + a[0] * a[7] * a[14] + a[4] * a[2] * a[15] - a[4] * a[3] * a[14] - a[12] * a[2] * a[7] + a[12] * a[3] * a[6];
  inv[10] = a[0] * a[5] * a[15] - a[0] * a[7] * a[13] - a[4] * a[1] * a[15] + a[4] * a[3] * a[13] + a[12] * a[1] * a[7] - a[12] * a[3] * a[5];
  inv[14] = -a[0] * a[5] * a[14] + a[0] * a[6] * a[13] + a[4] * a[1] * a[14] - a[4] * a[2] * a[13] - a[12] * a[1] * a[6] + a[12] * a[2] * a[5];
  inv[3] = -a[1] * a[6] * a[11] + a[1] * a[7] * a[10] + a[5] * a[2] * a[11] - a[5] * a[3] * a[10] - a[9] * a[2] * a[7] + a[9] * a[3] * a[6];
  inv[7] = a[0] * a[6] * a[11] - a[0] * a[7] * a[10] - a[4] * a[2] * a[11] + a[4] * a[3] * a[10] + a[8] * a[2] * a[7] - a[8] * a[3] * a[6];
  inv[11] = -a[0] * a[5] * a[11] + a[0] * a[7] * a[9] + a[4] * a[1] * a[11] - a[4] * a[3] * a[9] - a[8] * a[1] * a[7] + a[8] * a[3] * a[5];
  inv[15] = a[0] * a[5] * a[10] - a[0] * a[6] * a[9] - a[4] * a[1] * a[10] + a[4] * a[2] * a[9] + a[8] * a[1] * a[6] - a[8] * a[2] * a[5];
  const det = a[0] * inv[0] + a[1] * inv[4] + a[2] * inv[8] + a[3] * inv[12];
  if (!det) return new Float32Array(16);
  for (let i = 0; i < 16; i++) inv[i] /= det;
  return inv;
}
export function transform(m: M4, p: V3): [number, number, number, number] {
  const [x, y, z] = p;
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14], m[3] * x + m[7] * y + m[11] * z + m[15]];
}

// ------------------------------------------------------------ orbit camera (world: km east, km north, km up × exaggeration)
/** yaw: compass direction from the target to the camera (180 = looking north); pitch: degrees above horizontal. */
export interface Orbit { tx: number; ty: number; tz: number; dist: number; yaw: number; pitch: number }
export const D2R = Math.PI / 180;
export function eyeOf(o: Orbit): V3 {
  const c = Math.cos(o.pitch * D2R);
  return [o.tx + o.dist * c * Math.sin(o.yaw * D2R), o.ty + o.dist * c * Math.cos(o.yaw * D2R), o.tz + o.dist * Math.sin(o.pitch * D2R)];
}
export function viewProj(o: Orbit, aspect: number): { vp: M4; inv: M4; eye: V3 } {
  const eye = eyeOf(o), v = lookAt(eye, [o.tx, o.ty, o.tz], [0, 0, 1]);
  const vp = mul(perspective(45 * D2R, aspect, Math.max(.05, o.dist / 500), o.dist * 20 + 2000), v);
  return { vp, inv: invert(vp), eye };
}
/** Default view of a box km wide: from the south-southwest, looking down 30 degrees. Narrow (portrait) views stand further back. */
export const homeOrbit = (km: number, topKm: number, aspect = 1.5): Orbit => ({ tx: 0, ty: 0, tz: topKm * .15, dist: km * 1.25 * Math.max(1, 1.25 / Math.max(.2, aspect)), yaw: 200, pitch: aspect < 1 ? 40 : 32 });
/** The ray through a screen point (normalised device coordinates -1..1). */
export function rayAt(inv: M4, nx: number, ny: number): { o: V3; d: V3 } {
  const a = transform(inv, [nx, ny, -1]), b = transform(inv, [nx, ny, 1]);
  const p: V3 = [a[0] / a[3], a[1] / a[3], a[2] / a[3]], q: V3 = [b[0] / b[3], b[1] / b[3], b[2] / b[3]];
  return { o: p, d: norm(sub(q, p)) };
}
/** Entry and exit distances of a ray through an axis-aligned box, or null when it misses. */
export function rayBox(o: V3, d: V3, lo: V3, hi: V3): [number, number] | null {
  let t0 = 0, t1 = Infinity;
  for (let a = 0; a < 3; a++) {
    if (Math.abs(d[a]) < 1e-12) { if (o[a] < lo[a] || o[a] > hi[a]) return null; continue; }
    let u = (lo[a] - o[a]) / d[a], v = (hi[a] - o[a]) / d[a]; if (u > v) [u, v] = [v, u];
    t0 = Math.max(t0, u); t1 = Math.min(t1, v); if (t0 > t1) return null;
  }
  return [t0, t1];
}
/** Where a ray meets the horizontal plane z (world units), or null. */
export function rayZ(o: V3, d: V3, z: number): V3 | null {
  if (Math.abs(d[2]) < 1e-9) return null; const t = (z - o[2]) / d[2]; if (t < 0) return null;
  return [o[0] + d[0] * t, o[1] + d[1] * t, z];
}
/** Screen position (CSS px) of a world point, or null when behind the camera. */
export function toScreen(vp: M4, p: V3, w: number, h: number): [number, number] | null {
  const c = transform(vp, p); if (c[3] <= 1e-6) return null;
  return [(c[0] / c[3] * .5 + .5) * w, (1 - (c[1] / c[3] * .5 + .5)) * h];
}

// ------------------------------------------------------------ picking and beams
export interface Hit { x: number; y: number; zm: number; code: number; v: number; what: 'echo' | 'slice' | 'ground' }
/**
 * First visible thing along a ray: an echo the transfer function shows, a slice plane, or the
 * ground (z = terrain, or 0). World z is km × exag. Steps a quarter of a cell.
 */
export function pick(v: Vol, t: Transfer, exag: number, o: V3, d: V3, opts: { cappiKm?: number | null; ground?: (x: number, y: number) => number } = {}): Hit | null {
  const H = v.h.km / 2, top = v.h.ztop / 1000 * exag, hit = rayBox(o, d, [-H, -H, 0], [H, H, top]); if (!hit) return null;
  const step = Math.min(v.h.km / v.h.n, v.h.ztop / 1000 / v.h.nz * exag) / 4;
  let prevZ = NaN;
  for (let s = hit[0]; s <= hit[1]; s += step) {
    const x = o[0] + d[0] * s, y = o[1] + d[1] * s, zw = o[2] + d[2] * s, zm = zw / exag * 1000;
    const g = opts.ground ? opts.ground(x, y) : 0;
    if (zm <= g) return { x, y, zm: g, code: codeAt(v, x, y, g + 1), v: codeValue(v.h, codeAt(v, x, y, g + 1)), what: 'ground' };
    if (opts.cappiKm != null && Number.isFinite(prevZ) && (prevZ - opts.cappiKm * 1000) * (zm - opts.cappiKm * 1000) <= 0) {
      const c = codeAt(v, x, y, opts.cappiKm * 1000); if (c >= 2) return { x, y, zm: opts.cappiKm * 1000, code: c, v: codeValue(v.h, c), what: 'slice' };
    }
    prevZ = zm;
    const c = codeAt(v, x, y, zm); if (c >= 2 && alphaOf(t, codeValue(v.h, c)) > 0) return { x, y, zm, code: c, v: codeValue(v.h, c), what: 'echo' };
  }
  return null;
}
/** Beam elevation (deg) and slant range (m) to a point s metres away on the ground and h metres above the antenna. */
export function beamTo(s: number, h: number): { elev: number; slant: number } {
  const phi = s / KE, dx = (KE + h) * Math.sin(phi), dy = (KE + h) * Math.cos(phi) - KE;
  return { elev: Math.atan2(dy, dx) / D2R, slant: Math.hypot(dx, dy) };
}
export interface BeamInfo { id: string; km: number; elev: number; below: number | null; above: number | null }
/**
 * The radar that filled a point and the tilts on either side of it: like the gateway, the nearest radar whose beams
 * reach it (between half a beam below its lowest tilt and half a beam above its top one), else the nearest.
 */
export function beamInfo(h: VolHeader, lon: number, lat: number, zm: number): BeamInfo | null {
  let best: BeamInfo | null = null, bestIn = false;
  for (const r of h.radars) {
    const [s] = distAz(r.lon, r.lat, lon, lat), b = beamTo(s, zm - r.h), lo = r.elevs[0], hi = r.elevs[r.elevs.length - 1];
    const inside = lo !== undefined && b.elev >= lo - .5 && b.elev <= hi + .5;
    if (best && (bestIn && !inside || bestIn === inside && b.slant / 1000 >= best.km)) continue;
    const below = r.elevs.filter(e => e <= b.elev).pop() ?? null, above = r.elevs.find(e => e > b.elev) ?? null;
    best = { id: r.id, km: b.slant / 1000, elev: b.elev, below, above }; bestIn = inside;
  }
  return best;
}

/** A vertical section along a line (grid km): codes, rows bottom up, `cols` across. */
export function section(v: Vol, a: [number, number], b: [number, number], cols: number): Uint8Array {
  const { nz, ztop } = v.h, o = new Uint8Array(nz * cols);
  for (let i = 0; i < cols; i++) {
    const f = cols > 1 ? i / (cols - 1) : 0, x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f;
    for (let k = 0; k < nz; k++) { const c = codeAt(v, x, y, (k + .5) / nz * ztop); o[k * cols + i] = c < 0 ? 0 : c; }
  }
  return o;
}

/** Nearest NEXRADs (not TDWRs) to a point, within maxKm, excluding one. */
export function neighbours<T extends { id: string; lon: number; lat: number; tdwr?: boolean }>(sites: T[], lon: number, lat: number, count: number, maxKm: number, not = ''): T[] {
  return sites.filter(s => !s.tdwr && s.id !== not).map(s => ({ s, d: distAz(lon, lat, s.lon, s.lat)[0] / 1000 })).filter(x => x.d <= maxKm).sort((a, b) => a.d - b.d).slice(0, count).map(x => x.s);
}
/** Map lines (lon/lat rings) projected to grid km and clipped to the box edges: [x, y, x, y, ...] pieces. */
export function clipLines(rings: number[][][], p: Proj, H: number): number[][] {
  const out: number[][] = [];
  for (const r of rings) {
    let cur: number[] = [], prev: [number, number] | null = null;
    const flush = () => { if (cur.length >= 4) out.push(cur); cur = []; };
    for (const [lon, lat] of r as unknown as [number, number][]) {
      const [x, y] = p.fwd(lon, lat), q: [number, number] = [x / 1000, y / 1000];
      if (!Number.isFinite(q[0]) || !Number.isFinite(q[1])) { flush(); prev = null; continue; }
      if (prev) {
        const c = clipSeg(prev, q, H);
        if (!c) flush();
        else {
          const [a, b] = c;
          if (!cur.length || cur[cur.length - 2] !== a[0] || cur[cur.length - 1] !== a[1]) { flush(); cur.push(a[0], a[1]); }
          cur.push(b[0], b[1]); if (b[0] !== q[0] || b[1] !== q[1]) flush();
        }
      }
      prev = q;
    }
    flush();
  }
  return out;
}
/** Liang-Barsky: the part of segment a-b inside the square |x|, |y| <= H, or null. */
function clipSeg(a: [number, number], b: [number, number], H: number): [[number, number], [number, number]] | null {
  let t0 = 0, t1 = 1; const dx = b[0] - a[0], dy = b[1] - a[1];
  for (const [pp, qq] of [[-dx, a[0] + H], [dx, H - a[0]], [-dy, a[1] + H], [dy, H - a[1]]]) {
    if (pp === 0) { if (qq < 0) return null; continue; }
    const t = qq / pp; if (pp < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  const pt = (t: number): [number, number] => t === 0 ? a : t === 1 ? b : [a[0] + dx * t, a[1] + dy * t];
  return [pt(t0), pt(t1)];
}
/** Ground height (m) by bilinear interpolation of an n x n terrain grid over the box. */
export function groundAt(t: Int16Array, n: number, km: number, xk: number, yk: number): number {
  const fx = (xk + km / 2) / km * n - .5, fy = (yk + km / 2) / km * n - .5;
  const i = Math.max(0, Math.min(n - 2, Math.floor(fx))), j = Math.max(0, Math.min(n - 2, Math.floor(fy)));
  const u = Math.max(0, Math.min(1, fx - i)), w = Math.max(0, Math.min(1, fy - j));
  const a = t[j * n + i], b = t[j * n + i + 1], c = t[(j + 1) * n + i], d = t[(j + 1) * n + i + 1];
  return (a * (1 - u) + b * u) * (1 - w) + (c * (1 - u) + d * u) * w;
}

// ------------------------------------------------------------ storm tools
/** Heights (m MSL) of the 0 °C and −20 °C levels: the hail growth zone. */
export interface Env { z0: number; z20: number }
/**
 * The 0 °C and −20 °C heights from a sounding (levels bottom up, z m MSL, t °C): the highest 0 °C crossing
 * (above any warm nose) and the first −20 °C crossing above it, interpolated between levels.
 */
export function envFrom(levels: { z: number; t: number }[]): Env | null {
  const L = levels.filter(l => Number.isFinite(l.z) && Number.isFinite(l.t)).sort((a, b) => a.z - b.z);
  const cross = (a: { z: number; t: number }, b: { z: number; t: number }, T: number) => a.z + (b.z - a.z) * (a.t - T) / (a.t - b.t);
  let z0: number | null = null;
  for (let i = L.length - 1; i > 0; i--) if (L[i - 1].t >= 0 && L[i].t < 0) { z0 = cross(L[i - 1], L[i], 0); break; }
  if (z0 === null) { if (L.length && L[0].t < 0) z0 = L[0].z; else return null; }
  for (let i = 1; i < L.length; i++) if (L[i].z > z0 && L[i - 1].t > -20 && L[i].t <= -20) return { z0, z20: cross(L[i - 1], L[i], -20) };
  return null;
}

/** Per column of a reflectivity grid (index j * n + i); NaN where there is nothing. Heights m MSL. */
export interface Columns { n: number; km: number; comp: Float32Array; top18: Float32Array; top30: Float32Array; top50: Float32Array; vil: Float32Array; mesh: Float32Array;
  /** Base reflectivity: the lowest sampled cell's value (the lowest tilt's, near enough), and its height (m MSL). */
  base: Float32Array; baseZ: Float32Array }
/** Witt et al. (1998) hail kinetic energy weight between 40 and 50 dBZ. */
const wz = (d: number) => d <= 40 ? 0 : d >= 50 ? 1 : (d - 40) / 10;
/**
 * Column products from a reflectivity grid: composite (max) reflectivity; echo tops at 18, 30 and 50 dBZ
 * (interpolated toward the cell above, so not stuck to grid levels); VIL (kg/m², Greene and Clark 1972,
 * reflectivity capped at 56 dBZ); and, with the freezing levels, MESH (mm, Witt et al. 1998).
 */
export function columns(v: Vol, env: Env | null): Columns {
  const { n, nz, ztop, km } = v.h, dz = ztop / nz, N = n * n, val = (c: number) => codeValue(v.h, c);
  const mk = () => new Float32Array(N).fill(NaN), comp = mk(), top18 = mk(), top30 = mk(), top50 = mk(), vil = mk(), mesh = mk(), base = mk(), baseZ = mk();
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const o = j * n + i; let mx = -Infinity, vl = 0, shi = 0, any = false; const tops = [NaN, NaN, NaN], thr = [18, 30, 50];
    for (let k = 0; k < nz; k++) {
      const c = v.q[k * N + o]; if (c >= 1 && baseZ[o] !== baseZ[o]) { baseZ[o] = (k + .5) * dz; if (c >= 2) base[o] = val(c); }
      if (c < 2) continue; const d = val(c); any = true; if (d > mx) mx = d;
      const zc = (k + .5) * dz;
      if (d > 0) vl += 3.44e-6 * Math.pow(Math.pow(10, Math.min(d, 56) / 10), 4 / 7) * dz;
      if (env && d >= 40) { const wt = zc <= env.z0 ? 0 : zc >= env.z20 ? 1 : (zc - env.z0) / (env.z20 - env.z0); shi += wt * 5e-6 * Math.pow(10, .084 * d) * wz(d) * dz; }
      for (let t = 0; t < 3; t++) if (d >= thr[t]) {
        const ca = k + 1 < nz ? v.q[(k + 1) * N + o] : 0, above = ca >= 2 ? val(ca) : ca === 1 ? -15 : NaN;
        const f = Number.isFinite(above) && above < thr[t] ? Math.min(1, Math.max(0, (d - thr[t]) / (d - above))) : 0;
        tops[t] = zc + f * dz;
      }
    }
    if (!any) continue;
    comp[o] = mx; top18[o] = tops[0]; top30[o] = tops[1]; top50[o] = tops[2]; vil[o] = vl;
    if (env) mesh[o] = 2.54 * Math.sqrt(.1 * shi);
  }
  return { n, km, comp, top18, top30, top50, vil, mesh, base, baseZ };
}

/** A storm cell: centre (grid km), size and its strongest column values. */
export interface Cell { x: number; y: number; area: number; maxZ: number; top: number; top50: number; vil: number; mesh: number }
/**
 * Cells in composite reflectivity: areas of at least `minKm2` at `thr` dBZ or more, like SCIT split at
 * 5 dBZ steps up to 60 dBZ where one area holds several cores. Centres weight by reflectivity (mm⁶/m³).
 */
export function findCells(col: Columns, thr = 40, minKm2 = 8): Cell[] {
  const { n, km, comp } = col, ca = (km / n) ** 2, out: Cell[] = [];
  const label = (mask: (o: number) => boolean, within: number[] | null): number[][] => {
    const seen = new Uint8Array(n * n), groups: number[][] = [], pool = within ?? Array.from({ length: n * n }, (_, o) => o), inPool = within ? new Uint8Array(n * n) : null;
    if (inPool) for (const o of within!) inPool[o] = 1;
    for (const s of pool) {
      if (seen[s] || !mask(s)) continue; const g: number[] = [], st = [s]; seen[s] = 1;
      while (st.length) { const o = st.pop()!; g.push(o); const i = o % n, j = (o - i) / n;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const a = i + di, b = j + dj; if (a < 0 || b < 0 || a >= n || b >= n) continue; const q = b * n + a; if (!seen[q] && (!inPool || inPool[q]) && mask(q)) { seen[q] = 1; st.push(q); } } }
      if (g.length * ca >= minKm2) groups.push(g);
    }
    return groups;
  };
  const split = (g: number[], t: number) => {
    // Look for separate cores at higher thresholds; one core (or none) keeps the whole area as one cell.
    if (g.length * ca >= 2 * minKm2) for (let u = t + 5; u <= 60; u += 5) { const subs = label(o => comp[o] >= u, g); if (subs.length > 1) { for (const s of subs) split(s, u); return; } if (!subs.length) break; }
    let w = 0, sx = 0, sy = 0; const c: Cell = { x: 0, y: 0, area: g.length * ca, maxZ: -Infinity, top: NaN, top50: NaN, vil: 0, mesh: NaN };
    const mx = (a: number, b: number) => Number.isFinite(b) && !(a >= b) ? b : a;
    for (const o of g) { const i = o % n, j = (o - i) / n, z = Math.pow(10, comp[o] / 10); w += z; sx += z * ((i + .5) / n - .5) * km; sy += z * ((j + .5) / n - .5) * km;
      c.maxZ = Math.max(c.maxZ, comp[o]); c.top = mx(c.top, col.top18[o]); c.top50 = mx(c.top50, col.top50[o]); c.vil = Math.max(c.vil, col.vil[o] || 0); c.mesh = mx(c.mesh, col.mesh[o]); }
    c.x = sx / w; c.y = sy / w; out.push(c);
  };
  for (const g of label(o => comp[o] >= thr, null)) split(g, thr);
  return out;
}

/** A tracked storm: its positions (grid km) by time (ms), newest last, and motion (km per minute east, north). */
export interface Track { id: string; pts: { t: number; x: number; y: number; cell: Cell }[]; u: number; v: number }
const ID = (k: number) => String.fromCharCode(65 + Math.floor(k / 10) % 26) + (k % 10);
/** Least-squares motion over the last four positions (km/min); 0 with a single position. */
function motion(pts: Track['pts']): [number, number] {
  const p = pts.slice(-4); if (p.length < 2) return [0, 0];
  const tm = p.reduce((s, q) => s + q.t, 0) / p.length, xm = p.reduce((s, q) => s + q.x, 0) / p.length, ym = p.reduce((s, q) => s + q.y, 0) / p.length;
  let st = 0, sx = 0, sy = 0; for (const q of p) { const dt = (q.t - tm) / 60000; st += dt * dt; sx += dt * (q.x - xm); sy += dt * (q.y - ym); }
  return st ? [sx / st, sy / st] : [0, 0];
}
/**
 * Track cells through time (frames oldest first): each track's next position is predicted from its motion and
 * matched to the nearest unclaimed cell within 5 km plus 1 km per minute since (2 km per minute, about 65 kt,
 * for a track with no motion yet), closest pairs first. Unmatched cells start new tracks; tracks unseen for over
 * two frames end.
 */
export function trackCells(frames: { t: number; cells: Cell[] }[]): Track[] {
  const all: Track[] = []; let live: Track[] = [], next = 0;
  for (const f of frames) {
    const taken = new Set<number>(), cand: { tr: Track; c: number; d: number }[] = [];
    for (const tr of live) { const last = tr.pts[tr.pts.length - 1], dt = (f.t - last.t) / 60000, px = last.x + tr.u * dt, py = last.y + tr.v * dt, lim = 5 + 2 * Math.max(0, dt) * (tr.pts.length > 1 ? .5 : 1);
      f.cells.forEach((c, i) => { const d = Math.hypot(c.x - px, c.y - py); if (d <= lim) cand.push({ tr, c: i, d }); }); }
    cand.sort((a, b) => a.d - b.d); const used = new Set<Track>();
    for (const m of cand) { if (used.has(m.tr) || taken.has(m.c)) continue; used.add(m.tr); taken.add(m.c); const c = f.cells[m.c]; m.tr.pts.push({ t: f.t, x: c.x, y: c.y, cell: c }); [m.tr.u, m.tr.v] = motion(m.tr.pts); }
    live = live.filter(tr => used.has(tr) || (f.t - tr.pts[tr.pts.length - 1].t) < 2.5 * frameGap(frames));
    f.cells.forEach((c, i) => { if (taken.has(i)) return; const tr: Track = { id: ID(next++), pts: [{ t: f.t, x: c.x, y: c.y, cell: c }], u: 0, v: 0 }; all.push(tr); live.push(tr); });
  }
  return all;
}
function frameGap(f: { t: number }[]) { if (f.length < 2) return 6 * 60000; return (f[f.length - 1].t - f[0].t) / (f.length - 1); }
/** Mean motion of the tracks seen at time t with at least three positions, weighted by VIL (km/min east, north), or null. */
export function meanMotion(tracks: Track[], t: number): [number, number] | null {
  let w = 0, u = 0, v = 0;
  for (const tr of tracks) { const l = tr.pts[tr.pts.length - 1]; if (l.t !== t || tr.pts.length < 3) continue; const k = Math.max(1, l.cell.vil); w += k; u += k * tr.u; v += k * tr.v; }
  return w ? [u / w, v / w] : null;
}
/** km/min east, north to the direction the storm comes from (deg) and kt, as STI gives it. */
export function dirSpd(u: number, v: number): [number, number] { return [(Math.atan2(-u, -v) / D2R + 360) % 360, Math.hypot(u, v) * 60000 / 1852]; }
/** Direction it comes from (deg) and kt to knots east, north. */
export const uvKt = (dir: number, kt: number): [number, number] => [-kt * Math.sin(dir * D2R), -kt * Math.cos(dir * D2R)];

/**
 * Storm-relative velocity: each cell's velocity less the storm motion's component along the beam from the radar
 * (positive away). Motion in kt east, north; returns new codes on the same scale.
 */
export function stormRelative(v: Vol, mo: [number, number]): Uint8Array {
  const { n, nz, km } = v.h, r = v.h.radars[0], N = n * n, out = new Uint8Array(v.q.length); if (!r) return out.fill(0);
  const [rx, ry] = gridProj(v.h).fwd(r.lon, r.lat), shift = new Float32Array(N);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const ex = ((i + .5) / n - .5) * km * 1000 - rx, ey = ((j + .5) / n - .5) * km * 1000 - ry, l = Math.hypot(ex, ey) || 1; shift[j * n + i] = (mo[0] * ex + mo[1] * ey) / l; }
  for (let k = 0; k < nz; k++) for (let o = 0; o < N; o++) { const c = v.q[k * N + o]; out[k * N + o] = c < 2 ? c : valueCode(v.h, codeValue(v.h, c) - shift[o]); }
  return out;
}

/** Colour stops for the ground maps of column products. */
export type GroundKind = 'none' | 'base' | 'comp' | 'top18' | 'top50' | 'vil' | 'mesh' | 'ptRAP13' | 'ptHRRR';
/** Ground maps that come from a model rather than the radar volume. */
export const isPtype = (k: GroundKind): k is 'ptRAP13' | 'ptHRRR' => k === 'ptRAP13' || k === 'ptHRRR';
export const GROUND: Record<Exclude<GroundKind, 'none'>, { name: string; unit: string; stops: [number, string][] }> = {
  base: { name: 'Base reflectivity (lowest tilt)', unit: 'dBZ', stops: [] },
  comp: { name: 'Composite reflectivity', unit: 'dBZ', stops: [] },
  top18: { name: 'Echo top (18 dBZ)', unit: 'kft', stops: [[5, '#4a4a4a'], [15, '#2a6fdb'], [25, '#18a558'], [35, '#e8d82a'], [45, '#f08a24'], [55, '#e0302e'], [65, '#c040c8'], [75, '#ffffff']] },
  top50: { name: '50 dBZ echo top', unit: 'kft', stops: [[5, '#2a6fdb'], [15, '#18a558'], [25, '#e8d82a'], [35, '#f08a24'], [45, '#e0302e'], [55, '#c040c8'], [65, '#ffffff']] },
  vil: { name: 'VIL', unit: 'kg/m²', stops: [[1, '#4a4a4a'], [10, '#2a6fdb'], [20, '#18a558'], [30, '#e8d82a'], [45, '#f08a24'], [60, '#e0302e'], [70, '#c040c8'], [80, '#ffffff']] },
  mesh: { name: 'MESH (hail size)', unit: 'in', stops: [[.25, '#18a558'], [.75, '#e8d82a'], [1, '#f08a24'], [1.5, '#e0302e'], [2, '#c040c8'], [2.75, '#8a4be0'], [4, '#ffffff']] },
  ptRAP13: { name: 'Precip type (RAP)', unit: '', stops: [] },
  ptHRRR: { name: 'Precip type (HRRR)', unit: '', stops: [] },
};
/** A ground map value in its display unit (kft for tops, inches for MESH). */
export function groundValue(col: Columns, k: Exclude<GroundKind, 'none'>, o: number): number {
  const x = k === 'base' ? col.base[o] : k === 'comp' ? col.comp[o] : k === 'top18' ? col.top18[o] : k === 'top50' ? col.top50[o] : k === 'vil' ? col.vil[o] : col.mesh[o];
  return k === 'top18' || k === 'top50' ? x / 304.8 : k === 'mesh' ? x / 25.4 : x;
}
/** Stepped colour from stops; null below the first. */
export function stopColor(stops: [number, string][], x: number): [number, number, number] | null {
  if (!(x >= stops[0][0])) return null; let s = stops[0][1]; for (const [v, c] of stops) if (x >= v) s = c;
  return [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
}

// ------------------------------------------------------------ winds and the cross-section line
/** Direction the wind blows from (deg) and speed from u, v (any unit, east and north). */
export const windDirSpd = (u: number, v: number): [number, number] => [(Math.atan2(-u, -v) / D2R + 360) % 360, Math.hypot(u, v)];
/** A model profile's wind (kt) at a height (m MSL), interpolated in u and v between levels; null outside it (below it by up to `below` m: the lowest level). */
export function windAt(levels: { z: number; u: number | null; v: number | null }[], zm: number, below = 0): [number, number] | null {
  const L = levels.filter(l => l.u !== null && l.v !== null && Number.isFinite(l.z)).sort((a, b) => a.z - b.z);
  if (L.length && zm < L[0].z && zm >= L[0].z - below) return [L[0].u!, L[0].v!];
  for (let i = 1; i < L.length; i++) if (L[i - 1].z <= zm && zm <= L[i].z) {
    const f = (zm - L[i - 1].z) / Math.max(1e-6, L[i].z - L[i - 1].z);
    return [L[i - 1].u! + (L[i].u! - L[i - 1].u!) * f, L[i - 1].v! + (L[i].v! - L[i - 1].v!) * f];
  }
  return null;
}
/**
 * The radar's VAD wind (from deg, kt) at a height (m MSL): interpolated between the VWP levels around it when they are
 * no more than 1 km apart, else the nearest level within 300 m; null when the VWP has nothing there.
 */
export function vwpAt(levels: { h: number; dir: number; spd: number }[], zm: number): [number, number] | null {
  const L = levels.map(l => ({ z: l.h * .3048, u: -l.spd * Math.sin(l.dir * D2R), v: -l.spd * Math.cos(l.dir * D2R) })).sort((a, b) => a.z - b.z);
  for (let i = 1; i < L.length; i++) if (L[i - 1].z <= zm && zm <= L[i].z && L[i].z - L[i - 1].z <= 1000) { const w = windAt(L.slice(i - 1, i + 1), zm)!; return windDirSpd(...w); }
  const near = L.reduce<typeof L[0] | null>((b, l) => !b || Math.abs(l.z - zm) < Math.abs(b.z - zm) ? l : b, null);
  return near && Math.abs(near.z - zm) <= 300 ? windDirSpd(near.u, near.v) : null;
}
export type XsLine = [[number, number], [number, number]];
/**
 * Move a cross-section line (grid km): shift it sideways (+ to the right of A→B), slide it along itself, or turn it
 * about its middle (degrees clockwise). The result stays inside the box (|x|, |y| ≤ H) or the line is not moved.
 */
export function moveLine(l: XsLine, op: { side?: number; along?: number; turn?: number }, H: number): XsLine {
  const [a, b] = l, dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
  let A: [number, number] = [...a], B: [number, number] = [...b];
  if (op.side) { const sx = uy * op.side, sy = -ux * op.side; A = [A[0] + sx, A[1] + sy]; B = [B[0] + sx, B[1] + sy]; }
  if (op.along) { A = [A[0] + ux * op.along, A[1] + uy * op.along]; B = [B[0] + ux * op.along, B[1] + uy * op.along]; }
  if (op.turn) {
    const mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2, c = Math.cos(-op.turn * D2R), s = Math.sin(-op.turn * D2R);
    const rot = (p: [number, number]): [number, number] => [mx + (p[0] - mx) * c - (p[1] - my) * s, my + (p[0] - mx) * s + (p[1] - my) * c];
    A = rot(A); B = rot(B);
  }
  const inside = (p: [number, number]) => Math.abs(p[0]) <= H + 1e-9 && Math.abs(p[1]) <= H + 1e-9;
  return inside(A) && inside(B) ? [A, B] : l;
}

/** Colour of a precipitation-type value (class * 32 + shade 0-31) from class colours [light, mid, intense]; null for none. */
export function ptypeColor(v: number, classes: [number, number, number][][]): [number, number, number] | null {
  const k = v >> 5, sh = v & 31, cc = classes[k - 1]; if (!v || !cc) return null;
  const f = sh / 31, [p, q, t] = f < .5 ? [cc[0], cc[1], f * 2] : [cc[1], cc[2], f * 2 - 1];
  return [0, 1, 2].map(i => Math.round(p[i] + (q[i] - p[i]) * t)) as [number, number, number];
}
