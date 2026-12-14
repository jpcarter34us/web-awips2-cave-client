// Cross-section fields and vertical interpolation (no DOM).
import { distAz } from './proj.ts';
import { theta, mixr, lcl } from './thermo.ts';

export interface XS { model: string; n: number; levels: number[]; length: number; dx: number; lon: Float32Array; lat: Float32Array; ps: Float32Array; f: Record<string, Float32Array> }
/** Derived fields. All take the sampled section and return levels x points. */
export interface Def { name: string; unit: string; cmap: string; min: number; max: number; step: number; cap?: number; need: string[]; fn: (x: XS) => Float32Array }
const at = (x: XS, f: (i: number, k: number, p: number) => number) => { const o = new Float32Array(x.levels.length * x.n); x.levels.forEach((p, k) => { for (let i = 0; i < x.n; i++) o[k * x.n + i] = f(i, k * x.n + i, p); }); return o; };
export const KT = 1.94384; const C = 273.15;
const dew = (t: number, rh: number) => { const e = Math.max(rh, 1) / 100 * 6.112 * Math.exp(17.67 * t / (t + 243.5)), l = Math.log(e / 6.112); return 243.5 * l / (17.67 - l); };
/** Direction of travel A to B at each point, radians. */
export function azimuths(x: XS) { return Array.from({ length: x.n }, (_, i) => { const a = Math.min(i, x.n - 2); return distAz(x.lon[a], x.lat[a], x.lon[a + 1], x.lat[a + 1])[1] * Math.PI / 180; }); }
export function thetaE(t: number, rh: number, p: number) { const td = Math.min(t, dew(t, rh)), w = mixr(td, p), c = lcl(t, td, p); return theta(t, p) * Math.exp((3.376 / (c.t + C) - .00254) * 1000 * w * (1 + .81 * w)); }
export const FIELDS: Record<string, Def> = {
  rh: { name: 'Relative Humidity', unit: '%', cmap: 'Grid/Relative Humidity', min: 0, max: 100, step: 10, need: ['RH'], fn: x => x.f.RH },
  theta: { name: 'Theta', unit: 'K', cmap: 'Grid/gridded data', min: 260, max: 360, step: 4, cap: 380, need: ['T'], fn: x => at(x, (_, k, p) => theta(x.f.T[k] - C, p)) },
  thetae: { name: 'Theta-E', unit: 'K', cmap: 'Grid/gridded data', min: 260, max: 360, step: 4, cap: 380, need: ['T', 'RH'], fn: x => at(x, (_, k, p) => thetaE(x.f.T[k] - C, x.f.RH[k], p)) },
  t: { name: 'Temperature', unit: '°C', cmap: 'Grid/warm to cold', min: 40, max: -70, step: 5, need: ['T'], fn: x => at(x, (_, k) => x.f.T[k] - C) },
  td: { name: 'Dewpoint', unit: '°C', cmap: 'Grid/warm to cold', min: 30, max: -60, step: 5, need: ['T', 'RH'], fn: x => at(x, (_, k) => dew(x.f.T[k] - C, x.f.RH[k])) },
  q: { name: 'Mixing Ratio', unit: 'g/kg', cmap: 'Grid/gridded data', min: 0, max: 18, step: 2, need: ['T', 'RH'], fn: x => at(x, (_, k, p) => 1000 * mixr(dew(x.f.T[k] - C, x.f.RH[k]), p)) },
  spd: { name: 'Wind Speed', unit: 'kt', cmap: 'Grid/gridded data', min: 0, max: 150, step: 10, need: ['uW', 'vW'], fn: x => at(x, (_, k) => KT * Math.hypot(x.f.uW[k], x.f.vW[k])) },
  norm: { name: 'Wind into Section', unit: 'kt', cmap: 'Radar/8 bit Vel', min: -120, max: 120, step: 10, need: ['uW', 'vW'], fn: x => { const a = azimuths(x); return at(x, (i, k) => KT * (-Math.cos(a[i]) * x.f.uW[k] + Math.sin(a[i]) * x.f.vW[k])); } },
  tang: { name: 'Wind along Section', unit: 'kt', cmap: 'Radar/8 bit Vel', min: -120, max: 120, step: 10, need: ['uW', 'vW'], fn: x => { const a = azimuths(x); return at(x, (i, k) => KT * (Math.sin(a[i]) * x.f.uW[k] + Math.cos(a[i]) * x.f.vW[k])); } },
  omega: { name: 'Omega', unit: 'µb/s', cmap: 'Grid/gridded data', min: -20, max: 20, step: 3, need: ['PVV'], fn: x => at(x, (_, k) => x.f.PVV[k] * 10) },
};
export type TUnit = 'C' | 'F';
/** A field in the chosen temperature unit: °C fields become °F (values, colour range and contour step). */
export function inUnit(d: Def, u: TUnit): Def {
  if (u === 'C' || d.unit !== '°C') return d;
  const f = (v: number) => v * 1.8 + 32;
  return { ...d, unit: '°F', min: f(d.min), max: f(d.max), step: d.step * 2, fn: x => d.fn(x).map(f) };
}
/** Interpolate a section in ln(p) onto evenly spaced rows (row 0 = top). */
export function toRows(x: XS, v: Float32Array, rows: number, pTop: number, pBot: number): Float32Array {
  const o = new Float32Array(rows * x.n).fill(NaN), L = x.levels;
  for (let r = 0; r < rows; r++) {
    const p = pTop * Math.pow(pBot / pTop, r / (rows - 1));
    let k = -1; for (let i = 0; i < L.length - 1; i++) if (L[i] >= p && L[i + 1] <= p) { k = i; break; }
    if (k < 0) continue; const f = Math.log(L[k] / p) / Math.log(L[k] / L[k + 1]);
    for (let i = 0; i < x.n; i++) { const a = v[k * x.n + i], b = v[(k + 1) * x.n + i]; o[r * x.n + i] = a === a && b === b ? a + (b - a) * f : f < .001 ? a : f > .999 ? b : NaN; }
  }
  return o;
}
/** Cross-section distance and height units: miles and kft by default. */
export type DistUnit = 'mi' | 'km' | 'nm';
export type HtUnit = 'kft' | 'km';
export const DIST_UNITS: [DistUnit, string][] = [['mi', 'mi'], ['km', 'km'], ['nm', 'nm']];
export const HT_UNITS: [HtUnit, string][] = [['kft', 'kft'], ['km', 'km']];
/** Metres per unit. */
export const M_PER: Record<DistUnit | HtUnit, number> = { mi: 1609.344, km: 1000, nm: 1852, kft: 304.8 };
export const distUnit = (v: unknown): DistUnit => v === 'km' || v === 'nm' ? v : 'mi';
export const htUnit = (v: unknown): HtUnit => v === 'km' ? 'km' : 'kft';
/** "124 mi"; with fine, short distances get a decimal ("8.4 km"). */
export function fmtDist(m: number, u: DistUnit, fine = false) { const v = m / M_PER[u]; return `${fine && v < 20 ? v.toFixed(1) : Math.round(v)} ${u}`; }
/** Height in the unit's natural fine form for readouts: "12345 ft" for kft, "3763 m" for km. */
export function fmtHtFine(m: number, u: HtUnit) { return u === 'kft' ? `${Math.round(m * 3.28084)} ft` : `${Math.round(m)} m`; }
/** "12.3 kft" / "3.8 km" (no decimal at 10 or more unless keep). */
export function fmtHt(m: number, u: HtUnit, keep = false) { const v = m / M_PER[u]; return `${v.toFixed(keep || v < 10 ? 1 : 0)} ${u}`; }
/** Radar section tops offered for each height unit, in metres. */
export function topChoices(u: HtUnit): [number, string][] { return (u === 'kft' ? [20, 30, 40, 50, 60] : [6, 9, 12, 15, 18]).map(k => [Math.round(k * M_PER[u]), `${k} ${u}`]); }
/** The offered top nearest a height in metres (so switching units keeps about the same top). */
export function snapTop(m: number, u: HtUnit) { return topChoices(u).reduce((a, b) => Math.abs(b[0] - m) < Math.abs(a[0] - m) ? b : a)[0]; }

