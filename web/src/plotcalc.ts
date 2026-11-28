// DOM-free helpers for the upper air plot and the Skew-T view (unit tested).

/** Height as plotted on the chart: metres below 500 mb, decametres above, last three digits. */
export function codeHeight(mb: number, h: number) {
  const v = mb > 500 ? Math.round(h) % 1000 : Math.round(h / 10) % 1000;
  return String(v).padStart(3, '0');
}

/** Chart view: bottom and top pressure (mb) and the temperature range along the bottom edge (°C). */
export interface View { pb: number; pt: number; tmin: number; tmax: number }
export const VIEW_DEFAULT: View = { pb: 1050, pt: 100, tmin: -40, tmax: 50 };
export function checkView(v: Partial<View>): View {
  const n = (x: unknown, d: number) => typeof x === 'number' && Number.isFinite(x) ? x : d;
  const o = { pb: n(v.pb, VIEW_DEFAULT.pb), pt: n(v.pt, VIEW_DEFAULT.pt), tmin: n(v.tmin, VIEW_DEFAULT.tmin), tmax: n(v.tmax, VIEW_DEFAULT.tmax) };
  o.pb = Math.min(1100, Math.max(500, o.pb)); o.pt = Math.min(o.pb - 150, Math.max(50, o.pt));
  o.tmin = Math.min(40, Math.max(-100, o.tmin)); o.tmax = Math.min(80, Math.max(o.tmin + 20, o.tmax));
  return o;
}
/** Approximate height of a pressure level in the standard atmosphere, km. */
export const stdKm = (p: number) => p >= 226.32 ? 44.331 * (1 - Math.pow(p / 1013.25, .190263)) : 11 + 6.3416 * Math.log(226.32 / p);
