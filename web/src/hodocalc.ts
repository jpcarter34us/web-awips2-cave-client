// Hodograph view, zoom and lookups (no DOM). Winds are u, v in kt.

/** What the hodograph shows: the wind at its centre and the speed from the centre to its edge. */
export interface HodoView { cu: number; cv: number; r: number }
const R_MIN = 5, R_MAX = 250;
/** Centred on calm, wide enough for the fastest wind (at least 40 kt). */
export function hodoFit(maxSpd: number): HodoView { return { cu: 0, cv: 0, r: Math.max(40, maxSpd) * 1.1 }; }
/**
 * Zoom by f (>1 in) keeping the wind (u, v) at the same place: fx, fy are its offsets from the
 * box centre as fractions of the half-width (right and up positive). f = 1 pans it there.
 */
export function hodoZoom(h: HodoView, u: number, v: number, fx: number, fy: number, f: number): HodoView {
  const r = Math.max(R_MIN, Math.min(R_MAX, h.r / f)); return { cu: u - fx * r, cv: v - fy * r, r };
}
/** Ring spacing for a view radius. */
export const ringStep = (r: number) => r > 120 ? 40 : r > 60 ? 20 : r > 25 ? 10 : 5;
/** Index of the trace point nearest (u, v), or -1. */
export function nearestPt(pts: [number, number, number][], u: number, v: number) {
  let b = -1, bd = Infinity; pts.forEach((p, i) => { const d = Math.hypot(p[0] - u, p[1] - v); if (d < bd) { bd = d; b = i; } }); return b;
}
/** Direction the wind blows from, degrees. */
export const windDir = (u: number, v: number) => (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360;
/** "235° 42 kt" (direction to the nearest 5°). */
export function windText(u: number, v: number) { const s = Math.hypot(u, v); return s < .5 ? 'calm' : `${String(Math.round(windDir(u, v) / 5) * 5 || 360).padStart(3, '0')}° ${s.toFixed(0)} kt`; }
