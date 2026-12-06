// Sounding analysis. Pressure mb, temperature C, height m MSL, wind kt.
export interface Lev { p: number; z: number; t: number; td: number | null; u: number | null; v: number | null }
const K = 273.15, Rd = 287.04, cp = 1005.7, Lv = 2.501e6, g = 9.80665, EPS = .622;
export const es = (t: number) => 6.112 * Math.exp(17.67 * t / (t + 243.5));
export const mixr = (td: number, p: number) => { const e = es(td); return EPS * e / Math.max(1, p - e); };
export const theta = (t: number, p: number) => (t + K) * Math.pow(1000 / p, .2854);
export const tv = (t: number, w: number) => (t + K) * (1 + .61 * w) - K;
export const dewFromW = (w: number, p: number) => { const e = w * p / (EPS + w), l = Math.log(e / 6.112); return 243.5 * l / (17.67 - l); };
/** Pseudo-adiabatic dT/dp (K per mb). */
export function moistSlope(t: number, p: number) {
  const T = t + K, w = mixr(t, p);
  return (Rd * T + Lv * w) / (cp + Lv * Lv * w * EPS / (Rd * T * T)) / p;
}
export function moistStep(t: number, p0: number, p1: number) {
  const n = Math.max(1, Math.ceil(Math.abs(p1 - p0) / 5)), h = (p1 - p0) / n;
  for (let i = 0, p = p0; i < n; i++, p += h) { const k1 = moistSlope(t, p), k2 = moistSlope(t + k1 * h / 2, p + h / 2); t += k2 * h; }
  return t;
}
export function lcl(t: number, td: number, p: number) {
  const T = t + K, D = td + K, TL = 1 / (1 / (D - 56) + Math.log(T / D) / 800) + 56;
  return { p: p * Math.pow(TL / T, 1 / .2854), t: TL - K };
}
/** Equivalent potential temperature, K. */
export function thetaE(t: number, td: number, p: number) { const c = lcl(t, td, p), w = mixr(td, p); return theta(t, p) * Math.exp((3.376 / (c.t + K) - .00254) * 1000 * w * (1 + .81 * w)); }
/** Wet-bulb temperature: lift to the LCL, then back down the moist adiabat. */
export function wetBulb(t: number, td: number, p: number) { const c = lcl(t, td, p); return c.p >= p ? t : moistStep(c.t, c.p, p); }
/** Wet-bulb potential temperature of a saturated point: the moist adiabat through it at 1000 mb, °C. */
export const thetaW = (t: number, p: number) => moistStep(t, p, 1000);
/** Storm-relative helicity (m²/s²) from the surface to top m AGL for storm motion sm (u, v kt). */
export function srhFor(L: Lev[], sm: [number, number], top: number): number | null {
  const s = L[0], W = (h: number): [number, number] | null => { const u = atZ(L, 'u', s.z + h), v = atZ(L, 'v', s.z + h); return u === null || v === null ? null : [u, v]; };
  let a = s.u !== null && s.v !== null ? [s.u, s.v] as [number, number] : W(1), h = 0;
  for (let z = 100; z <= top; z += 100) { const b = W(z); if (!a || !b) return null; h += (b[0] - sm[0]) * (a[1] - sm[1]) - (a[0] - sm[0]) * (b[1] - sm[1]); a = b; }
  return h / (1.94384 * 1.94384);
}
export function at(L: Lev[], key: 't' | 'td' | 'z' | 'u' | 'v', p: number): number | null {
  for (let i = 0; i < L.length - 1; i++) if (L[i].p >= p && L[i + 1].p <= p) {
    const a = L[i][key], b = L[i + 1][key]; if (a === null || b === null) return a ?? b;
    const d = Math.log(L[i].p / L[i + 1].p); return d === 0 ? a : a + (b - a) * Math.log(L[i].p / p) / d;
  }
  return null;
}
export function atZ(L: Lev[], key: 't' | 'u' | 'v' | 'p', z: number): number | null {
  for (let i = 0; i < L.length - 1; i++) if (L[i].z <= z && L[i + 1].z >= z) {
    const a = L[i][key], b = L[i + 1][key]; if (a === null || b === null) return null;
    return a + (b - a) * (z - L[i].z) / Math.max(1e-6, L[i + 1].z - L[i].z);
  }
  return null;
}
export interface Parcel { p0: number; t0: number; td0: number; lcl: { p: number; t: number }; cape: number; cin: number; lfc: number | null; el: number | null; trace: [number, number][]; li: number | null; lclM: number }
export function parcel(L: Lev[], p0: number, t0: number, td0: number): Parcel {
  const c = lcl(t0, td0, p0), w0 = mixr(td0, p0), th = theta(t0, p0), trace: [number, number][] = [];
  const pTop = L[L.length - 1].p; let cape = 0, cin = 0, lfc: number | null = null, el: number | null = null, pend = 0, tp = t0, prev: { p: number; b: number; z: number } | null = null, run = 0;
  for (let p = p0; p >= pTop; p -= 5) {
    if (p > c.p) tp = th * Math.pow(p / 1000, .2854) - K;
    else tp = trace.length && trace[trace.length - 1][0] <= c.p ? moistStep(tp, trace[trace.length - 1][0], p) : moistStep(c.t, c.p, p);
    trace.push([p, tp]);
    const te = at(L, 't', p), de = at(L, 'td', p), z = at(L, 'z', p); if (te === null || z === null) continue;
    const w = p > c.p ? w0 : mixr(tp, p), b = g * (tv(tp, w) - tv(te, de === null ? 0 : mixr(de, p))) / (tv(te, 0) + K);
    if (prev) {
      const a = (b + prev.b) / 2 * (z - prev.z);
      // Positive area only counts above the LCL; negative area below the LFC is inhibition.
      if (a > 0 && p < c.p) { if (run === 0) { if (lfc === null) { lfc = prev.p; cin = pend; } } cape += a; run += a; el = p; }
      else { if (a < 0 && lfc === null) pend += a; if (a < 0) { run = 0; if (lfc !== null && cape < 20 && p > 500) { lfc = null; pend += a; cape = 0; } } }
    }
    prev = { p, b, z };
  }
  const t5 = at(L, 't', 500), p5 = trace.find(x => x[0] <= 500);
  return { p0, t0, td0, lcl: c, cape, cin: cape > 0 ? cin : 0, lfc: cape > 0 ? lfc : null, el: cape > 0 ? el : null, trace, li: t5 !== null && p5 ? t5 - p5[1] : null, lclM: (at(L, 'z', c.p) ?? L[0].z) - L[0].z };
}
export interface Analysis { sb: Parcel; ml: Parcel; mu: Parcel; pw: number; shr1: number | null; shr6: number | null; srh1: number | null; srh3: number | null; rm: [number, number] | null; lm: [number, number] | null; lr03: number | null; lr75: number | null; fzl: number | null; k: number | null; tt: number | null; scp: number | null; stp: number | null; dcape?: number }
export function analyze(L: Lev[]): Analysis {
  const s = L[0], moist = L.filter(l => l.td !== null);
  const sb = parcel(L, s.p, s.t, s.td ?? s.t - 30);
  let n = 0, thm = 0, wm = 0; for (let p = s.p; p >= s.p - 100; p -= 5) { const t = at(L, 't', p), d = at(L, 'td', p); if (t !== null && d !== null) { thm += theta(t, p); wm += mixr(d, p); n++; } }
  const ml = n ? parcel(L, s.p, thm / n * Math.pow(s.p / 1000, .2854) - K, Math.min(thm / n * Math.pow(s.p / 1000, .2854) - K, dewFromW(wm / n, s.p))) : sb;
  // Most unstable: highest equivalent potential temperature in the lowest 300 mb.
  let best = moist[0] ?? s, bt = -1; for (const l of moist) if (l.p >= s.p - 300) { const te = thetaE(l.t, l.td!, l.p); if (te > bt) { bt = te; best = l; } }
  const mu = best === s ? sb : parcel(L, best.p, best.t, best.td!);
  let pw = 0; for (let i = 0; i < moist.length - 1; i++) pw += (mixr(moist[i].td!, moist[i].p) + mixr(moist[i + 1].td!, moist[i + 1].p)) / 2 * (moist[i].p - moist[i + 1].p) * 100 / g;
  const W = (h: number): [number, number] | null => { const u = atZ(L, 'u', s.z + h), v = atZ(L, 'v', s.z + h); return u === null || v === null ? null : [u, v]; };
  const w0 = s.u !== null && s.v !== null ? [s.u, s.v] as [number, number] : W(1), shr = (h: number) => { const a = W(h); return a && w0 ? Math.hypot(a[0] - w0[0], a[1] - w0[1]) : null; };
  const mean = (a: number, b: number) => { let u = 0, v = 0, c = 0; for (let h = a; h <= b; h += 250) { const x = h === 0 ? w0 : W(h); if (!x) return null; u += x[0]; v += x[1]; c++; } return [u / c, v / c] as [number, number]; };
  let rm: [number, number] | null = null, lm: [number, number] | null = null;
  const m6 = mean(0, 6000), lo = mean(0, 500), hi = mean(5500, 6000);
  if (m6 && lo && hi) { const dx = hi[0] - lo[0], dy = hi[1] - lo[1], M = Math.hypot(dx, dy) || 1, D = 7.5 * 1.94384; rm = [m6[0] + D * dy / M, m6[1] - D * dx / M]; lm = [m6[0] - D * dy / M, m6[1] + D * dx / M]; }
  const srh = (top: number) => rm ? srhFor(L, rm, top) : null;
  const t = (p: number) => at(L, 't', p), td = (p: number) => at(L, 'td', p), z = (p: number) => at(L, 'z', p);
  const t3 = atZ(L, 't', s.z + 3000), lr75 = t(700) !== null && t(500) !== null ? (t(700)! - t(500)!) / ((z(500)! - z(700)!) / 1000) : null;
  let fzl: number | null = null; if (s.t > 0) for (let i = 0; i < L.length - 1; i++) if (L[i].t > 0 && L[i + 1].t <= 0) { fzl = L[i].z + (L[i + 1].z - L[i].z) * L[i].t / (L[i].t - L[i + 1].t) - s.z; break; }
  const all = (...x: (number | null)[]) => x.every(v => v !== null);
  const k = all(t(850), t(500), td(850), t(700), td(700)) ? t(850)! - t(500)! + td(850)! - (t(700)! - td(700)!) : null;
  const tt = all(t(850), t(500), td(850)) ? t(850)! + td(850)! - 2 * t(500)! : null;
  const shr6 = shr(6000), srh1 = srh(1000), srh3 = srh(3000), m = shr6 === null ? 0 : shr6 / 1.94384;
  const scp = shr6 !== null && srh3 !== null ? mu.cape / 1000 * Math.max(0, srh3) / 50 * (m < 10 ? 0 : Math.min(1, m / 20)) : null;
  const stp = shr6 !== null && srh1 !== null ? sb.cape / 1500 * Math.max(0, Math.min(1, (2000 - sb.lclM) / 1000)) * Math.max(0, srh1) / 150 * (m < 12.5 ? 0 : Math.min(1.5, m / 20)) : null;
  return { sb, ml, mu, pw, shr1: shr(1000), shr6, srh1, srh3, rm, lm, lr03: t3 !== null ? (s.t - t3) / 3 : null, lr75, fzl, k, tt, scp, stp };
}
