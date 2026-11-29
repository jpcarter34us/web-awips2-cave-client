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

// ---- Zooming the Skew-T and cross sections (wheel, drag a box, shift-drag to pan).

/** A window onto a 0..1 axis. */
export type Span = [number, number];
export const FULL: Span = [0, 1];
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
/** Zoom by f (>1 in) about `at`, a fraction across the visible window; never past the full axis. */
export function zoomSpan(s: Span, f: number, at: number, min = .02): Span {
  const w0 = s[1] - s[0], c = s[0] + w0 * at, w = clamp(w0 / f, min, 1), a = clamp(c - at * w, 0, 1 - w); return [a, a + w];
}
/** Shift the window by d visible widths. */
export function panSpan(s: Span, d: number): Span { const w = s[1] - s[0], a = clamp(s[0] + d * w, 0, 1 - w); return [a, a + w]; }
/** The part of the window between two fractions of it (a drawn box). */
export function boxSpan(s: Span, a: number, b: number, min = .02): Span {
  const w = s[1] - s[0], lo = s[0] + w * clamp(Math.min(a, b), 0, 1), hi = s[0] + w * clamp(Math.max(a, b), 0, 1);
  if (hi - lo >= min) return [lo, hi]; const c = clamp((lo + hi) / 2, min / 2, 1 - min / 2); return [c - min / 2, c + min / 2];
}
export const isFull = (s: Span) => s[0] <= 1e-9 && s[1] >= 1 - 1e-9;

/** Skew-T plot box: x0..x1, y0..y1 in px and the skew (px of shift from bottom to top). */
export interface SkewGeo { x0: number; x1: number; y0: number; y1: number; skew: number }
/** Pressure limits a zoomed chart may reach, and its smallest spans. */
const P_MAX = 1100, P_MIN = 10, LOG_MIN = Math.log(1.04), T_MIN_SPAN = 4, T_MAX_SPAN = 220;
/**
 * A chart view that puts temperature t at pressure p under the pixel (mx, my) after scaling
 * both axes by f (>1 zooms in). With f = 1 it pans the grabbed point to the cursor.
 */
export function zoomView(v: View, g: SkewGeo, t: number, p: number, mx: number, my: number, f: number): View {
  const L = clamp(Math.log(v.pb / v.pt) / f, LOG_MIN, Math.log(P_MAX / P_MIN)), S = clamp((v.tmax - v.tmin) / f, T_MIN_SPAN, T_MAX_SPAN);
  const fy = clamp((my - g.y0) / (g.y1 - g.y0), 0, 1);
  let pt = p * Math.exp(-fy * L), pb = pt * Math.exp(L);
  if (pb > P_MAX) { pb = P_MAX; pt = pb / Math.exp(L); } if (pt < P_MIN) { pt = P_MIN; pb = Math.min(P_MAX, pt * Math.exp(L)); }
  const tmin = t - (mx - g.x0 - g.skew * (1 - fy)) * S / (g.x1 - g.x0);
  return { pt, pb, tmin, tmax: tmin + S };
}
/** True when a view shows at least everything the base view does (zoomed back out). */
export const coversView = (z: View, base: View) => z.pt <= base.pt * 1.001 && z.pb >= base.pb * .999 && z.tmax - z.tmin >= (base.tmax - base.tmin) * .999;
