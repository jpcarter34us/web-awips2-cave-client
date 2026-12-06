import { GL, type View } from './gl.ts';
import { lcc, polar, azimuthal, mercator, type Proj, type XY } from './proj.ts';
import { Resource, RadarRes, zlabel, type Entry, type LoadMode, type Scene } from './resources.ts';
import { COLORS, cmapBytes } from './style.ts';
import { vcpDetail, vcpLabel } from './linestyle.ts';
import { Pinch, Taps } from './gesture.ts';
import { prefs } from './ui.ts';

export interface Scale { name: string; proj: () => Proj; lon: number; lat: number; km: number }
export const SCALES: Scale[] = [
  { name: 'N. Hemisphere', proj: () => polar(-100, 60), lon: -100, lat: 60, km: 17000 },
  { name: 'North America', proj: () => lcc(-100, 45, 30, 60), lon: -100, lat: 45, km: 9500 },
  { name: 'CONUS', proj: () => lcc(-96, 38.5, 33, 45), lon: -96, lat: 38.3, km: 5300 },
  { name: 'Northeast', proj: () => lcc(-75, 42), lon: -75, lat: 42, km: 1900 },
  { name: 'Southeast', proj: () => lcc(-83, 32.5), lon: -83, lat: 32.5, km: 2000 },
  { name: 'Great Lakes', proj: () => lcc(-86, 43.5), lon: -86, lat: 43.5, km: 1900 },
  { name: 'Southern Plains', proj: () => lcc(-98, 34), lon: -98, lat: 34, km: 1900 },
  { name: 'Northern Plains', proj: () => lcc(-99, 45), lon: -99, lat: 45, km: 1900 },
  { name: 'Southwest', proj: () => lcc(-112, 35), lon: -112, lat: 35, km: 2000 },
  { name: 'Northwest', proj: () => lcc(-118, 45), lon: -118, lat: 45, km: 1900 },
  { name: 'Alaska', proj: () => polar(-152, 60), lon: -152, lat: 62.5, km: 4200 },
  { name: 'Hawaii', proj: () => mercator(-157, 20), lon: -157.5, lat: 20.5, km: 1300 },
  { name: 'Puerto Rico', proj: () => mercator(-66, 18), lon: -66.3, lat: 18.2, km: 900 },
  { name: 'GOES East Full Disk', proj: () => azimuthal('ae', -75, 0), lon: -75, lat: 0, km: 15000 },
  { name: 'Pacific', proj: () => mercator(-160, 20), lon: -160, lat: 25, km: 14000 },
];
/** Panel layouts: panel count, columns, label. */
export const LAYOUTS: [number, number, string][] = [[1, 1, 'Single panel'], [2, 2, 'Two panels (1x2)'], [4, 2, 'Four panels (2x2)'], [6, 3, 'Six panels (2x3)'], [9, 3, 'Nine panels (3x3)'], [16, 4, 'Sixteen panels (4x4)'], [36, 6, 'Thirty-six panels (6x6)']];
export const localScale = (name: string, lon: number, lat: number, km = 520): Scale => ({ name, proj: () => azimuthal('st', lon, lat), lon, lat, km });