// ---------------------------------------------------------------- places along a section
export interface Place { lon: number; lat: number; name: string; st: string; pop: number }
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
/**
 * The place to name for a point: the most populous within `radius` metres (the nearest when none has a population),
 * with its distance (m) and the compass point from it to the point. null when nothing is that close.
 */
export function placeNear(places: Place[], lon: number, lat: number, radius: number): { p: Place; d: number; dir: string } | null {
  const c = Math.cos(lat * Math.PI / 180), dl = radius / 111e3;
  let best: Place | null = null, bd = 0;
  for (const p of places) {
    if (Math.abs(p.lat - lat) > dl || Math.abs(p.lon - lon) * c > dl) continue;
    const d = Math.hypot((p.lon - lon) * c, p.lat - lat) * 111.2e3; if (d > radius) continue;
    if (!best || p.pop > best.pop || (p.pop === best.pop && d < bd)) { best = p; bd = d; }
  }
  if (!best) return null;
  const az = Math.atan2((lon - best.lon) * c, lat - best.lat) * 180 / Math.PI;
  return { p: best, d: bd, dir: COMPASS[Math.round(((az % 360) + 360) % 360 / 22.5) % 16] };
}
/** "Wichita, KS" when close, else "12 mi NE of Wichita, KS". */
export function placeText(n: { p: Place; d: number; dir: string }, u: DistUnit, near = 5000) {
  const at = `${n.p.name}${n.p.st ? `, ${n.p.st}` : ''}`; return n.d < near ? at : `${fmtDist(n.d, u)} ${n.dir} of ${at}`;
}
