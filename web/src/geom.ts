import { fromCrs, distAz, dest, type Proj, type XY } from './proj.ts';
import type { Geo, Grid, Radar } from './api.ts';

/** Warp mesh for a grid image: vertices in display metres, uv in grid space (row 0 = north). */
export function gridMesh(geo: Geo, disp: Proj, n = 128) {
  const src = fromCrs(geo.crs), [x0, y0, x1, y1] = geo.extent;
  const nx = Math.min(n, geo.nx), ny = Math.min(n, geo.ny), v = new Float32Array((nx + 1) * (ny + 1) * 4), idx: number[] = [];
  for (let j = 0, k = 0; j <= ny; j++) for (let i = 0; i <= nx; i++, k += 4) {
    const [lo, la] = src.inv(x0 + (x1 - x0) * i / nx, y1 - (y1 - y0) * j / ny), p = Number.isFinite(lo) ? disp.fwd(lo, la) : [NaN, NaN];
    v[k] = p[0]; v[k + 1] = p[1]; v[k + 2] = i / nx; v[k + 3] = j / ny;
  }
  const ok = (a: number) => Number.isFinite(v[a * 4]) && Number.isFinite(v[a * 4 + 1]);
  // Cells crossing the display projection's seam would smear across the map.
  const far = (a: number, b: number) => Math.hypot(v[a * 4] - v[b * 4], v[a * 4 + 1] - v[b * 4 + 1]) > 8e6;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
    if (![a, b, c, d].every(ok) || far(a, d) || far(b, c)) continue;
    idx.push(a, b, c, b, d, c);
  }
  return { v, idx: new Uint32Array(idx) };
}
const cells = new Map<string, Proj>();
function proj(geo: Geo) { const k = JSON.stringify(geo.crs); let p = cells.get(k); if (!p) cells.set(k, p = fromCrs(geo.crs)); return p; }
export function gridIJ(geo: Geo, lon: number, lat: number): XY {
  const p = proj(geo).fwd(lon, lat), [x0, y0, x1, y1] = geo.extent;
  return [(p[0] - x0) / (x1 - x0) * geo.nx - .5, (y1 - p[1]) / (y1 - y0) * geo.ny - .5];
}
export function gridLL(geo: Geo, i: number, j: number): XY {
  const [x0, y0, x1, y1] = geo.extent;
  return proj(geo).inv(x0 + (x1 - x0) * (i + .5) / geo.nx, y1 - (y1 - y0) * (j + .5) / geo.ny);
}
export function sampleGrid(g: Grid, lon: number, lat: number): number | null {
  const [i, j] = gridIJ(g.h, lon, lat), a = Math.round(i), b = Math.round(j);
  if (!(a >= 0 && b >= 0 && a < g.h.nx && b < g.h.ny)) return null;
  const v = g.q[b * g.h.nx + a]; return v === 65535 ? null : v * g.h.scale + g.h.offset;
}
const RE43 = 6371229 * 4 / 3;
export function groundRange(slant: number, elev: number) {
  const e = elev * Math.PI / 180, h = Math.sqrt(slant * slant + RE43 * RE43 + 2 * slant * RE43 * Math.sin(e)) - RE43;
  return RE43 * Math.asin(slant * Math.cos(e) / (RE43 + h));
}
export function beamHeight(slant: number, elev: number) {
  return Math.sqrt(slant * slant + RE43 * RE43 + 2 * slant * RE43 * Math.sin(elev * Math.PI / 180)) - RE43;
}
export function radarMesh(r: Radar, disp: Proj) {
  const { nr, ng, gate, lon, lat, elev } = r.h, S = 10, v = new Float32Array(nr * (S + 1) * 2 * 4), idx = new Uint32Array(nr * S * 6);
  let k = 0, m = 0;
  for (let i = 0; i < nr; i++) {
    const a0 = r.az[i]; let d = ((r.az[(i + 1) % nr] - a0) % 360 + 360) % 360; if (d <= 0 || d > 2 * 360 / nr) d = 360 / nr;
    const base = k / 4;
    for (let s = 0; s <= S; s++) for (let e = 0; e < 2; e++) {
      const [lo, la] = dest(lon, lat, a0 + e * d, groundRange(ng * gate * s / S, elev)), p = disp.fwd(lo, la);
      v[k++] = p[0]; v[k++] = p[1]; v[k++] = s / S; v[k++] = (i + .5) / nr;
    }
    for (let s = 0; s < S; s++) { const b = base + s * 2; idx.set([b, b + 1, b + 2, b + 1, b + 3, b + 2], m); m += 6; }
  }
  return { v, idx };
}
export function rasterGeo(r: Radar): Geo {
  const w = r.h.ng * r.h.gate / 2, h = r.h.nr * r.h.gate / 2;
  return { crs: { name: 'Azimuthal_Equidistant', params: { central_meridian: r.h.lon, latitude_of_origin: r.h.lat }, a: 0, rf: 0 }, nx: r.h.ng, ny: r.h.nr, extent: [-w, -h, w, h] };
}
export function radarLevel(r: Radar, lon: number, lat: number): { lev: number; range: number; az: number } | null {
  const { nr, ng, gate, elev } = r.h, [d, az] = distAz(r.h.lon, r.h.lat, lon, lat);
  if (r.h.mode === 'raster') {
    const [i, j] = gridIJ(rasterGeo(r), lon, lat).map(Math.round);
    return i >= 0 && j >= 0 && i < ng && j < nr ? { lev: r.data[j * ng + i], range: d, az } : null;
  }
  const g = Math.floor(d / groundRange(ng * gate, elev) * ng); if (g >= ng) return null;
  let best = 0, bd = 999;
  for (let i = 0; i < nr; i++) { const x = ((az - r.az[i]) % 360 + 360) % 360; if (x < bd) { bd = x; best = i; } }
  return { lev: r.data[best * ng + g], range: d, az };
}

