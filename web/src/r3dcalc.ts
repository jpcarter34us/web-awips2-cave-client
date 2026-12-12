// 3D Radar: grid geometry, camera maths, transfer functions and sampling. DOM-free so it can be tested.
import { azimuthal, distAz, type Proj } from './proj.ts';

/** Earth radius the gateway grids with (sphere), and the 4/3 radius for beam paths. */
export const RE = 6371000, KE = RE * 4 / 3;
export type Field = 'REF' | 'VEL' | 'SW' | 'ZDR' | 'RHO' | 'KDP';
/** How opacity follows the value: higher is more solid (up), lower (down), or by magnitude (abs, velocity). */
export type Ramp = 'up' | 'down' | 'abs';
export interface FieldInfo { name: string; short: string; cmap: string; min: number; max: number; ramp: Ramp; lo: number; hi: number; iso: number[]; single?: boolean; neutral: number; dec: number }
/** Colour range matches D2D's Level III products; lo/hi are the default visible window. */
export const FIELD_INFO: Record<Field, FieldInfo> = {
  REF: { name: 'Reflectivity', short: 'Z', cmap: 'Radar/8 bit Refl', min: -32, max: 95.5, ramp: 'up', lo: 20, hi: 70, iso: [30, 50, 60], neutral: -32, dec: 1 },
  VEL: { name: 'Velocity', short: 'V', cmap: 'Radar/8 bit Vel', min: -123.5, max: 123.5, ramp: 'abs', lo: 35, hi: 100, iso: [50], single: true, neutral: 0, dec: 0 },
  SW: { name: 'Spectrum Width', short: 'SW', cmap: 'Radar/Spectrum Width', min: 0, max: 60, ramp: 'up', lo: 15, hi: 50, iso: [25], single: true, neutral: 0, dec: 1 },
  ZDR: { name: 'Differential Reflectivity', short: 'ZDR', cmap: 'Radar/DualPol/Differential Refl', min: -8, max: 8, ramp: 'up', lo: 2, hi: 6, iso: [3], neutral: 0, dec: 2 },
  RHO: { name: 'Correlation Coefficient', short: 'CC', cmap: 'Radar/DualPol/Correlation Coeff', min: .2, max: 1.05, ramp: 'down', lo: .2, hi: .85, iso: [.8], neutral: 1, dec: 3 },
  KDP: { name: 'Specific Differential Phase', short: 'KDP', cmap: 'Radar/DualPol/Spec Differential Phase', min: -2, max: 10.75, ramp: 'up', lo: 1, hi: 6, iso: [2], neutral: 0, dec: 2 },
};
export const isField = (v: unknown): v is Field => typeof v === 'string' && v in FIELD_INFO;

export interface VolRadar { id: string; lat: number; lon: number; h: number; t: number; src: 'l2' | 'edex'; vcp: number; elevs: number[] }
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
/** Default view of a box km wide: from the south-southwest, looking down 30 degrees. */
export const homeOrbit = (km: number, topKm: number): Orbit => ({ tx: 0, ty: 0, tz: topKm * .15, dist: km * 1.25, yaw: 200, pitch: 32 });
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
