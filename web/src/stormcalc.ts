// Storm tracks (radar STI product): positions, forecast paths and the places in a storm's path.
// DOM-free so it can be tested.
import { dest, distAz, type XY } from './proj.ts';

export const NM = 1852;
export interface Storm { id: string; az: number; rng: number; dir: number | null; spd: number | null; fc: [number, number, number][]; err: number | null; errMean: number | null }
export interface StiVol { t: number; storms: Storm[] }
export interface Sti { icao: string; lat: number | null; lon: number | null; vols: StiVol[] }
/** A point on a storm's path: minutes from now, position, and whether it was extrapolated here rather than forecast by the RPG. */
export interface PathPt { min: number; ll: XY; ex: boolean }
export interface Town { name: string; st: string; lon: number; lat: number; lev: number }
export interface Hit { town: Town; min: number; along: number; cross: number }

/** Position from the radar's azimuth (deg) and range (nm). */
export const fromRadar = (lon: number, lat: number, az: number, nm: number): XY => dest(lon, lat, az, nm * NM);
/** Heading the storm moves toward: STI gives the direction it comes from. */
export const heading = (s: Storm) => s.dir === null ? null : (s.dir + 180) % 360;

/**
 * Now and the forecast positions out to `horizon` minutes: the RPG's own forecasts first; past the
 * last of them (or with none), straight-line extrapolation of the storm's motion when it has one.
 */
export function stormPath(s: Storm, rlon: number, rlat: number, horizon = 60): PathPt[] {
  const now = fromRadar(rlon, rlat, s.az, s.rng), out: PathPt[] = [{ min: 0, ll: now, ex: false }];
  for (const [m, a, r] of s.fc) if (m <= horizon) out.push({ min: m, ll: fromRadar(rlon, rlat, a, r), ex: false });
  const hd = heading(s);
  if (hd !== null && s.spd) for (let m = out[out.length - 1].min + 15; m <= horizon; m += 15) {
    const last = out[out.length - 1]; out.push({ min: m, ll: dest(last.ll[0], last.ll[1], hd, s.spd * NM * (m - last.min) / 60), ex: true });
  }
  return out;
}

/** Flat east/north nm about an origin: fine over a storm's hour of travel. */
function local(o: XY) { const k = Math.cos(o[1] * Math.PI / 180) * 60; return (p: XY): XY => [(p[0] - o[0]) * k, (p[1] - o[1]) * 60]; }

/**
 * Places within the path corridor, with the minutes until the storm reaches them. The corridor's
 * half width grows from w0 nm at the storm to w1 nm at the end of the path, like a WarnGen polygon.
 * cross is nm to the right (+) or left (-) of the track.
 */
export function townsAhead(path: PathPt[], towns: Town[], w0 = 3, w1 = 8): Hit[] {
  if (path.length < 2) return [];
  const f = local(path[0].ll), P = path.map(p => f(p.ll)), seg: { a: XY; d: XY; L: number; s0: number; m0: number; m1: number }[] = [];
  let tot = 0; for (let i = 1; i < P.length; i++) { const d: XY = [P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]], L = Math.hypot(...d); if (L < 1e-6) continue; seg.push({ a: P[i - 1], d: [d[0] / L, d[1] / L], L, s0: tot, m0: path[i - 1].min, m1: path[i].min }); tot += L; }
  if (!seg.length) return [];
  const xs = P.map(p => p[0]), ys = P.map(p => p[1]), pad = w1 + 1, x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad, y0 = Math.min(...ys) - pad, y1 = Math.max(...ys) + pad, out: Hit[] = [];
  for (const t of towns) {
    const q = f([t.lon, t.lat]); if (q[0] < x0 || q[0] > x1 || q[1] < y0 || q[1] > y1) continue;
    let best: Hit | null = null;
    for (const s of seg) {
      const vx = q[0] - s.a[0], vy = q[1] - s.a[1], u = vx * s.d[0] + vy * s.d[1], first = s === seg[0], last = s === seg[seg.length - 1];
      // Allow a little behind the storm (it is already there) but nothing past the path's end.
      if (u < (first ? -w0 : 0) || u > s.L + (last ? 0 : 1e-9)) continue;
      const along = s.s0 + Math.max(0, u), cross = vx * s.d[1] - vy * s.d[0], hw = w0 + (w1 - w0) * along / tot;
      if (Math.abs(cross) > hw) continue;
      const min = s.m0 + (s.m1 - s.m0) * Math.max(0, u) / s.L;
      if (!best || Math.abs(cross) < Math.abs(best.cross)) best = { town: t, min, along, cross };
    }
    if (best) out.push(best);
  }
  return out.sort((a, b) => a.min - b.min || Math.abs(a.cross) - Math.abs(b.cross));
}

/** The storm positions in earlier volumes, oldest first, for the past track. */
export function pastTrack(vols: StiVol[], upTo: number, id: string, rlon: number, rlat: number, minutes = 60): { t: number; ll: XY }[] {
  return vols.filter(v => v.t < upTo && v.t >= upTo - minutes * 60e3).flatMap(v => { const s = v.storms.find(x => x.id === id); return s ? [{ t: v.t, ll: fromRadar(rlon, rlat, s.az, s.rng) }] : []; });
}

/** "ENE" style point of the compass. */
export const compass = (deg: number) => ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
export { distAz };