export interface Contour { level: number; pts: Float32Array }  // grid index space: i,j pairs
/** Marching squares with joined segments. */
export function contours(g: Float32Array, nx: number, ny: number, levels: number[]): Contour[] {
  const out: Contour[] = [];
  for (const L of levels) {
    // A crossing is keyed by its grid edge, so neighbouring cells share keys exactly.
    const next = new Map<number, number[]>(), pos = new Map<number, XY>();
    const link = (a: number, b: number) => { (next.get(a) ?? next.set(a, []).get(a)!).push(b); (next.get(b) ?? next.set(b, []).get(b)!).push(a); };
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const k = j * nx + i, a = g[k], b = g[k + 1], c = g[k + nx + 1], d = g[k + nx];
      if (!(a === a && b === b && c === c && d === d)) continue;
      const m = (a >= L ? 1 : 0) | (b >= L ? 2 : 0) | (c >= L ? 4 : 0) | (d >= L ? 8 : 0);
      if (m === 0 || m === 15) continue;
      const T = k * 2, B = (k + nx) * 2, W = k * 2 + 1, E = (k + 1) * 2 + 1;
      const pt = (e: number) => {
        if (!pos.has(e)) pos.set(e, e === T ? [i + (L - a) / (b - a), j] : e === B ? [i + (L - d) / (c - d), j + 1] : e === W ? [i, j + (L - a) / (d - a)] : [i + 1, j + (L - b) / (c - b)]);
        return e;
      };
      const s = (x: number, y: number) => link(pt(x), pt(y));
      switch (m) {
        case 1: case 14: s(W, T); break; case 2: case 13: s(T, E); break; case 3: case 12: s(W, E); break;
        case 4: case 11: s(E, B); break; case 6: case 9: s(T, B); break; case 7: case 8: s(W, B); break;
        case 5: case 10: { const hi = (a + b + c + d) / 4 >= L; if ((m === 5) === hi) { s(W, B); s(T, E); } else { s(W, T); s(E, B); } }
      }
    }
    const used = new Set<string>(), key = (a: number, b: number) => a < b ? `${a},${b}` : `${b},${a}`;
    const walk = (st: number) => {
      const p = [st]; let cur = st;
      for (;;) {
        const n = next.get(cur)!.find(x => !used.has(key(cur, x))); if (n === undefined) break;
        used.add(key(cur, n)); p.push(n); cur = n;
      }
      if (p.length > 1) { const f = new Float32Array(p.length * 2); p.forEach((e, i) => f.set(pos.get(e)!, i * 2)); out.push({ level: L, pts: f }); }
    };
    for (const [e, n] of next) if (n.length === 1) walk(e);   // open lines first
    for (const [e] of next) walk(e);
  }
  return out;
}
export function niceInterval(range: number, n = 12) {
  const r = range / n, e = Math.pow(10, Math.floor(Math.log10(r || 1))), f = r / e;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * e;
}
/** Polylines in lon/lat -> line segments in display space, with distance for dashes. */
export function segs(lines: Iterable<ArrayLike<number>>, stride: 2, fwd: (a: number, b: number) => XY): Float32Array {
  const o: number[] = [];
  for (const l of lines) {
    let px = NaN, py = NaN, d = 0;
    for (let i = 0; i < l.length; i += stride) {
      const [x, y] = fwd(l[i], l[i + 1]);
      const L = Math.hypot(x - px, y - py);
      if (L === L && L < 5e6) { o.push(px, py, x, y, d); d += L; }
      px = x; py = y;
    }
  }
  return new Float32Array(o);
}
/** Signed area of a lon/lat ring in square degrees (shoelace); only used to order polygons. */
export function area(ring: number[][]) { let t = 0; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) t += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]); return t / 2; }
export function pip(x: number, y: number, ring: number[][]) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    if ((ring[i][1] > y) !== (ring[j][1] > y) && x < (ring[j][0] - ring[i][0]) * (y - ring[i][1]) / (ring[j][1] - ring[i][1]) + ring[i][0]) c = !c;
  return c;
}
/**
 * Evenly spaced streamlines (after Jobard and Lefer) over a w x h box. dir(x, y) gives the unit
 * direction the flow goes, or null where there is no data. Returns polylines in box pixels.
 */
