// Touch gestures: device detection, two-finger pinch/pan tracking and tap / double-tap / long-press
// detection. DOM-free (timers only) so it can be tested.

export type XY = [number, number];
export type DeviceKind = 'phone' | 'tablet' | 'desktop';
export interface Device { kind: DeviceKind; touch: boolean; os: 'ios' | 'android' | 'other'; label: string }

/**
 * What we are running on. iPadOS reports itself as a Mac, so a "Mac" with several touch points is an
 * iPad. Phones are touch devices whose shorter screen side is under 600 css px.
 */
export function classify(ua: string, maxTouch: number, coarse: boolean, sw: number, sh: number): Device {
  const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && maxTouch > 1), ios = ipad || /iPhone|iPod/.test(ua), android = /Android/.test(ua);
  const touch = maxTouch > 0 && (coarse || ios || android), short = Math.min(sw, sh);
  const kind: DeviceKind = !touch ? 'desktop' : ipad ? 'tablet' : /iPhone|iPod/.test(ua) || (android && /Mobile/.test(ua)) || short < 600 ? 'phone' : 'tablet';
  const os = ios ? 'ios' : android ? 'android' : 'other';
  const label = kind === 'desktop' ? (touch ? 'Desktop with touch screen' : 'Desktop') : `${os === 'ios' ? (ipad ? 'iPad' : 'iPhone') : os === 'android' ? 'Android' : 'Touch'} ${kind}`;
  return { kind, touch, os, label };
}

/** Two-finger tracking: each move reports the pinch scale and how far the midpoint moved since the last one. */
export class Pinch {
  pts = new Map<number, XY>();
  private last: { d: number; mid: XY } | null = null;
  /** Total movement since the second finger went down (for telling a two-finger tap from a pinch). */
  travel = 0;
  get n() { return this.pts.size; }
  down(id: number, p: XY) { this.pts.set(id, p); this.last = this.pair(); if (this.pts.size === 2) this.travel = 0; }
  move(id: number, p: XY): { f: number; mid: XY; dx: number; dy: number } | null {
    if (!this.pts.has(id)) return null; this.pts.set(id, p); const c = this.pair(), l = this.last; this.last = c; if (!c || !l) return null;
    const r = { f: c.d / l.d, mid: c.mid, dx: c.mid[0] - l.mid[0], dy: c.mid[1] - l.mid[1] };
    this.travel += Math.hypot(r.dx, r.dy) + Math.abs(c.d - l.d); return r;
  }
  up(id: number) { this.pts.delete(id); this.last = this.pair(); }
  clear() { this.pts.clear(); this.last = null; }
  private pair() { if (this.pts.size < 2) return null; const [a, b] = [...this.pts.values()]; return { d: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])), mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as XY }; }
}

/**
 * One-finger taps. down/move/up feed it; it calls onTap after the double-tap window has passed
 * (so a double tap is not also two taps), onDouble for two quick taps close together, and onLong
 * when a finger is held still. With no double-tap action, taps fire at once.
 */
export interface TapHandlers { onTap(p: XY): void; onDouble?(p: XY): void; onLong?(p: XY): void; double(): boolean }
export class Taps {
  private start: { p: XY; t: number } | null = null; private moved = false; private longT: ReturnType<typeof setTimeout> | undefined;
  private pending: { p: XY; t: number; timer: ReturnType<typeof setTimeout> } | null = null; private longFired = false;
  private h: TapHandlers; private o: { slop: number; dbl: number; dblDist: number; long: number };
  constructor(h: TapHandlers, o = { slop: 10, dbl: 280, dblDist: 32, long: 550 }) { this.h = h; this.o = o; }
  down(p: XY, t: number) {
    this.start = { p, t }; this.moved = false; this.longFired = false; clearTimeout(this.longT);
    if (this.h.onLong) this.longT = setTimeout(() => { if (this.start && !this.moved) { this.longFired = true; this.h.onLong!(this.start.p); } }, this.o.long);
  }
  move(p: XY) { if (this.start && !this.moved && Math.hypot(p[0] - this.start.p[0], p[1] - this.start.p[1]) > this.o.slop) { this.moved = true; clearTimeout(this.longT); } }
  /** Another finger came down or the gesture was cancelled: nothing from this touch counts. */
  cancel() { this.start = null; this.moved = true; clearTimeout(this.longT); }
  up(p: XY, t: number) {
    clearTimeout(this.longT); const s = this.start; this.start = null; if (!s || this.moved || this.longFired) return;
    const pd = this.pending;
    if (pd && t - pd.t < this.o.dbl && Math.hypot(p[0] - pd.p[0], p[1] - pd.p[1]) < this.o.dblDist) { clearTimeout(pd.timer); this.pending = null; this.h.onDouble?.(p); return; }
    if (pd) { clearTimeout(pd.timer); this.pending = null; this.h.onTap(pd.p); }
    if (!this.h.double() || !this.h.onDouble) { this.h.onTap(p); return; }
    this.pending = { p, t, timer: setTimeout(() => { this.pending = null; this.h.onTap(p); }, this.o.dbl) };
  }
}
