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