export function traceStreamlines(w: number, h: number, sep: number, dir: (x: number, y: number) => XY | null): XY[][] {
  const G = Math.max(6, sep / 3), nx = Math.ceil(w / G) + 2, ny = Math.ceil(h / G) + 2, U = new Float32Array(nx * ny).fill(NaN), V = new Float32Array(nx * ny).fill(NaN);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const v = dir(i * G, j * G); if (v) { U[j * nx + i] = v[0]; V[j * nx + i] = v[1]; } }
  const at = (x: number, y: number): XY | null => {
    const fi = x / G, fj = y / G, i = Math.floor(fi), j = Math.floor(fj); if (i < 0 || j < 0 || i >= nx - 1 || j >= ny - 1) return null;
    const a = fi - i, b = fj - j, k = j * nx + i, w4 = [(1 - a) * (1 - b), a * (1 - b), (1 - a) * b, a * b], ks = [k, k + 1, k + nx, k + nx + 1];
    let u = 0, v = 0; for (let q = 0; q < 4; q++) { if (Number.isNaN(U[ks[q]])) return null; u += U[ks[q]] * w4[q]; v += V[ks[q]] * w4[q]; }
    const L = Math.hypot(u, v); return L > 1e-6 ? [u / L, v / L] : null;
  };
  const cs = sep / 2, cx = Math.ceil(w / cs) + 1, cy = Math.ceil(h / cs) + 1, occ = new Uint8Array(cx * cy), cell = (x: number, y: number) => Math.floor(y / cs) * cx + Math.floor(x / cs);
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h, step = 2.5, out: XY[][] = [];
  const run = (x: number, y: number, sgn: number, own: Set<number>) => {
    const pts: XY[] = [];
    for (let n = 0; n < 600; n++) {
      const d1 = at(x, y); if (!d1) break; const d2 = at(x + d1[0] * step * sgn / 2, y + d1[1] * step * sgn / 2); if (!d2) break;
      const X = x + d2[0] * step * sgn, Y = y + d2[1] * step * sgn; if (!inside(X, Y)) break;
      const c = cell(X, Y); if (occ[c] && !own.has(c)) break; if (pts.length > 4 && Math.hypot(X - pts[0][0], Y - pts[0][1]) < step) break; // closed loop
      own.add(c); pts.push([X, Y]); x = X; y = Y;
    }
    return pts;
  };
  for (let y = sep / 2; y < h; y += sep) for (let x = sep / 2; x < w; x += sep) {
    if (occ[cell(x, y)] || !at(x, y)) continue;
    const own = new Set<number>([cell(x, y)]), line = [...run(x, y, -1, own).reverse(), [x, y] as XY, ...run(x, y, 1, own)];
    if (line.length * step < sep * .8) continue;
    own.forEach(c => { occ[c] = 1; }); out.push(line);
  }
  return out;
}