/** An interactive overlay; the first whose down() returns true owns the drag. */
export interface Tool { draw(s: Scene): void; down(e: PointerEvent, ll: XY, px: XY): boolean; move(e: PointerEvent, ll: XY, px: XY): void; up(): void }
/** One editor pane: 1 to 36 synchronized map panels (see LAYOUTS) with a shared loop. */
export class Display {
  el = document.createElement('div'); private cv = document.createElement('canvas'); private ov = document.createElement('canvas');
  private leg = document.createElement('div'); private bar = document.createElement('div');
  gl: GL; proj!: Proj; scale!: Scale; cx = 0; cy = 0; mpp = 1000; // metres per css px
  res: Resource[] = []; panels = 1; loadPanel = -1; frames: Entry[] = []; idx = 0; nFrames = 12; mode: LoadMode = 'Valid time seq';
  looping = false; fwd = 5; firstDwell = .7; lastDwell = 1.2; private acc = 0; legendMode: 'products' | 'simple' | 'maps' = 'products';
  sampling = false; mouse: XY | null = null; private dirty = true; private last = 0; private dpr = 1; onChange = () => { }; onStatus = (_: string) => { };
  tools: Tool[] = []; private active: Tool | null = null;
  onLegendMenu: (r: Resource, x: number, y: number) => void = () => { }; onMapMenu: (x: number, y: number, panel: number, ll: XY) => void = () => { }; interactive = true;
  onPoint: ((lon: number, lat: number, px: XY) => void) | null = null;
  /** Double-click / double tap on the map; return true when it was handled (e.g. opened a hazard's text). */
  onDouble: ((lon: number, lat: number) => boolean) | null = null;
  constructor(public name: string) {
    this.el.className = 'display'; this.leg.className = 'legends'; this.bar.className = 'cbars'; this.ov.className = 'overlay';
    this.el.append(this.cv, this.ov, this.bar, this.leg); this.gl = new GL(this.cv);
    this.setScale(SCALES[2]); this.wire();
    new ResizeObserver(() => this.resize()).observe(this.el);
    const tick = (t: number) => { this.step(t); requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  }
  /** Product chosen as the time match basis; null means automatic (the first product loaded). */
  timeBase: Resource | null = null;
  get base() {
    const ok = (r: Resource) => r.kind !== 'map' && r.entries.length > 0 && !r.error;
    if (this.timeBase && this.res.includes(this.timeBase) && ok(this.timeBase)) return this.timeBase;
    const c = this.res.filter(ok); return c.find(r => !r.timeless) ?? c[0]; // overlays such as warnings never set the time base on their own
  }
  /** Lazy matching: other products hold their latest frame at or before the loop time instead of blanking. */
  lazy = false;
  setBase(r: Resource | null) { this.timeBase = r; this.rebuild(true); }
  redraw = () => { this.dirty = true; };
  setScale(s: Scale) {
    const old = this.proj?.key; this.scale = s; this.proj = s.proj(); if (old !== this.proj.key) this.res.forEach(r => r.reproject(this.gl));
    [this.cx, this.cy] = this.proj.fwd(s.lon, s.lat); this.fit(); this.redraw(); this.onChange();
  }
  private rects() {
    const w = this.el.clientWidth, h = this.el.clientHeight, n = this.panels, cols = LAYOUTS.find(l => l[0] === n)?.[1] ?? Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols), W = w / cols, H = h / rows;
    return Array.from({ length: n }, (_, i) => ({ x: (i % cols) * W, y: Math.floor(i / cols) * H, w: W, h: H }));
  }
  /** Centre and width of the current view (first panel). */
  viewNow() { const [lon, lat] = this.proj.inv(this.cx, this.cy); return { lon, lat, km: Math.round(this.mpp * this.rects()[0].w / 1000) }; }
  fit() { const r = this.rects()[0]; if (r.w > 0 && r.h > 0) this.mpp = Math.max(this.scale.km * 1000 / r.w, this.scale.km * 620 / r.h); }
  private resize() {
    const first = this.cv.width < 10 || !this.cv.dataset.ready; this.dpr = Math.min(2, devicePixelRatio || 1);
    const w = this.el.clientWidth, h = this.el.clientHeight; if (!w || !h) return; const ow = +(this.cv.dataset.w || w);
    for (const c of [this.cv, this.ov]) { c.width = Math.round(w * this.dpr); c.height = Math.round(h * this.dpr); }
    if (first) { this.cv.dataset.ready = '1'; this.fit(); } else this.mpp *= ow / w; // keep the same area when swapping panes
    this.cv.dataset.w = String(w); this.redraw();
  }
  setPanels(n: number) { const o = this.rects()[0].w; this.panels = n; this.el.classList.toggle('dense', n >= 9); this.loadPanel = -1; this.mpp *= o / this.rects()[0].w; this.redraw(); this.onChange(); }
  // ------------------------------------------------------------ resources
  async add(r: Resource) {
    if (r.kind === 'map') { const i = this.res.findIndex(x => x.kind !== 'map'); this.res.splice(i < 0 ? this.res.length : i, 0, r); }
    else { r.panel = this.panels > 1 ? this.loadPanel : -1; if (r.kind === 'graphic') r.color = this.nextColor(r); this.res.push(r); r.mode = this.mode; }
    this.redraw(); this.onChange(); await this.refreshOne(r, true);
  }
  private nextColor(r: Resource) { if (r.timeless || r.ownColor) return r.color; const used = new Set(this.res.filter(x => x.kind === 'graphic').map(x => x.color)); return COLORS.find(c => !used.has(c)) ?? COLORS[0]; }
  private async refreshOne(r: Resource, isNew = false) {
    await r.refresh(this.nFrames, this.frames[this.idx]?.valid);
    if (!this.res.includes(r)) return;
    if (r.error) this.onStatus(`${r.name || 'Product'}: ${r.error}`);
    if (r.kind !== 'map' && (this.base === r || !this.frames.length)) this.rebuild(isNew);
    this.redraw(); this.onChange();
  }
  async refreshAll() { for (const r of this.res) if (r.kind !== 'map') await this.refreshOne(r); }
  rebuild(reset = false) {
    const b = this.base, atEnd = this.idx >= this.frames.length - 1, cur = this.frames[this.idx]; this.frames = b ? [...b.entries] : [];
    const obsLike = this.frames.every(f => f.fcst === 0);
    if (reset || (obsLike && atEnd)) this.idx = obsLike ? Math.max(0, this.frames.length - 1) : 0;
    else { const i = cur ? this.frames.findIndex(f => f.ref === cur.ref && f.fcst === cur.fcst) : -1; this.idx = i >= 0 ? i : Math.min(this.idx, Math.max(0, this.frames.length - 1)); }
    this.redraw(); this.onChange();
  }
  remove(r: Resource) { const b = this.base; if (r === this.timeBase) this.timeBase = null; r.dispose(this.gl); this.res = this.res.filter(x => x !== r); if (b === r) this.rebuild(true); this.redraw(); this.onChange(); }
  clear(which: 'all' | 'graphics' = 'all') { for (const r of this.res.filter(r => r.kind !== 'map' && (which === 'all' || r.kind === 'graphic'))) this.remove(r); if (!this.frames.length) this.looping = false; }
  async setMode(m: LoadMode) { this.mode = m; this.onChange(); }
  async setFrames(n: number) { this.nFrames = n; await this.refreshAll(); this.rebuild(); }
  move(r: Resource, d: number) { const i = this.res.indexOf(r), j = i + d; if (j < 0 || j >= this.res.length) return; [this.res[i], this.res[j]] = [this.res[j], this.res[i]]; this.redraw(); }
  async stepTilt(d: number) { const rs = this.res.filter((r): r is RadarRes => r instanceof RadarRes && r.stepTilt(d)); for (const r of rs) await this.refreshOne(r); this.redraw(); return rs.length > 0; }
  /** Time matching against the frame's valid time. */
  entryFor(r: Resource): Entry | undefined {
    if (r.kind === 'map') return r.entries[0]; const f = this.frames[this.idx]; if (!f || !r.entries.length) return r === this.base ? undefined : r.entries[r.entries.length - 1];
    if (r === this.base) return f; if (r.timeless) return r.entries[0];
    if (this.lazy) {
      let held: Entry | undefined, near = r.entries[0];
      for (const e of r.entries) { if (e.valid <= f.valid && (!held || e.valid > held.valid)) held = e; if (Math.abs(e.valid - f.valid) < Math.abs(near.valid - f.valid)) near = e; }
      return held ?? near; // nothing earlier yet: show the nearest, even if newer
    }
    const gaps = r.entries.slice(1).map((e, i) => Math.abs(e.valid - r.entries[i].valid)), gap = gaps.length ? Math.min(...gaps) : 3600e3;
    let best: Entry | undefined, bd = Math.max(10 * 60e3, gap * .75); for (const e of r.entries) { const d = Math.abs(e.valid - f.valid); if (d < bd) { bd = d; best = e; } }
    return best;
  }
  // ------------------------------------------------------------ loop
  setFrame(i: number) { if (!this.frames.length) return; this.idx = (i + this.frames.length) % this.frames.length; this.redraw(); this.onChange(); }
  private step(t: number) {
    const dt = (t - this.last) / 1000; this.last = t;
    if (this.looping && this.frames.length > 1) {
      this.acc += dt; const end = this.idx === this.frames.length - 1, d = end ? this.lastDwell : this.idx === 0 ? this.firstDwell : 1 / (this.fwd * 1.8 + .5);
      if (this.acc >= d && this.fwd > 0) {
        this.acc = 0;
        // Skip frames still loading rather than flashing blanks.
        for (let k = 1; k <= this.frames.length; k++) { const j = (this.idx + k) % this.frames.length; if (!this.base || this.base.loaded(this.frames[j])) { this.setFrame(j); break; } }
      }
    }
    if (this.dirty && this.cv.width > 10) { this.dirty = false; this.draw(); }
  }
  private preload() {
    // Current frame first, then outwards from it.
    const order = this.frames.map((_, i) => i).sort((a, b) => Math.abs(a - this.idx) - Math.abs(b - this.idx)), keep = this.idx;
    for (const i of order) { this.idx = i; for (const r of this.res) { if (!r.visible && i !== keep) continue; const e = this.entryFor(r); if (e) r.ensure(e, () => { this.redraw(); this.onChange(); }); } }
    this.idx = keep; if (!this.frames.length) for (const r of this.res) { const e = this.entryFor(r); if (e) r.ensure(e, () => { this.redraw(); this.onChange(); }); }
  }
  // ------------------------------------------------------------ drawing
  px2m(x: number, y: number, p: { x: number; y: number; w: number; h: number }): XY { return [this.cx + (x - p.x - p.w / 2) * this.mpp, this.cy - (y - p.y - p.h / 2) * this.mpp]; }
  panelAt(x: number, y: number) { return Math.max(0, this.rects().findIndex(r => x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h)); }
  /** Screen position of a point in the panel under px. */
  toPx(lon: number, lat: number, px: XY): XY { const r = this.rects()[this.panelAt(...px)], q = this.proj.fwd(lon, lat); return [r.x + r.w / 2 + (q[0] - this.cx) / this.mpp, r.y + r.h / 2 - (q[1] - this.cy) / this.mpp]; }
  llAt(x: number, y: number): XY { return this.proj.inv(...this.px2m(x, y, this.rects()[this.panelAt(x, y)])); }
  private draw() {
    this.preload(); const g = this.gl.g, d = this.dpr, H = this.cv.height, c = this.ov.getContext('2d')!;
    g.disable(g.SCISSOR_TEST); g.clearColor(0, 0, 0, 1); g.clear(g.COLOR_BUFFER_BIT); c.setTransform(d, 0, 0, d, 0, 0); c.clearRect(0, 0, this.el.clientWidth, this.el.clientHeight);
    const rects = this.rects(); g.enable(g.SCISSOR_TEST);
    rects.forEach((r, pi) => {
      const x = Math.round(r.x * d), w = Math.round(r.w * d), h = Math.round(r.h * d), y = H - Math.round(r.y * d) - h; g.viewport(x, y, w, h); g.scissor(x, y, w, h);
      const view: View = { cx: this.cx, cy: this.cy, mpp: this.mpp / d, w, h };
      const s: Scene = {
        gl: this.gl, proj: this.proj, view, dpr: d, ctx: c, valid: this.frames[this.idx]?.valid ?? Date.now(), x0: r.x, y0: r.y, w: r.w, h: r.h, redraw: this.redraw,
        toPx: (lo, la) => { const p = this.proj.fwd(lo, la); return [r.x + r.w / 2 + (p[0] - this.cx) / this.mpp, r.y + r.h / 2 - (p[1] - this.cy) / this.mpp]; },
        toLL: (a, b) => this.proj.inv(...this.px2m(a, b, r)),
      };
      const list = this.res.filter(q => q.visible && (q.panel < 0 || q.panel === pi || q.panel >= this.panels)).map(q => ({ q, e: this.entryFor(q) })).map(o => ({ ...o, p: o.q.payload(o.e) })).filter(o => o.p !== undefined && o.e);
      const rank = (q: Resource) => q.kind === 'image' ? 0 : q.kind === 'map' ? 1 : 2;
      list.sort((a, b) => rank(a.q) - rank(b.q));
      c.save(); c.beginPath(); c.rect(r.x, r.y, r.w, r.h); c.clip();
      for (const o of list) try { o.q.drawGL(s, o.p, o.e!); o.q.drawOverlay(s, o.p, o.e!); } catch (e) { o.q.error = (e as Error).message; console.error(o.q.name, e); }
      for (const t of this.tools) t.draw(s);
      const cp = this.cursorAt(); if (cp && this.interactive) this.drawCursor(c, r, pi, list, s, cp);
      c.restore();
      if (this.panels > 1) { c.strokeStyle = '#666'; c.lineWidth = 1; c.strokeRect(r.x + .5, r.y + .5, r.w - 1, r.h - 1); if (this.loadPanel === pi) { c.fillStyle = '#ff0'; c.font = 'bold 18px system-ui'; c.textAlign = 'left'; c.textBaseline = 'alphabetic'; c.fillText('L', r.x + 8, r.y + r.h - 10); } }
    });
    g.disable(g.SCISSOR_TEST); this.drawLegends(rects);
  }
  /**
   * Mobile layout's centre sampling: with Sample on, a crosshair stays fixed in the middle of the first
   * panel and the readout is for whatever is under it, so panning and zooming move the sample point.
   */
  fixedSample = false;
  get centreSampling() { return this.fixedSample && this.sampling; }
  /** Where the sample readout is taken: the fixed centre, a pinned point or the mouse. */
  /** Hand a double-click to onDouble: at the centre crosshair when that is what is sampling, else where it happened. */
  private dblAt(p: XY) { const q = this.centreSampling ? this.cursorAt()! : p, ll = this.llAt(...q); return Number.isFinite(ll[0]) && !!this.onDouble?.(ll[0], ll[1]); }
  private cursorAt(): XY | null { if (!this.centreSampling) return this.mouse; const r = this.rects()[0]; return [r.x + r.w / 2, r.y + r.h / 2]; }
  private drawCursor(c: CanvasRenderingContext2D, r: { x: number; y: number; w: number; h: number }, pi: number, list: { q: Resource; p: any; e?: Entry }[], s: Scene, m: XY) {
    const rs = this.rects(), mp = this.panelAt(...m), ox = m[0] - rs[mp].x + r.x, oy = m[1] - rs[mp].y + r.y, fixed = this.centreSampling;
    if (fixed) {
      // A large crosshair with a gap, so the data right under it stays visible.
      const arm = (a: number, b: number) => { c.moveTo(ox + a, oy); c.lineTo(ox + b, oy); c.moveTo(ox - a, oy); c.lineTo(ox - b, oy); c.moveTo(ox, oy + a); c.lineTo(ox, oy + b); c.moveTo(ox, oy - a); c.lineTo(ox, oy - b); };
      c.beginPath(); arm(5, 20); c.strokeStyle = '#000'; c.lineWidth = 4; c.stroke(); c.beginPath(); arm(5, 20); c.strokeStyle = '#fff'; c.lineWidth = 1.6; c.stroke();
      c.beginPath(); c.arc(ox, oy, 1.5, 0, 7); c.fillStyle = '#fff'; c.fill();
      if (pi === 0) { const ll = s.toLL(ox, oy); this.onHover(Number.isFinite(ll[0]) ? ll : null); }
    } else if (pi !== mp || this.pin) { c.strokeStyle = '#fff'; c.lineWidth = 1; c.beginPath(); c.moveTo(ox - 7, oy); c.lineTo(ox + 7, oy); c.moveTo(ox, oy - 7); c.lineTo(ox, oy + 7); c.stroke(); }
    if (!this.sampling && !this.pin && !list.some(o => o.q.hoverSample)) return; const [lon, lat] = s.toLL(ox, oy); if (!Number.isFinite(lon)) return;
    const lines = list.filter(o => o.q.kind !== 'map' && (this.sampling || !!this.pin || o.q.hoverSample)).map(o => ({ t: o.q.sample(o.p, lon, lat), col: o.q.kind === 'graphic' ? o.q.color : '#fff' })).filter(x => x.t);
    c.font = '12px "JetBrains Mono", Menlo, monospace'; c.textAlign = 'left'; c.textBaseline = 'top';
    const w = Math.max(0, ...lines.map(l => c.measureText(l.t).width));
    // Fixed crosshair: the readout sits centred under it like a tooltip.
    const x = fixed ? Math.max(r.x + 4, Math.min(r.x + r.w - w - 4, ox - w / 2)) : ox + 16 + w > r.x + r.w ? Math.max(r.x + 4, ox - w - 14) : ox + 14, y0 = fixed ? oy + 26 : oy + 8;
    lines.forEach((l, i) => { const y = y0 + i * 16; c.fillStyle = 'rgba(0,0,0,.75)'; c.fillRect(x - 3, y - 2, c.measureText(l.t).width + 6, 16); c.fillStyle = l.col; c.fillText(l.t, x, y); });
  }
  private legKey = '';
  private drawLegends(rects: { x: number; y: number; w: number; h: number }[]) {
    const rows: { pi: number; r?: Resource; t: string; col: string; off?: boolean }[] = [];
    rects.forEach((_, pi) => {
      const mine = this.res.filter(q => q.panel < 0 || q.panel === pi || q.panel >= this.panels);
      if (this.legendMode === 'maps') for (const r of mine.filter(r => r.kind === 'map')) rows.push({ pi, r, t: r.legend(), col: r.color, off: !r.visible });
      else if (this.legendMode === 'products') for (const r of mine.filter(r => r.kind !== 'map')) {
        const e = this.entryFor(r), err = r.error || r.errorFor(e);
        const t = err ? `${r.legend()}: ${err}` : !r.entries.length ? `${r.name}: loading times...` : !e ? `${r.name} No Data at this time` : r.payload(e) === undefined ? `${r.legend(e)} loading...` : r.legend(e);
        rows.push({ pi, r, t: t + (r.stale() ? '  [OLD DATA]' : '') + (r === this.timeBase ? '  [time basis]' : ''), col: err || r.stale() ? '#ff8c3a' : r.kind === 'image' ? '#ffffff' : r.color, off: !r.visible });
      } else if (this.frames[this.idx]) rows.push({ pi, t: zlabel(this.frames[this.idx].valid), col: '#ffffff' });
    });
    const key = JSON.stringify([rows.map(r => [r.pi, r.r?.id, r.t, r.col, r.off]), rects]); if (key === this.legKey) return; this.legKey = key;
    this.leg.replaceChildren(...rects.map((r, pi) => {
      const d = document.createElement('div'); d.className = 'legend'; d.style.right = `${this.el.clientWidth - r.x - r.w + 8}px`; d.style.bottom = `${this.el.clientHeight - r.y - r.h + 6}px`; d.style.maxWidth = `${r.w - 20}px`;
      for (const row of rows.filter(x => x.pi === pi)) {
        const b = document.createElement('div'); b.className = 'lrow' + (row.off ? ' off' : ''); b.textContent = row.t; b.title = row.t; if (!row.off) b.style.color = row.col;
        const R = row.r; if (R) { b.onclick = () => { R.visible = !R.visible; this.redraw(); }; b.oncontextmenu = e => { e.preventDefault(); e.stopPropagation(); this.onLegendMenu(R, e.clientX, e.clientY); }; b.onpointerdown = e => { e.stopPropagation(); this.legendHold(b, R, e); }; }
        d.append(b);
      }
      return d;
    }));
    this.bar.replaceChildren(...rects.flatMap((r, pi) => this.colorbar(r, pi) ?? []));
  }
  private colorbar(r: { x: number; y: number; w: number }, pi: number): HTMLElement | HTMLElement[] | null {
    const img = [...this.res].reverse().find(q => q.kind === 'image' && q.visible && q.style && (q.panel < 0 || q.panel === pi)); if (!img?.style || !this.interactive) return null;
    const st = img.style, W = Math.min(r.w - 20, 520), cm = cmapBytes(st.cmap), c = document.createElement('canvas'); c.className = 'cbar'; c.width = W * 2; c.height = 48; c.style.width = W + 'px';
    if (img.barCats) { // categories: each class's shades in its own segment, named
      const g = c.getContext('2d')!, n = img.barCats.length, sw = W / n; g.scale(2, 1);
      img.barCats.forEach(([i0], k) => { for (let x = 0; x < sw; x++) { const i = (i0 + Math.floor(x / sw * 32)) * 4; g.fillStyle = `rgb(${cm[i]},${cm[i + 1]},${cm[i + 2]})`; g.fillRect(k * sw + x, 0, 1.2, 48); } });
      g.setTransform(2, 0, 0, 2, 0, 0); g.font = '600 10px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle';
      img.barCats.forEach(([, t], k) => { g.lineWidth = 3; g.strokeStyle = '#000'; g.strokeText(t, (k + .5) * sw, 12); g.fillStyle = '#fff'; g.fillText(t, (k + .5) * sw, 12); });
      c.style.left = r.x + 8 + 'px'; c.style.top = r.y + 6 + 'px'; return c;
    }
    const g = c.getContext('2d')!; g.scale(2, 1); for (let x = 0; x < W; x++) { const i = Math.floor(x / W * 256) * 4; g.fillStyle = `rgba(${cm[i]},${cm[i + 1]},${cm[i + 2]},${cm[i + 3] / 255})`; g.fillRect(x, 0, 1.2, 48); }
    g.setTransform(2, 0, 0, 2, 0, 0); g.font = '600 10px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle'; const n = Math.max(3, Math.floor(W / 65));
    for (let i = 0; i < n; i++) { const f = (i + .5) / n, v = st.min + f * (st.max - st.min), t = Math.abs(st.max - st.min) > 20 ? v.toFixed(0) : v.toFixed(Math.max(1, st.dec)); g.lineWidth = 3; g.strokeStyle = '#000'; g.strokeText(t, f * W, 12); g.fillStyle = '#fff'; g.fillText(t, f * W, 12); }
    c.style.left = r.x + 8 + 'px'; c.style.top = r.y + 6 + 'px';
    // Radar: the volume coverage pattern (and clear air / precip mode) beside the bar.
    const v = img instanceof RadarRes ? img.vcp(this.entryFor(img)) : undefined, vl = vcpLabel(v);
    if (vl) { const b = document.createElement('div'); b.className = 'vcpbadge'; b.textContent = vl; b.title = vcpDetail(v); b.style.top = r.y + 6 + 'px'; if (W + 150 < r.w) b.style.left = r.x + 14 + W + 'px'; else { b.style.left = r.x + 8 + 'px'; b.style.top = r.y + 32 + 'px'; } return [c, b]; }
    return c;
  }
  // ------------------------------------------------------------ input
  /** Touch: holding a legend opens its product menu (iOS has no long-press context menu); the tap that follows is not a show/hide. */
  private legendHold(b: HTMLElement, r: Resource, e: PointerEvent) {
    if (e.pointerType !== 'touch' || !prefs.touch) return; const x = e.clientX, y = e.clientY; let fired = false;
    const t = window.setTimeout(() => { fired = true; this.onLegendMenu(r, x, y); }, 550), done = () => { clearTimeout(t); b.removeEventListener('pointerup', done); b.removeEventListener('pointercancel', done); b.removeEventListener('pointermove', mv); };
    const mv = (m: PointerEvent) => { if (Math.hypot(m.clientX - x, m.clientY - y) > 10) done(); };
    b.addEventListener('pointerup', done); b.addEventListener('pointercancel', done); b.addEventListener('pointermove', mv);
    const click = b.onclick; b.onclick = ev => { b.onclick = click; if (!fired) click?.call(b, ev); };
  }
  /** Pinned sample point (screen px) from a double tap on a touch screen; the readout stays there until a second double tap. */
  pin: XY | null = null;
  private wire() {
    let drag: { x: number; y: number; moved: boolean } | null = null, hold = 0, rdown: XY | null = null, two: { t: number } | null = null;
    const pos = (e: MouseEvent): XY => { const b = this.ov.getBoundingClientRect(); return [(e.clientX - b.left), e.clientY - b.top]; };
    const pan = (p: XY) => { if (!drag) return; if (!drag.moved && Math.hypot(p[0] - drag.x, p[1] - drag.y) < 4) return; drag.moved = true; this.cx -= (p[0] - drag.x) * this.mpp; this.cy += (p[1] - drag.y) * this.mpp; drag.x = p[0]; drag.y = p[1]; };
    // Touch: one finger pans, two pinch-zoom and pan, a tap clicks, a double tap pins a sample (or zooms),
    // a long press opens the map menu, a quick two-finger tap zooms out.
    const touch = (e: PointerEvent) => e.pointerType === 'touch' && prefs.touch, pinch = new Pinch();
    const taps = new Taps({
      double: () => prefs.dblTap !== 'off',
      onTap: p => { if (this.pin) { this.pin = this.mouse = p; this.onHover(this.llAt(...p)); this.redraw(); return; } const ll = this.llAt(...p); if (this.onPoint && Number.isFinite(ll[0])) this.onPoint(ll[0], ll[1], p); },
      onDouble: p => {
        if (this.dblAt(p)) return;
        if (prefs.dblTap === 'zoom') { this.zoom(.5, p); return; }
        this.pin = this.pin ? null : p; this.mouse = this.pin; this.onHover(this.pin && this.llAt(...this.pin)); this.redraw(); this.onChange();
      },
      onLong: p => { drag = null; const b = this.ov.getBoundingClientRect(); if (navigator.vibrate) navigator.vibrate(15); this.onMapMenu(b.left + p[0], b.top + p[1], this.panelAt(...p), this.llAt(...p)); },
    });
    this.ov.addEventListener('contextmenu', e => e.preventDefault());
    this.ov.addEventListener('dblclick', e => { if (this.interactive && !this.active) this.dblAt(pos(e)); });
    this.ov.addEventListener('pointerdown', e => {
      if (!this.interactive) return; const p = pos(e); try { this.ov.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ } (document.activeElement as HTMLElement)?.blur?.();
      if (touch(e)) {
        pinch.down(e.pointerId, p);
        if (pinch.n >= 2) { taps.cancel(); if (this.active) { this.active.up(); this.active = null; } drag = null; two = { t: e.timeStamp }; return; }
        if ((this.active = this.tools.find(t => t.down(e, this.llAt(...p), p)) ?? null)) { this.redraw(); return; }
        taps.down(p, e.timeStamp); drag = { x: p[0], y: p[1], moved: false }; return;
      }
      if (e.button === 2) { rdown = p; hold = window.setTimeout(() => { hold = 0; rdown = null; this.onMapMenu(e.clientX, e.clientY, this.panelAt(...p), this.llAt(...p)); }, 320); return; }
      if (e.button === 0 && (this.active = this.tools.find(t => t.down(e, this.llAt(...p), p)) ?? null)) { this.redraw(); return; }
      drag = { x: p[0], y: p[1], moved: false };
    });
    this.ov.addEventListener('pointermove', e => {
      if (!this.interactive) return; const p = pos(e);
      if (touch(e)) {
        if (pinch.n >= 2) { const g = pinch.move(e.pointerId, p); if (g) { this.zoom(1 / g.f, g.mid); this.cx -= g.dx * this.mpp; this.cy += g.dy * this.mpp; this.redraw(); } return; }
        pinch.move(e.pointerId, p); taps.move(p);
        if (this.active) this.active.move(e, this.llAt(...p), p); else pan(p);
        this.redraw(); return;
      }
      this.mouse = p; const ll = this.llAt(...p); this.onHover(ll);
      if (this.active) this.active.move(e, ll, p);
      else pan(p);
      if (drag || this.active || this.sampling || this.panels > 1 || this.tools.length || this.res.some(r => r.hoverSample && r.visible)) this.redraw();
    });
    const end = (e: PointerEvent, cancel: boolean) => {
      if (pinch.pts.has(e.pointerId)) {
        const wasTwo = pinch.n >= 2; pinch.up(e.pointerId);
        if (wasTwo) {
          // Both fingers down and up quickly without moving: zoom out about them.
          if (!cancel && two && e.timeStamp - two.t < 300 && pinch.travel < 12) { const o = [...pinch.pts.values()][0] ?? pos(e), q = pos(e); this.zoom(2, [(o[0] + q[0]) / 2, (o[1] + q[1]) / 2]); }
          two = null; drag = null; return;
        }
        if (this.active) { this.active.up(); this.active = null; this.redraw(); } else if (cancel) taps.cancel(); else taps.up(pos(e), e.timeStamp);
        drag = null; return;
      }
      if (hold) { clearTimeout(hold); hold = 0; if (rdown && e.button === 2) { const o = ['products', 'simple', 'maps'] as const; this.legendMode = o[(o.indexOf(this.legendMode) + 1) % 3]; this.redraw(); this.onChange(); } rdown = null; }
      if (this.active) { this.active.up(); this.active = null; this.redraw(); }
      else if (!cancel && drag && !drag.moved && e.button === 0 && this.onPoint) { const p = pos(e), ll = this.llAt(...p); if (Number.isFinite(ll[0])) this.onPoint(ll[0], ll[1], p); }
      drag = null;
    };
    this.ov.addEventListener('pointerup', e => end(e, false));
    this.ov.addEventListener('pointercancel', e => end(e, true));
    this.ov.addEventListener('pointerleave', e => { if (e.pointerType === 'touch' && prefs.touch) return; this.mouse = null; this.redraw(); this.onHover(null); });
    this.ov.addEventListener('wheel', e => {
      if (!this.interactive) return; e.preventDefault(); const p = pos(e); this.zoom(Math.pow(1.0018, Math.max(-200, Math.min(200, e.deltaY))), p);
    }, { passive: false });
  }
  onHover: (ll: XY | null) => void = () => { };
  zoom(f: number, at?: XY) {
    const r = this.rects()[at ? this.panelAt(...at) : 0], p = at ?? [r.x + r.w / 2, r.y + r.h / 2], b = this.px2m(p[0], p[1], r); this.mpp = Math.max(8, Math.min(60000, this.mpp * f));
    const a = this.px2m(p[0], p[1], r); this.cx += b[0] - a[0]; this.cy += b[1] - a[1]; this.redraw();
  }
  /** Per-frame load state of one product, for the load activity window. */
  frameStatus(r: Resource) {
    const keep = this.idx, seen = new Set<string>(), out = { total: 0, loaded: 0, failed: 0, waiting: 0, errors: [] as string[] };
    const n = Math.max(1, this.frames.length);
    for (let i = 0; i < n; i++) {
      this.idx = i; const e = this.entryFor(r); if (!e) continue; const k = r.key(e); if (seen.has(k)) continue; seen.add(k); out.total++;
      const err = r.errorFor(e); if (err) { out.failed++; out.errors.push(err); } else if (r.payload(e) !== undefined) out.loaded++; else out.waiting++;
    }
    this.idx = keep; return out;
  }
  /** Progress of the current loop, for the status bar. */
  progress(): [number, number] { const b = this.base; return b ? [this.frames.filter(f => b.loaded(f)).length, this.frames.length] : [0, 0]; }
}
