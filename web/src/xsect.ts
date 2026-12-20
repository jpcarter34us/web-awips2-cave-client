import { bin, cachedJson, json, q, radar as getRadar, type Radar, type Time } from './api.ts';
import { beamHeight, contours, niceInterval, radarLevel } from './geom.ts';
import { CLEAR, EMPTY, between, halfWidth } from './rxcalc.ts';
import { dest, distAz, type XY } from './proj.ts';
import { barb, selectTimes, zlabel, type Entry, type LoadMode, type Scene } from './resources.ts';
import type { Display, Tool } from './display.ts';
import { HYDRO, cm, cmapBytes, cmapNames } from './style.ts';
import { DIST_UNITS, FIELDS, HT_UNITS, KT, M_PER, distUnit, fmtDist, fmtHt, fmtHtFine, htUnit, inUnit, placeNear, placeText, snapTop, toRows, topChoices, type DistUnit, type HtUnit, type Place, type TUnit, type XS } from './xscalc.ts';
import { field, h, onPrefs, prefs, select, win, type Win } from './ui.ts';
import { FULL, boxSpan, isFull, panSpan, zoomSpan, type Span } from './plotcalc.ts';
import { Pinch, Taps } from './gesture.ts';

export interface Baseline { a: XY; b: XY }
/** Radar section: tilt values sampled at n points along the line. */
interface RX { n: number; lon: number[]; lat: number[]; rng: number[]; along: number; elevs: number[]; vals: Float32Array[]; site: string; times: number[]; vcp: number; prod: string }
/** A client point (from a pointer event). */
type Pt = { clientX: number; clientY: number };
interface RSite { id: string; name: string; lat: number; lon: number; tdwr?: boolean }
const KFT = 304.8;
/** Tilted radar products a section can show. min/max span the colour table; cat: classes, not values. */
interface RProd { name: string; code: number; tdwr?: number; unit: string; cmap: string; min: number; max: number; dec: number; ticks: number[]; cat?: boolean }
export const RX_PRODS: Record<string, RProd> = {
  z: { name: 'Reflectivity', code: 153, tdwr: 180, unit: 'dBZ', cmap: 'Radar/8 bit Refl', min: -32, max: 95.5, dec: 1, ticks: [10, 20, 30, 40, 50, 60, 70] },
  v: { name: 'Velocity', code: 154, tdwr: 182, unit: 'kt', cmap: 'Radar/8 bit Vel', min: -125.4, max: 122.5, dec: 0, ticks: [-100, -50, -25, 0, 25, 50, 100] },
  zdr: { name: 'Differential Refl (ZDR)', code: 159, unit: 'dB', cmap: 'Radar/DualPol/Differential Refl', min: -8, max: 7.94, dec: 2, ticks: [-4, -2, 0, 2, 4, 6] },
  cc: { name: 'Correlation Coeff (CC)', code: 161, unit: '', cmap: 'Radar/DualPol/Correlation Coeff', min: .2017, max: 1.0517, dec: 3, ticks: [.3, .5, .7, .8, .9, .95, 1] },
  kdp: { name: 'Specific Diff Phase (KDP)', code: 163, unit: '°/km', cmap: 'Radar/DualPol/Spec Differential Phase', min: -2.15, max: 10.6, dec: 2, ticks: [-2, 0, 2, 4, 6, 8, 10] },
  hc: { name: 'Hydrometeor Class (HC)', code: 165, unit: '', cmap: 'Radar/DualPol/Hydrometeor Class', min: 0, max: 255, dec: 0, ticks: [], cat: true },
};
export const XS_MODELS: [string, string][] = [['RAP13', 'RAP (13 km)'], ['GFS20', 'GFS (20 km)'], ['GFS1p0', 'GFS Global (1°)'], ['AIGFS', 'AIGFS'], ['RRFS-NA', 'RRFS North America'], ['HRRR', 'HRRR'], ['RTMA', 'RTMA (surface analysis)']];
export type XsPlace = 'dock' | 'float' | 'window';
/** Surface analyses: no levels, so the section is a trace of each field along the line. */
const SFC_MODELS = new Set(['RTMA']);
/** A surface trace: fields sampled at n points (T, Td °C; u, v, gust kt; rh, sky %; vis m; p mb; z m). */
interface SX { sfc: true; n: number; lon: Float32Array; lat: Float32Array; length: number; model: string; ref: number; f: Record<string, Float32Array> }
/** Surface trace strips: label and the fields each needs. */
const STRIPS: Record<string, { name: string; need: string[] }> = {
  temp: { name: 'Temperature and dewpoint', need: ['T'] }, wind: { name: 'Wind and gusts', need: ['u', 'v'] }, rh: { name: 'Relative humidity', need: ['rh'] },
  vis: { name: 'Visibility', need: ['vis'] }, sky: { name: 'Sky cover', need: ['sky'] }, p: { name: 'Surface pressure', need: ['p'] }, z: { name: 'Elevation', need: ['z'] },
};
async function loadSfc(path: string): Promise<SX> {
  const { h: H, buf, off } = await bin(path); let o = off; const take = (n: number) => { const a = new Float32Array(buf, o, n); o += n * 4; return a; };
  const x: SX = { sfc: true, n: H.n, length: H.length, model: H.model, ref: H.ref, lon: take(H.n), lat: take(H.n), f: {} }; for (const p of H.fields as string[]) { const a = take(H.n); if (a.some(v => v === v)) x.f[p] = a; } return x;
}
let placesP: Promise<Place[]> | null = null;
/** Named places (WarnGen's list), biggest first. */
const places = () => placesP ??= cachedJson<{ r: number[][][]; p: Record<string, string> }[]>('maps/city').then(fs => fs.map(f => ({ lon: f.r[0][0][0], lat: f.r[0][0][1], name: f.p.name, st: f.p.st ?? '', pop: +(f.p.population || 0) }))).catch(() => { placesP = null; return []; });
const LET = 'ABCDEFGHIJ'.split('');
const getLines = (): Record<string, Baseline> => { try { return JSON.parse(localStorage.getItem('baselines') ?? '{}'); } catch { return {}; } };
async function load(path: string): Promise<XS> {
  const { h: H, buf, off } = await bin(path); let o = off; const take = (n: number) => { const a = new Float32Array(buf, o, n); o += n * 4; return a; };
  const x: XS = { ...H, lon: take(H.n), lat: take(H.n), ps: take(H.n), f: {} }; for (const p of H.fields) { const a = take(H.n * H.levels.length); if (a.some(v => v === v)) x.f[p] = a; } return x;
}

/** Cross-section mode: a pane docked under the map, linked to a baseline drawn on it. */
export class CrossSection {
  el = h('section', { class: 'xs', 'aria-label': 'Cross section' }); private cv = h('canvas'); private msg = h('div', { class: 'sndmsg' }); private ctl = h('div', { class: 'sndctl' }); private read = h('div', { class: 'xsread' }); private note = h('div', { class: 'xsnote' });
  private d!: Display; private line!: Baseline; letter = localStorage.getItem('xsLetter') ?? 'A'; private model = localStorage.getItem('xsModel') ?? 'RAP13'; private img = 'rh'; private c1 = 'theta'; private c2 = 'none'; private barbs = true; private terrain = true; private top = 100; private sync = true; private cmap = '';
  private entries: Entry[] = []; private i = 0; private cache = new Map<string, XS | RX | SX | 'busy' | Error>();
  /** Name places under the distance labels (off by default). */
  private cities = localStorage.getItem('xsCities') === '1'; private placeList: Place[] = [];
  private strips: string[] = (() => { try { const v = JSON.parse(localStorage.getItem('xsStrips') ?? 'null'); return Array.isArray(v) ? v.filter(k => k in STRIPS) : ['temp', 'wind', 'rh', 'sky']; } catch { return ['temp', 'wind', 'rh', 'sky']; } })();
  private get sfc() { return this.src === 'model' && SFC_MODELS.has(this.model); } private seq = 0; private hover: { i: number; p: number } | null = null; private drawing = false; private playing = 0; private err = ''; private geo = { x0: 0, x1: 0, y0: 0, y1: 0 }; private ro: ResizeObserver; private t = 0;
  mode: LoadMode = 'Valid time seq'; tool: Tool; max = false;
  /** Zoom window along the line (zx) and down the plot from its top (zy), as fractions of the full section. */
  private tp = new Pinch();
  private zx: Span = FULL; private zy: Span = FULL; private drag: null | { mode: 'box' | 'pan'; x: number; y: number; mx: number; my: number; zx: Span; zy: Span } = null; private unpref: () => void = () => { };
  private get zoomed() { return !isFull(this.zx) || !isFull(this.zy); }
  private resetZoom() { const was = this.zoomed; this.zx = FULL; this.zy = FULL; if (was) this.controls(); this.draw(); }
  /** Fractions of the plot box under a client point. */
  private frac(e: MouseEvent): [number, number] { const g = this.geo, b = this.cv.getBoundingClientRect(); return [(e.clientX - b.left - g.x0) / (g.x1 - g.x0), (e.clientY - b.top - g.y0) / (g.y1 - g.y0)]; }
  private wireZoom() {
    const ok = (f: [number, number]) => prefs.plotZoom && !!this.data() && f[0] >= 0 && f[0] <= 1 && f[1] >= 0 && f[1] <= 1, cv = this.cv;
    const set = (zx: Span, zy: Span) => { const was = this.zoomed; this.zx = zx; this.zy = zy; if (was !== this.zoomed) this.controls(); this.draw(); };
    // Wheel zooms about the cursor; dragging pans, or draws a zoom box with the Box zoom tool (shift swaps them); double-click resets.
    cv.addEventListener('wheel', e => { const f = this.frac(e); if (!ok(f)) return; e.preventDefault(); const k = Math.exp(-Math.max(-300, Math.min(300, e.deltaY)) * .0025); set(zoomSpan(this.zx, k, f[0], .01), zoomSpan(this.zy, k, f[1], .03)); }, { passive: false });
    // Touch: tap for the readout, two fingers pinch-zoom and pan, double tap resets the zoom.
    const tp = this.tp, taps = new Taps({ double: () => true, onTap: () => { }, onDouble: () => { if (this.zoomed) this.resetZoom(); } }), isTouch = (e: PointerEvent) => e.pointerType === 'touch' && prefs.touch;
    cv.onpointercancel = e => { tp.up(e.pointerId); taps.cancel(); this.drag = null; };
    cv.addEventListener('pointerdown', e => {
      if (!isTouch(e)) return; const b = cv.getBoundingClientRect(), p: [number, number] = [e.clientX - b.left, e.clientY - b.top]; tp.down(e.pointerId, p); cv.setPointerCapture(e.pointerId);
      this.pt = { clientX: e.clientX, clientY: e.clientY };
      if (tp.n >= 2) { this.drag = null; taps.cancel(); e.stopImmediatePropagation(); } else taps.down(p, e.timeStamp);
      this.draw(); this.d.redraw();
    });
    cv.addEventListener('pointerup', e => {
      if (!tp.pts.has(e.pointerId)) return; const b = cv.getBoundingClientRect(), two = tp.n >= 2; tp.up(e.pointerId);
      if (two) { this.drag = null; e.stopImmediatePropagation(); return; } taps.up([e.clientX - b.left, e.clientY - b.top], e.timeStamp);
    });
    cv.onpointerdown = e => { if (tp.n >= 2) return; const f = this.frac(e); if (e.button !== 0 || !ok(f)) return; cv.setPointerCapture(e.pointerId); this.drag = { mode: prefs.dragBox !== e.shiftKey ? 'box' : 'pan', x: f[0], y: f[1], mx: f[0], my: f[1], zx: this.zx, zy: this.zy }; };
    cv.onpointerup = () => {
      const d = this.drag; this.drag = null; if (!d) return; const g = this.geo, wpx = (g.x1 - g.x0) * Math.abs(d.mx - d.x), hpx = (g.y1 - g.y0) * Math.abs(d.my - d.y);
      if (d.mode === 'box' && wpx > 8 && hpx > 8) set(boxSpan(this.zx, d.x, d.mx, .01), boxSpan(this.zy, d.y, d.my, .03)); else this.draw();
    };
    cv.ondblclick = () => { if (this.zoomed) this.resetZoom(); };
    this.unpref = onPrefs(() => { if (!prefs.plotZoom) this.resetZoom(); this.controls(); });
  }
  /** Section fractions (0..1 along the line, 0..1 down from the top) for a fraction of the plot box. */
  private fx(f: number) { return this.zx[0] + f * (this.zx[1] - this.zx[0]); }
  private fy(f: number) { return this.zy[0] + f * (this.zy[1] - this.zy[0]); }
  /** Plot box pixel for section fractions. */
  private px(a: number) { const g = this.geo; return g.x0 + (g.x1 - g.x0) * (a - this.zx[0]) / (this.zx[1] - this.zx[0]); }
  private py(a: number) { const g = this.geo; return g.y0 + (g.y1 - g.y0) * (a - this.zy[0]) / (this.zy[1] - this.zy[0]); }
  private boxDraw(c: CanvasRenderingContext2D) {
    const d = this.drag, g = this.geo;
    this.cv.style.cursor = d?.mode === 'pan' ? 'grabbing' : prefs.plotZoom && !prefs.dragBox && this.zoomed ? 'grab' : 'crosshair';
    if (d?.mode === 'box') { const X = (f: number) => g.x0 + f * (g.x1 - g.x0), Y = (f: number) => g.y0 + f * (g.y1 - g.y0); c.fillStyle = 'rgba(255,210,74,.12)'; c.strokeStyle = '#ffd24a'; c.lineWidth = 1; c.setLineDash([4, 3]); c.fillRect(X(d.x), Y(d.y), X(d.mx) - X(d.x), Y(d.my) - Y(d.y)); c.strokeRect(X(d.x) + .5, Y(d.y) + .5, X(d.mx) - X(d.x), Y(d.my) - Y(d.y)); c.setLineDash([]); }
    if (this.zoomed) { c.font = '11px system-ui'; c.textAlign = 'right'; c.textBaseline = 'middle'; const t = `Zoomed x${(1 / (this.zx[1] - this.zx[0])).toFixed(1)} along, x${(1 / (this.zy[1] - this.zy[0])).toFixed(1)} up  (double-click to reset)`, w = c.measureText(t).width; c.fillStyle = 'rgba(0,0,0,.75)'; c.fillRect(g.x1 - w - 8, g.y0 + 2, w + 8, 16); c.fillStyle = '#ffd24a'; c.fillText(t, g.x1 - 4, g.y0 + 10); }
  }
  // ---- where the section lives: docked under the map (default), a floating panel, or its own browser window
  /** The setting (kept); `where` is where it is now (a closed popup docks it until next time). */
  private placePref: XsPlace = (['float', 'window'] as const).find(v => v === localStorage.getItem('xsPlace')) ?? 'dock';
  private where: XsPlace = 'dock'; private fwin: Win | null = null; private popup: Window | null = null; private moving = false; private plot!: HTMLElement; private pro: ResizeObserver | null = null; private closing = false;
  private unload = () => this.popup?.close();
  /** Put the section where the setting says (or `to`). A blocked popup falls back to the floating panel. */
  mount(to: XsPlace = this.placePref) {
    this.moving = true;
    try {
      if (this.fwin) { const w = this.fwin; this.fwin = null; w.close(); }
      if (this.popup) { const pw = this.popup; this.popup = null; this.pro?.disconnect(); this.pro = null; removeEventListener('pagehide', this.unload); this.dock(this.el); pw.close(); }
      this.el.classList.toggle('floating', to !== 'dock'); if (to !== 'dock' && this.max) { this.max = false; this.el.classList.remove('max'); }
      if (to === 'window') {
        const W = Math.min(1100, screen.availWidth - 40), H = Math.min(520, screen.availHeight - 80), pw = window.open('', 'webcave-xsect', `popup,width=${W},height=${H}`);
        if (!pw) { this.say('The browser blocked the cross section window, so it is floating instead. Allow popups for this site to use a separate window.'); to = 'float'; this.el.classList.add('floating'); }
        else {
          const d = pw.document; d.title = 'Cross Section - Web CAVE'; d.head.replaceChildren(...[...document.head.querySelectorAll('style, link[rel="stylesheet"]')].map(n => d.importNode(n, true)));
          d.body.className = 'xswin'; d.body.replaceChildren(this.el); this.popup = pw;
          // Observers from this window do not see the popup's layout, so watch it from the popup's own.
          this.pro = new (pw as unknown as typeof globalThis).ResizeObserver(() => this.draw()); this.pro.observe(this.plot); pw.addEventListener('resize', () => this.draw());
          pw.addEventListener('pagehide', () => { if (this.popup !== pw) return; this.popup = null; this.pro?.disconnect(); this.pro = null; removeEventListener('pagehide', this.unload); if (!this.closing) { this.where = 'dock'; this.el.classList.remove('floating'); this.dock(this.el); this.controls(); this.draw(); } });
          addEventListener('pagehide', this.unload);
        }
      }
      if (to === 'float') {
        const { win: w } = win('xsfloat', 'Cross Section', Math.min(1100, innerWidth - 40), Math.min(460, innerHeight - 120), () => { if (!this.moving && this.fwin === w) { this.fwin = null; this.close(); } });
        w.body.classList.add('xsbody'); w.body.replaceChildren(this.el); this.fwin = w;
      }
      if (to === 'dock') this.dock(this.el);
      this.where = to;
    } finally { this.moving = false; }
    if (this.d) { this.controls(); this.draw(); this.d.redraw(); }
  }
  constructor(private onClose: () => void, private dock: (el: HTMLElement) => void, private say: (t: string) => void = () => { }) {
    const grip = h('div', { class: 'xsgrip', title: 'Drag to resize' }), plot = this.plot = h('div', { class: 'sndplot' }, this.cv, this.msg, this.read, this.note); this.el.append(grip, this.ctl, plot); this.el.style.height = Math.round(innerHeight * .45) + 'px';
    grip.onpointerdown = e => { grip.setPointerCapture(e.pointerId); grip.onpointermove = m => { this.el.style.height = Math.max(170, Math.min(innerHeight - 180, this.el.getBoundingClientRect().bottom - m.clientY)) + 'px'; }; grip.onpointerup = () => { grip.onpointermove = null; }; };
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(plot);
    this.cv.onpointermove = e => {
      const tp = this.tp;
      if (tp.pts.has(e.pointerId)) {
        const b = this.cv.getBoundingClientRect(), p: [number, number] = [e.clientX - b.left, e.clientY - b.top];
        if (tp.n >= 2) {
          const m = tp.move(e.pointerId, p), g = this.geo; if (!m || !prefs.plotZoom || !this.data()) return; const w = g.x1 - g.x0, hh = g.y1 - g.y0;
          // Zoom about where the fingers were, then follow them.
          const was = this.zoomed; this.zx = panSpan(zoomSpan(this.zx, m.f, (m.mid[0] - m.dx - g.x0) / w, .01), -m.dx / w); this.zy = panSpan(zoomSpan(this.zy, m.f, (m.mid[1] - m.dy - g.y0) / hh, .03), -m.dy / hh);
          if (was !== this.zoomed) this.controls(); this.draw(); return;
        }
        tp.move(e.pointerId, p);
      }
      const d = this.drag; if (d) { [d.mx, d.my] = this.frac(e); if (d.mode === 'pan') { this.zx = panSpan(d.zx, d.x - d.mx); this.zy = panSpan(d.zy, d.y - d.my); } } this.onMove(e); }; this.cv.onpointerleave = e => { if (e.pointerType === 'touch' && prefs.touch) return; this.pt = null; this.hover = null; this.read.textContent = ''; this.draw(); this.d.redraw(); };
    this.wireZoom();
    this.tool = this.makeTool();
  }
  setModel(m: string) { this.model = m; localStorage.setItem('xsModel', m); this.src = 'model'; localStorage.setItem('xsSrc', 'model'); void this.times(); }
  // ---- radar source
  private src: 'model' | 'radar' = localStorage.getItem('xsSrc') === 'radar' ? 'radar' : 'model';
  private site = ''; private siteAuto = true; private sites: RSite[] = []; private rt: { site: string; code: number; tilts: number[]; times: number[][] } | null = null;
  private rmode: 'interp' | 'beams' = localStorage.getItem('xsRmode') === 'beams' ? 'beams' : 'interp'; private paths = true;
  /** Top of the radar section in metres (older settings kept it in kft). */
  private rtop = +(localStorage.getItem('xsRtopM') ?? +(localStorage.getItem('xsRtop') ?? 30) * KFT);
  /** Distance and height units: miles and kft unless changed. */
  private dunit: DistUnit = distUnit(localStorage.getItem('xsDist')); private hunit: HtUnit = htUnit(localStorage.getItem('xsHt'));
  /** Temperature unit for temperature and dewpoint fields. */
  private tunit: TUnit = localStorage.getItem('xsTemp') === 'F' ? 'F' : 'C';
  /** Distance and height unit pickers for the control bar. */
  private units() {
    return field('Units', h('span', { style: 'display:inline-flex;gap:4px' },
      select(DIST_UNITS, this.dunit, v => { this.dunit = distUnit(v); localStorage.setItem('xsDist', this.dunit); this.controls(); this.draw(); }),
      select(HT_UNITS, this.hunit, v => { this.hunit = htUnit(v); localStorage.setItem('xsHt', this.hunit); this.rtop = snapTop(this.rtop, this.hunit); this.controls(); this.draw(); })));
  }
  private fld(k: string) { const f = FIELDS[k]; return f && inUnit(f, this.tunit); }
  private rprod = RX_PRODS[localStorage.getItem('xsRprod') ?? ''] ? localStorage.getItem('xsRprod')! : 'z';
  /** Product code at the current site, or 0 when this kind of radar does not make it. */
  private rcode() { const p = RX_PRODS[this.rprod]; return this.sites.find(x => x.id === this.site)?.tdwr ? p.tdwr ?? 0 : p.code; }
  /** Show reflectivity from a radar's tilts instead of a model. */
  setRadar(site?: string, prod?: string) { if (prod && RX_PRODS[prod]) { this.rprod = prod; localStorage.setItem('xsRprod', prod); } this.src = 'radar'; localStorage.setItem('xsSrc', 'radar'); if (site) { this.site = site; this.siteAuto = false; } void this.times(); }
  private nearestSites() {
    const l = this.line, [L, az] = distAz(...l.a, ...l.b), pts = [0, .25, .5, .75, 1].map(f => dest(...l.a, az, L * f));
    return this.sites.map(s => ({ s, d: Math.min(...pts.map(p => distAz(s.lon, s.lat, ...p)[0])) })).sort((a, b) => a.d - b.d);
  }
  attach(d: Display) {
    if (this.d) this.d.tools = this.d.tools.filter(t => t !== this.tool); this.d = d; d.tools.push(this.tool);
    if (!this.line) { const s = getLines()[this.letter]; this.line = s ?? this.across(90); void this.newLine(false); } d.redraw();
  }
  close() { if (this.closing) return; this.closing = true; const fw = this.fwin; this.fwin = null; fw?.close(); this.popup?.close(); this.popup = null; this.pro?.disconnect(); removeEventListener('pagehide', this.unload); clearInterval(this.playing); this.ro.disconnect(); this.unpref(); this.d.tools = this.d.tools.filter(t => t !== this.tool); this.d.redraw(); this.el.remove(); this.onClose(); }
  private across(az: number): Baseline { const w = this.d.el.clientWidth, H = this.d.el.clientHeight, [lo, la] = this.d.llAt(w / 2, H / 2), L = Math.max(60e3, Math.min(3000e3, this.d.mpp * Math.min(w, H * 1.5) * .35)); return { a: dest(lo, la, az + 180, L), b: dest(lo, la, az, L) }; }
  private setLine(l: Baseline) { this.line = l; void this.newLine(); }
  private async newLine(save = true) {
    if (save) { const s = getLines(); s[this.letter] = this.line; localStorage.setItem('baselines', JSON.stringify(s)); }
    clearTimeout(this.t); this.cache.clear(); this.hover = null; this.zx = FULL; this.zy = FULL; this.d.redraw(); this.draw(); if (!this.entries.length || (this.src === 'radar' && this.siteAuto)) await this.times(true); else this.need();
  }
  private async times(keep = false) {
    const me = ++this.seq, old = this.entries[this.i]; this.err = ''; if (!keep) { this.entries = []; this.cache.clear(); this.zx = FULL; this.zy = FULL; } this.draw();
    try {
      let ts: Time[];
      if (this.src === 'radar') {
        if (!this.sites.length) this.sites = await cachedJson<RSite[]>('radar/sites');
        if (this.siteAuto || !this.site) this.site = this.nearestSites().find(x => !x.s.tdwr)?.s.id ?? 'ktlx';
        const code = this.rcode(), pn = RX_PRODS[this.rprod].name; if (!code) throw new Error(`TDWR sites do not make ${pn}`);
        const tilts = await cachedJson<number[]>('radar/tilts' + q({ icao: this.site, code }));
        if (!tilts.length) throw new Error(`no ${pn} tilts for ${this.site.toUpperCase()}`);
        const tt = await Promise.all(tilts.map(t => json<Time[]>('radar/times' + q({ icao: this.site, code, tilt: t })).then(a => a.map(x => x[0])).catch(() => [] as number[])));
        if (me !== this.seq) return; this.rt = { site: this.site, code, tilts, times: tt }; ts = tt[0].map(t => [t, 0] as Time);
      } else ts = await json<Time[]>('grid/times' + q({ model: this.model, param: 'T', level: this.sfc ? '2.0FHAG' : '500.0MB' }));
      if (me !== this.seq) return;
      this.entries = selectTimes(ts, this.mode, 64); if (!this.entries.length) throw new Error('no times available'); const k = old ? this.entries.findIndex(e => e.ref === old.ref && e.fcst === old.fcst) : -1; this.i = k >= 0 ? k : this.sfc ? this.entries.length - 1 : 0; if (this.sync && k < 0) this.match(); // an analysis starts at its newest hour
    } catch (e) { if (me === this.seq) this.err = (e as Error).message; }
    this.controls(); this.need(); this.draw();
  }
  refresh() { if (this.entries.length) void this.times(true); }
  private key(e: Entry) { return this.src === 'radar' ? `R/${this.site}/${this.rprod}/${e.ref}` : `${this.model}/${e.ref}/${e.fcst}`; }
  private need(e = this.entries[this.i], cb?: () => void) {
    if (!e) return; const k = this.key(e), l = this.line, have = this.cache.get(k); if (have && !(have instanceof Error)) return; this.cache.set(k, 'busy'); this.draw();
    const done = (v: XS | RX | SX | Error) => { if (this.line !== l || this.cache.get(k) !== 'busy') return; this.cache.set(k, v); this.draw(); cb?.(); };
    if (this.src === 'radar') { this.loadRadar(e, l).then(done, x => done(x as Error)); return; }
    const args = q({ model: this.model, lat1: l.a[1].toFixed(2), lon1: l.a[0].toFixed(2), lat2: l.b[1].toFixed(2), lon2: l.b[0].toFixed(2), ref: e.ref, fcst: e.fcst });
    if (this.sfc) { loadSfc('xsect/sfc' + args).then(done, x => done(x as Error)); return; }
    load('xsect' + args).then(done, x => done(x as Error));
  }
  /** Follow the map's frame by valid time. */
  private match() { const v = this.d.frames[this.d.idx]?.valid; if (v === undefined || !this.entries.length) return false; let b = 0; this.entries.forEach((e, i) => { if (Math.abs(e.valid - v) < Math.abs(this.entries[b].valid - v)) b = i; }); if (b === this.i || Math.abs(this.entries[b].valid - v) > 3 * 3600e3) return false; this.i = b; return true; }
  follow() { if (this.sync && !this.playing && this.match()) { this.controls(); this.need(); this.draw(); } }
  private go(i: number) { if (!this.entries.length) return; this.i = (i + this.entries.length) % this.entries.length; this.controls(); this.need(); this.draw(); }
  private play() {
    if (this.playing) { clearInterval(this.playing); this.playing = 0; this.controls(); return; }
    const n = Math.min(24, this.entries.length); let j = 0; const next = () => { while (j < n) { const e = this.entries[j++]; if (this.cache.get(this.key(e)) instanceof Object) continue; this.need(e, () => { if (this.playing) next(); }); return; } }; next(); next();
    this.playing = window.setInterval(() => { for (let k = 1; k <= n; k++) { const m = (this.i + k) % n, v = this.cache.get(this.key(this.entries[m])); if (v && v !== 'busy' && !(v instanceof Error)) { if (m !== this.i) { this.i = m; this.controls(); this.draw(); } return; } } }, 500); this.controls();
  }
  private controls() {
    const e = this.entries[this.i], opt = (none: boolean): [string, string][] => [...(none ? [['none', 'None'] as [string, string]] : []), ...Object.entries(FIELDS).map(([k, f]) => [k, f.name] as [string, string])], re = () => { this.controls(); this.draw(); }, btn = (t: string, l: string, f: () => void, on = false) => h('button', { title: l, 'aria-label': l, class: on ? 'on' : '', onclick: f }, t), chk = (l: string, v: boolean, f: (b: boolean) => void) => { const c = h('input', { type: 'checkbox', checked: v, onchange: () => f(c.checked) }); return h('label', { class: 'field' }, c, l); };
    const srcSel = field('Source', select([...XS_MODELS, ['radar', 'Radar tilts']], this.src === 'radar' ? 'radar' : this.model, v => v === 'radar' ? this.setRadar() : this.setModel(v)));
    const tail = [chk('Follow map time', this.sync, v => { this.sync = v; if (v) this.follow(); }), btn('◀', 'Previous time', () => this.go(this.i - 1)), btn(this.playing ? '⏸' : '⟳', 'Loop the section', () => this.play(), !!this.playing), btn('▶', 'Next time', () => this.go(this.i + 1)),
      h('span', { class: 'frame' }, e ? (this.src === 'radar' ? zlabel(e.valid) : `F${String(e.fcst / 3600).padStart(3, '0')} ${zlabel(e.valid)}`) : ''), ...(prefs.plotZoom ? [btn('⬚ Box zoom', 'Box zoom: drag a box on the section to zoom to it. Off: dragging pans. Shift-drag does the other one; the wheel always zooms.', () => { prefs.dragBox = !prefs.dragBox; }, prefs.dragBox)] : []), ...(this.zoomed ? [btn('Reset zoom', 'Back to the whole section (or double-click it)', () => this.resetZoom())] : []), ...this.placeCtl(), btn('✕', 'Close cross section', () => this.close())];
    const base = [field('Baseline', select(LET, this.letter, v => { this.letter = v; localStorage.setItem('xsLetter', v); const s = getLines()[v]; this.setLine(s ?? this.across(90)); this.controls(); })), btn('Draw', 'Draw a new baseline: press and drag on the map', () => { this.drawing = true; this.d.el.classList.add('tooling'); this.controls(); this.draw(); }, this.drawing), btn('W-E', 'West to east through the map center', () => this.setLine(this.across(90))), btn('S-N', 'South to north through the map center', () => this.setLine(this.across(0))), btn('Flip', 'Swap the two ends', () => this.setLine({ a: this.line.b, b: this.line.a }))];
    const cityChk = chk('Cities', this.cities, v => { this.cities = v; localStorage.setItem('xsCities', v ? '1' : '0'); if (v) void this.loadPlaces(); this.draw(); });
    cityChk.title = 'Name the nearest sizeable place under each distance label, and in the readout';
    if (this.sfc) {
      const strips = Object.entries(STRIPS).map(([k, st]) => chk(st.name, this.strips.includes(k), v => { this.strips = v ? Object.keys(STRIPS).filter(q => q === k || this.strips.includes(q)) : this.strips.filter(q => q !== k); localStorage.setItem('xsStrips', JSON.stringify(this.strips)); this.draw(); }));
      this.ctl.replaceChildren(h('b', {}, 'Cross Section'), srcSel, ...base, field('Temp', select([['C', '°C'], ['F', '°F']], this.tunit, v => { this.tunit = v as TUnit; localStorage.setItem('xsTemp', v); this.draw(); })), this.units(), cityChk,
        h('span', { class: 'xsstrips' }, h('span', { class: 'hint' }, 'Show'), ...strips), ...tail.map(t => t));
      // An analysis has no forecast hour: the frame label is just the time.
      const fr = this.ctl.querySelector('.frame'); if (fr && e) fr.textContent = zlabel(e.valid);
      return;
    }
    if (this.src === 'radar') {
      const near = this.sites.length ? this.nearestSites().slice(0, 12) : [];
      this.ctl.replaceChildren(h('b', {}, 'Cross Section'), srcSel,
        field('Radar', select([['auto', `Nearest${this.siteAuto && this.site ? ` (${this.site.toUpperCase()})` : ''}`], ...near.map(({ s, d }) => [s.id, `${s.id.toUpperCase()} ${s.tdwr ? 'TDWR ' : ''}${fmtDist(d, this.dunit)}`] as [string, string])], this.siteAuto ? 'auto' : this.site, v => { this.siteAuto = v === 'auto'; if (!this.siteAuto) this.site = v; void this.times(); })),
        field('Product', select(Object.entries(RX_PRODS).map(([k, p]) => [k, p.name] as [string, string]), this.rprod, v => { this.rprod = v; localStorage.setItem('xsRprod', v); this.cmap = ''; void this.times(); })),
        ...base, field('Display', select([['interp', 'Interpolated'], ['beams', 'Beam by beam']], this.rmode, v => { this.rmode = v as 'interp' | 'beams'; localStorage.setItem('xsRmode', v); this.draw(); })),
        chk('Beam paths', this.paths, v => { this.paths = v; this.draw(); }), cityChk, field('Top', select(topChoices(this.hunit).map(([m, l]) => [String(m), l] as [string, string]), String(snapTop(this.rtop, this.hunit)), v => { this.rtop = +v; localStorage.setItem('xsRtopM', v); this.zy = FULL; this.controls(); this.draw(); })), this.units(), ...tail);
      return;
    }
    this.ctl.replaceChildren(h('b', {}, 'Cross Section'), srcSel,
      field('Baseline', select(LET, this.letter, v => { this.letter = v; localStorage.setItem('xsLetter', v); const s = getLines()[v]; this.setLine(s ?? this.across(90)); this.controls(); })), btn('Draw', 'Draw a new baseline: press and drag on the map', () => { this.drawing = true; this.d.el.classList.add('tooling'); this.controls(); this.draw(); }, this.drawing), btn('W-E', 'West to east through the map center', () => this.setLine(this.across(90))), btn('S-N', 'South to north through the map center', () => this.setLine(this.across(0))), btn('Flip', 'Swap the two ends', () => this.setLine({ a: this.line.b, b: this.line.a })),
      field('Image', select(opt(true), this.img, v => { this.img = v; this.cmap = ''; re(); })), field('Colormap', select([['', 'Default'], ...cmapNames().map(n => [n, n] as [string, string])], this.cmap, v => { this.cmap = v; this.draw(); })), field('Contours', select(opt(true), this.c1, v => { this.c1 = v; re(); })), select(opt(true), this.c2, v => { this.c2 = v; re(); }), field('Temp', select([['C', '°C'], ['F', '°F']], this.tunit, v => { this.tunit = v as TUnit; localStorage.setItem('xsTemp', v); this.draw(); })), this.units(), field('Top', select([['100', '100 mb'], ['200', '200 mb'], ['300', '300 mb'], ['500', '500 mb'], ['700', '700 mb']], String(this.top), v => { this.top = +v; this.zy = FULL; this.controls(); this.draw(); })), chk('Wind', this.barbs, v => { this.barbs = v; this.draw(); }), chk('Terrain', this.terrain, v => { this.terrain = v; this.draw(); }), cityChk, chk('Follow map time', this.sync, v => { this.sync = v; if (v) this.follow(); }),
      btn('◀', 'Previous time', () => this.go(this.i - 1)), btn(this.playing ? '⏸' : '⟳', 'Loop the section', () => this.play(), !!this.playing), btn('▶', 'Next time', () => this.go(this.i + 1)), h('span', { class: 'frame' }, e ? `F${String(e.fcst / 3600).padStart(3, '0')} ${zlabel(e.valid)}` : ''), ...(prefs.plotZoom ? [btn('⬚ Box zoom', 'Box zoom: drag a box on the section to zoom to it. Off: dragging pans. Shift-drag does the other one; the wheel always zooms.', () => { prefs.dragBox = !prefs.dragBox; }, prefs.dragBox)] : []), ...(this.zoomed ? [btn('Reset zoom', 'Back to the whole section (or double-click it)', () => this.resetZoom())] : []), ...this.placeCtl(), btn('✕', 'Close cross section', () => this.close()));
  }
  /** Each tilt's latest sweep at or before the frame, sampled along the line. */
  private async loadRadar(e: Entry, l: Baseline): Promise<RX> {
    const rt = this.rt!, code = rt.code, prod = this.rprod, isZ = prod === 'z';
    const picks = rt.times.map(ts => { let b = -1; for (const t of ts) if (t <= e.ref + 60e3 && t >= e.ref - 15 * 60e3 && t > b) b = t; return b; });
    const got = (await Promise.all(picks.map(async (t, k) => t < 0 ? null : { t, r: await getRadar('radar/data' + q({ icao: rt.site, code, tilt: rt.tilts[k], ref: t })).catch(() => null) })))
      .filter((x): x is { t: number; r: Radar } => !!x?.r).sort((a, b) => a.r.h.elev - b.r.h.elev), sw = got.map(x => x.r);
    if (!sw.length) throw new Error('no sweeps near this time');
    const [L, az] = distAz(...l.a, ...l.b), n = 480, lon: number[] = [], lat: number[] = [], rng: number[] = [], vals = sw.map(() => new Float32Array(n).fill(NaN));
    for (let i = 0; i < n; i++) {
      const [lo, la] = dest(...l.a, az, L * i / (n - 1)); lon.push(lo); lat.push(la); rng.push(distAz(sw[0].h.lon, sw[0].h.lat, lo, la)[0]);
      sw.forEach((r, k) => {
        const v = radarLevel(r, lo, la); if (!v || v.range > r.h.ng * r.h.gate) return;
        if (r.h.lut ? r.h.lut[v.lev] == null : v.lev < r.h.first) { vals[k][i] = isZ ? CLEAR : EMPTY; return; } // below threshold, or range folded
        const z = r.h.lut ? r.h.lut[v.lev]! : r.h.offset + v.lev * r.h.scale; vals[k][i] = isZ && z < 5 ? CLEAR : z;
      });
    }
    return { n, lon, lat, rng, along: L, elevs: sw.map(r => r.h.elev), vals, site: rt.site, times: got.map(x => x.t), vcp: sw[0].h.vcp, prod };
  }
  private data() { const e = this.entries[this.i], v = e && this.cache.get(this.key(e)); return v && v !== 'busy' && !(v instanceof Error) ? v : null; }
  private draw() {
    const P = this.cv.parentElement!, W = P.clientWidth, H = P.clientHeight, dpr = Math.min(2, (this.el.ownerDocument.defaultView ?? window).devicePixelRatio || 1); if (W < 60 || H < 40) return; this.cv.width = W * dpr; this.cv.height = H * dpr; this.cv.style.width = W + 'px'; this.cv.style.height = H + 'px';
    const c = this.cv.getContext('2d')!; c.scale(dpr, dpr); c.fillStyle = '#000'; c.fillRect(0, 0, W, H); const e = this.entries[this.i], v = e && this.cache.get(this.key(e)), x = this.data(); if (!x || !e) this.resample();
this.msg.textContent = this.drawing ? 'Press and drag on the map to draw the line' : this.err ? `Could not load times: ${this.err}` : v instanceof Error ? `Could not load: ${v.message}` : !x ? (this.src === 'radar' ? 'Loading radar tilts...' : this.sfc ? 'Sampling the analysis along the line...' : 'Sampling the model along the line...') : ''; this.note.textContent = ''; if (!x || !e) return;
    if ('rng' in x) { this.drawRadar(c, W, H, x, e); return; }
    if ('sfc' in x) { this.drawSfc(c, W, H, x, e); return; }
    const g = this.geo = { x0: 48, x1: W - 62, y0: 26, y1: H - 34 - (this.cities ? 13 : 0) }, pB = 1050, R = 160, X = (i: number) => this.px(i / (x.n - 1)), Y = (p: number) => this.py(Math.log(p / this.top) / Math.log(pB / this.top)), YR = (row: number) => this.py(row / (R - 1)), notes: string[] = [];
    const vis = (y: number) => y >= g.y0 - .5 && y <= g.y1 + .5, iA = Math.max(0, Math.floor(this.zx[0] * (x.n - 1))), iB = Math.min(x.n - 1, Math.ceil(this.zx[1] * (x.n - 1)));
    this.resample();
    const get = (k: string) => { const f = this.fld(k); if (!f) return null; if (f.need.some(n => !x.f[n])) { notes.push(`${this.model} has no data for ${f.name}`); return null; } return { f, rows: toRows(x, f.fn(x), R, this.top, pB) }; };
    c.save(); c.beginPath(); c.rect(g.x0, g.y0, g.x1 - g.x0, g.y1 - g.y0); c.clip();
    const im = get(this.img);
    if (im) {
      const w = Math.max(2, Math.round(g.x1 - g.x0)), hh = Math.max(2, Math.round(g.y1 - g.y0)), id = c.createImageData(w, hh), cm = cmapBytes(this.cmap || im.f.cmap);
      for (let y = 0; y < hh; y++) { const fr = this.fy(y / (hh - 1)) * (R - 1), r0 = Math.min(R - 2, Math.floor(fr)), fy = fr - r0; for (let px = 0; px < w; px++) { const fi = this.fx(px / (w - 1)) * (x.n - 1), i0 = Math.min(x.n - 2, Math.floor(fi)), fx = fi - i0, k = r0 * x.n + i0, val = (im.rows[k] * (1 - fx) + im.rows[k + 1] * fx) * (1 - fy) + (im.rows[k + x.n] * (1 - fx) + im.rows[k + x.n + 1] * fx) * fy; if (val !== val) continue; const q = Math.max(1, Math.min(254, Math.round((val - im.f.min) / (im.f.max - im.f.min) * 255))) * 4, o = (y * w + px) * 4; id.data[o] = cm[q]; id.data[o + 1] = cm[q + 1]; id.data[o + 2] = cm[q + 2]; id.data[o + 3] = cm[q + 3]; } }
      const t = h('canvas', { width: w, height: hh }); t.getContext('2d')!.putImageData(id, 0, 0); c.drawImage(t, g.x0, g.y0, g.x1 - g.x0, g.y1 - g.y0);
    }
    const taken: XY[] = [];
    const con = (k: string, col: string) => {
      const s = get(k); if (!s) return; let lo = 1e9, hi = -1e9; for (const q of s.rows) if (q === q) { lo = Math.min(lo, q); hi = Math.max(hi, q); } if (hi < lo) return; if (s.f.cap) hi = Math.min(hi, s.f.cap); const st = (hi - lo) / s.f.step > 45 ? niceInterval(hi - lo, 25) : s.f.step, lv: number[] = []; for (let q = Math.ceil(lo / st) * st; q <= hi; q += st) if (!s.f.cap || q <= s.f.cap) lv.push(q);
      c.font = '11px Menlo, monospace'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineWidth = 1.4;
      for (const l of contours(s.rows, x.n, R, lv)) { const pt = (j: number): XY => [X(l.pts[j]), YR(l.pts[j + 1])]; c.strokeStyle = col; c.setLineDash(l.level < 0 ? [5, 4] : []); c.beginPath(); for (let j = 0; j < l.pts.length; j += 2) j ? c.lineTo(...pt(j)) : c.moveTo(...pt(j)); c.stroke(); c.setLineDash([]); if (l.pts.length > 40) { const [a, b] = pt(Math.floor(l.pts.length / 4) * 2 * (Math.round(l.level / st) % 2 ? 1 : .5) & ~1), t = String(+l.level.toFixed(1)), m = c.measureText(t).width; if (taken.some(z => Math.abs(z[0] - a) < 44 && Math.abs(z[1] - b) < 15)) continue; taken.push([a, b]); c.fillStyle = 'rgba(0,0,0,.75)'; c.fillRect(a - m / 2 - 2, b - 7, m + 4, 14); c.fillStyle = col; c.fillText(t, a, b); } }
    };
    con(this.c1, '#ffff00'); con(this.c2, '#00ffff');
    if (this.barbs && x.f.uW && x.f.vW) { c.strokeStyle = '#fff'; c.lineWidth = 1.1; let ly = 1e9; x.levels.forEach((p, k) => { if (p < this.top || ly - Y(p) < 26 || !vis(Y(p))) return; ly = Y(p); const st = Math.max(1, Math.round(38 / ((g.x1 - g.x0) / (x.n * (this.zx[1] - this.zx[0]))))); for (let i = iA + Math.floor(st / 2); i <= iB; i += st) { if (this.terrain && x.ps[i] < p) continue; const u = x.f.uW[k * x.n + i], w = x.f.vW[k * x.n + i]; if (u === u && w === w) barb(c, X(i), ly, Math.atan2(-u, -w), Math.hypot(u, w) * KT, 20); } }); }
    const hasT = x.ps.some(q => q === q); if (this.terrain && hasT) { c.beginPath(); c.moveTo(g.x0, g.y1 + 2); for (let i = 0; i < x.n; i++) c.lineTo(X(i), Y(Math.min(pB, x.ps[i] === x.ps[i] ? x.ps[i] : pB))); c.lineTo(g.x1, g.y1 + 2); c.closePath(); c.fillStyle = '#4a3522'; c.fill(); c.strokeStyle = '#b98d5a'; c.lineWidth = 1.5; c.stroke(); }
    if (this.terrain && !hasT) notes.push('no terrain in this model: values below ground are not masked'); if (x.levels.length < 10) notes.push(`only ${x.levels.length} pressure levels on this EDEX: vertical detail is coarse`);
    if (this.hover) { c.strokeStyle = '#fff'; c.lineWidth = 1; c.setLineDash([3, 3]); c.beginPath(); c.moveTo(X(this.hover.i), g.y0); c.lineTo(X(this.hover.i), g.y1); c.moveTo(g.x0, Y(this.hover.p)); c.lineTo(g.x1, Y(this.hover.p)); c.stroke(); c.setLineDash([]); }
    c.restore(); c.strokeStyle = '#888'; c.lineWidth = 1; c.strokeRect(g.x0, g.y0, g.x1 - g.x0, g.y1 - g.y0); c.font = '11px system-ui'; c.fillStyle = '#ddd'; c.textBaseline = 'middle';
    let lp = 1e9; for (const p of [1050, 1000, 975, 950, 925, 900, 875, 850, 825, 800, 775, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200, 150, 100]) if (p >= this.top && vis(Y(p)) && lp - Y(p) > 12 && (this.zy[1] - this.zy[0] < .6 || ![1050, 975, 950, 900, 875, 825, 800, 775, 750, 650, 550, 450, 350].includes(p))) { lp = Y(p); c.textAlign = 'right'; c.fillText(String(p), g.x0 - 5, Y(p)); c.strokeStyle = '#777'; c.beginPath(); c.moveTo(g.x0 - 3, Y(p)); c.lineTo(g.x0, Y(p)); c.stroke(); }
    if (x.f.GH) { c.textAlign = 'left'; const m = Math.round(this.fx(.5) * (x.n - 1)); let ly = 1e9; x.levels.forEach((p, k) => { const z = x.f.GH[k * x.n + m]; if (p < this.top || z !== z || ly - Y(p) < 22 || !vis(Y(p))) return; ly = Y(p); c.fillText(fmtHt(z, this.hunit), g.x1 + 5, Y(p)); }); }
    c.textAlign = 'center'; c.font = 'bold 14px system-ui'; c.fillStyle = '#fff'; if (this.zx[0] <= 0) c.fillText(this.letter, g.x0, g.y1 + 12); if (this.zx[1] >= 1) c.fillText(this.letter + "'", g.x1, g.y1 + 12); c.font = '11px system-ui'; c.fillStyle = '#ccc'; const nT = Math.max(2, Math.floor((g.x1 - g.x0) / 130)); for (let j = 0; j <= nT; j++) { const i = Math.round(this.fx(j / nT) * (x.n - 1)); const off = j === 0 ? 34 : j === nT ? -34 : 0; c.fillText(`${Math.abs(x.lat[i]).toFixed(1)}${x.lat[i] < 0 ? 'S' : 'N'} ${Math.abs(x.lon[i]).toFixed(1)}${x.lon[i] < 0 ? 'W' : 'E'}`, X(i) + off, g.y1 + (off ? 26 : 12)); this.placeLabel(c, x.lon[i], x.lat[i], X(i) + off, g.y1 + (off ? 39 : 25), x.length / nT); }
    c.textAlign = 'left'; c.font = '12px Menlo, monospace'; let tx = g.x0; const lab = (t: string, col: string) => { c.fillStyle = col; c.fillText(t, tx, 13); tx += c.measureText(t).width + 18; }; lab(`${this.model} ${zlabel(e.ref)} F${String(e.fcst / 3600).padStart(3, '0')}`, '#fff'); for (const [k, col] of [[this.img, '#ddd'], [this.c1, '#ffff00'], [this.c2, '#00ffff']]) if (this.fld(k)) lab(`${this.fld(k).name} (${this.fld(k).unit})`, col); lab(fmtDist(x.length, this.dunit), '#aaa');
    this.boxDraw(c); this.note.textContent = [...new Set(notes)].join('.  ');
  }
  /** Reflectivity section: interpolated between tilts, or each tilt as a band one beam wide. */
  private drawRadar(c: CanvasRenderingContext2D, W: number, H: number, x: RX, e: Entry) {
    const g = this.geo = { x0: 52, x1: W - 70, y0: 26, y1: H - 34 - (this.cities ? 26 : 0) }, top = this.rtop, X = (i: number) => this.px(i / (x.n - 1)), Y = (z: number) => this.py(1 - z / top);
    this.resample();
    const P = RX_PRODS[x.prod], isZ = x.prod === 'z', show = (d: number) => isZ ? d >= 5 : d > EMPTY;
    const cmap = cmapBytes(this.cmap || cm(P.cmap)), col = (v: number) => { const k = Math.max(0, Math.min(255, Math.round((v - P.min) / (P.max - P.min) * 255))) * 4; return [cmap[k], cmap[k + 1], cmap[k + 2], cmap[k + 3]]; };
    const vk = (i: number) => x.vals.map(a => a[i]);
    c.save(); c.beginPath(); c.rect(g.x0, g.y0, g.x1 - g.x0, g.y1 - g.y0); c.clip();
    if (this.rmode === 'interp') {
      const w = Math.max(2, Math.round(g.x1 - g.x0)), hh = Math.max(2, Math.round(g.y1 - g.y0)), id = c.createImageData(w, hh);
      for (let px = 0; px < w; px++) {
        const i = Math.round(this.fx(px / (w - 1)) * (x.n - 1)), v = vk(i), r = x.rng[i]; if (v.every(q => Number.isNaN(q))) continue;
        for (let y = 0; y < hh; y++) { const z = top * (1 - this.fy(y / (hh - 1))), d = between(z, r, x.elevs, v, P.cat); if (!show(d)) continue; const k = (y * w + px) * 4, cc = col(d); id.data[k] = cc[0]; id.data[k + 1] = cc[1]; id.data[k + 2] = cc[2]; id.data[k + 3] = cc[3]; }
      }
      const t = h('canvas', { width: w, height: hh }); t.getContext('2d')!.putImageData(id, 0, 0); c.drawImage(t, g.x0, g.y0, g.x1 - g.x0, g.y1 - g.y0);
    } else {
      const cw = (g.x1 - g.x0) / ((x.n - 1) * (this.zx[1] - this.zx[0])) + .6;
      for (let k = x.elevs.length - 1; k >= 0; k--) for (let i = 0; i < x.n; i++) {
        const v = x.vals[k][i]; if (!show(v)) continue; const zc = beamHeight(x.rng[i], x.elevs[k]), hw = halfWidth(x.rng[i]), cc = col(v);
        c.fillStyle = `rgba(${cc[0]},${cc[1]},${cc[2]},${cc[3] / 255})`; c.fillRect(X(i) - cw / 2, Y(zc + hw), cw, Math.max(1, Y(zc - hw) - Y(zc + hw)));
      }
    }
    // Beam centre lines, with gaps where the tilt did not sample.
    if (this.paths) {
      c.lineWidth = 1; c.setLineDash([4, 3]); c.strokeStyle = 'rgba(200,200,200,.55)';
      x.elevs.forEach((el, k) => { c.beginPath(); let on = false; for (let i = 0; i < x.n; i++) { if (Number.isNaN(x.vals[k][i])) { on = false; continue; } const p: XY = [X(i), Y(beamHeight(x.rng[i], el))]; on ? c.lineTo(...p) : c.moveTo(...p); on = true; } c.stroke(); });
      c.setLineDash([]);
    }
    if (this.hover) { c.strokeStyle = '#fff'; c.lineWidth = 1; c.setLineDash([3, 3]); c.beginPath(); c.moveTo(X(this.hover.i), g.y0); c.lineTo(X(this.hover.i), g.y1); c.moveTo(g.x0, Y(this.hover.p)); c.lineTo(g.x1, Y(this.hover.p)); c.stroke(); c.setLineDash([]); }
    c.restore();
    c.strokeStyle = '#888'; c.lineWidth = 1; c.strokeRect(g.x0, g.y0, g.x1 - g.x0, g.y1 - g.y0); c.font = '11px system-ui'; c.fillStyle = '#ddd'; c.textBaseline = 'middle';
    // Height axis (above the radar) and tilt labels at the right end of each beam.
    const hu = M_PER[this.hunit], zLo = this.rtop / hu * (1 - this.zy[1]), zHi = this.rtop / hu * (1 - this.zy[0]), step = niceInterval(zHi - zLo, 7); c.textAlign = 'right'; for (let k = Math.ceil(zLo / step - 1e-9) * step; k <= zHi + 1e-9; k += step) { c.fillText(`${+k.toFixed(1)}`, g.x0 - 6, Y(k * hu)); c.strokeStyle = '#333'; c.beginPath(); c.moveTo(g.x0, Y(k * hu)); c.lineTo(g.x1, Y(k * hu)); c.stroke(); }
    c.save(); c.translate(13, (g.y0 + g.y1) / 2); c.rotate(-Math.PI / 2); c.textAlign = 'center'; c.fillText(`${this.hunit} above radar`, 0, 0); c.restore();
    c.textAlign = 'left'; c.fillStyle = '#aaa'; let ly = 1e9;
    const iEnd = Math.min(x.n - 1, Math.floor(this.zx[1] * (x.n - 1))); for (let k = x.elevs.length - 1; k >= 0; k--) { let i = iEnd; while (i > 0 && Number.isNaN(x.vals[k][i])) i--; const y = Y(beamHeight(x.rng[i], x.elevs[k])); if (y < g.y0 || y > g.y1 || Math.abs(ly - y) < 11) continue; ly = y; c.fillText(`${x.elevs[k].toFixed(1)}°`, g.x1 + 4, y); }
    // Distance along the line and the ends.
    c.textAlign = 'center'; c.font = 'bold 14px system-ui'; c.fillStyle = '#fff'; if (this.zx[0] <= 0) c.fillText(this.letter, g.x0, g.y1 + 12); if (this.zx[1] >= 1) c.fillText(this.letter + "'", g.x1, g.y1 + 12);
    c.font = '11px system-ui'; c.fillStyle = '#ccc'; const nT = Math.max(2, Math.floor((g.x1 - g.x0) / (this.cities ? 130 : 120))); for (let j = 1; j < nT; j++) { const f = j / nT, xx = g.x0 + (g.x1 - g.x0) * f; c.fillText(fmtDist(x.along * this.fx(f), this.dunit, this.zoomed), xx, g.y1 + 12); if (this.cities) { const i = Math.round(this.fx(f) * (x.n - 1)); c.fillStyle = '#999'; c.fillText(`${Math.abs(x.lat[i]).toFixed(1)}${x.lat[i] < 0 ? 'S' : 'N'} ${Math.abs(x.lon[i]).toFixed(1)}${x.lon[i] < 0 ? 'W' : 'E'}`, xx, g.y1 + 25); this.placeLabel(c, x.lon[i], x.lat[i], xx, g.y1 + 38, x.along / nT); c.fillStyle = '#ccc'; } }
    // Colour bar.
    const lo = isZ ? 5 : P.cat ? 0 : P.min, hi = isZ ? 80 : P.cat ? 150 : P.max, bx = g.x1 + 38, by0 = g.y0, by1 = g.y1, BY = (v: number) => by1 - (by1 - by0) * (v - lo) / (hi - lo);
    for (let j = 0; j < 200; j++) { const v = lo + (hi - lo) * j / 199, cc = col(P.cat ? Math.round(v / 10) * 10 : v); c.fillStyle = `rgb(${cc[0]},${cc[1]},${cc[2]})`; c.fillRect(bx, BY(v) - 2, 10, 3); }
    c.fillStyle = '#ccc'; c.textAlign = 'left'; for (const v of P.ticks) c.fillText(String(v), bx + 12 > W - 18 ? bx - 16 : bx + 12, BY(v));
    c.textAlign = 'left'; c.font = '12px Menlo, monospace'; c.fillStyle = '#fff';
    const span = x.times.length ? `${zlabel(Math.min(...x.times)).slice(4, 10)}-${zlabel(Math.max(...x.times)).slice(4, 10)}` : '';
    c.fillText(`${x.site.toUpperCase()} ${P.name} ${x.elevs.map(v => v.toFixed(1)).join('/')}°  VCP${x.vcp}  sweeps ${span}  ${this.rmode === 'interp' ? 'interpolated' : 'beam by beam'}`, g.x0, 13);
    const far = Math.max(...x.rng), notes: string[] = [];
    if (x.elevs.length < 8) notes.push(`EDEX has ${x.elevs.length} ${P.name} tilts for ${x.site.toUpperCase()}: nothing above the ${x.elevs[x.elevs.length - 1].toFixed(1)}° beam`);
    if (far > 230e3) notes.push('beams are wide and high far from the radar');
    if (x.prod === 'v') notes.push('velocity is along each beam: negative toward the radar, positive away');
    this.boxDraw(c); this.note.textContent = notes.join('.  '); void e;
  }
  private moveRadar(ev: Pt, x: RX) {
    const g = this.geo, b = this.cv.getBoundingClientRect(), fx = (ev.clientX - b.left - g.x0) / (g.x1 - g.x0), fy = (ev.clientY - b.top - g.y0) / (g.y1 - g.y0);
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) { this.hover = null; this.read.textContent = ''; }
    else {
      const i = Math.round(this.fx(fx) * (x.n - 1)), z = this.rtop * (1 - this.fy(fy)), r = x.rng[i], v = x.vals.map(a => a[i]), P = RX_PRODS[x.prod], d = between(z, r, x.elevs, v, P.cat); this.hover = { i, p: z };
      const val = x.prod === 'z' ? (d >= 5 ? `${d.toFixed(1)} dBZ` : 'no echo') : !(d > EMPTY) ? 'no data' : P.cat ? HYDRO[Math.round(d)] ?? `class ${d}` : `${P.name.replace(/ \(.*/, '')} ${d.toFixed(P.dec)}${P.unit ? ' ' + P.unit : ''}`;
      let near = -1; x.elevs.forEach((el, k) => { if (!Number.isNaN(v[k]) && (near < 0 || Math.abs(beamHeight(r, el) - z) < Math.abs(beamHeight(r, x.elevs[near]) - z))) near = k; });
      const parts = [fmtHt(z, this.hunit, true), `${fmtDist(r, this.dunit)} from ${x.site.toUpperCase()}`, `${x.lat[i].toFixed(2)}, ${x.lon[i].toFixed(2)}`, Number.isNaN(d) ? 'not sampled' : val];
      if (near >= 0) parts.push(`nearest beam ${x.elevs[near].toFixed(1)}° at ${fmtHt(beamHeight(r, x.elevs[near]), this.hunit, true)}`);
      const pl = this.placeAt(x.lon[i], x.lat[i]); if (pl) parts.splice(3, 0, pl);
      this.read.textContent = parts.join('   ');
    }
  }
  /** Cursor position over the section; the readout is recomputed from it on every draw, so it follows time steps. */
  private pt: Pt | null = null;
  private onMove(ev: PointerEvent) { this.pt = { clientX: ev.clientX, clientY: ev.clientY }; this.draw(); this.d.redraw(); }
  /** Readout and crosshair for the cursor and the frame now shown. */
  private resample() {
    const x = this.data(), ev = this.pt; if (!x || !ev) { if (this.hover || this.read.textContent) { this.hover = null; this.read.textContent = ''; this.d?.redraw(); } return; }
    if ('rng' in x) this.moveRadar(ev, x); else if ('sfc' in x) this.moveSfc(ev, x); else this.moveModel(ev, x); this.d.redraw();
  }
  private moveModel(ev: Pt, x: XS) {
    const g = this.geo; const b = this.cv.getBoundingClientRect(), fx = (ev.clientX - b.left - g.x0) / (g.x1 - g.x0), fy = (ev.clientY - b.top - g.y0) / (g.y1 - g.y0); if (fx < 0 || fx > 1 || fy < 0 || fy > 1) { this.hover = null; this.read.textContent = ''; } else {
      const i = Math.round(this.fx(fx) * (x.n - 1)), p = this.top * Math.pow(1050 / this.top, this.fy(fy)); this.hover = { i, p }; let k = x.levels.findIndex((l, j) => j + 1 < x.levels.length && l >= p && x.levels[j + 1] <= p); const w = k < 0 ? 0 : Math.log(x.levels[k] / p) / Math.log(x.levels[k] / x.levels[k + 1]);
      const s = (v: Float32Array) => k < 0 ? NaN : v[k * x.n + i] * (1 - w) + v[(k + 1) * x.n + i] * w, parts = [`${p.toFixed(0)} mb`]; if (x.f.GH) { const z = s(x.f.GH); if (z === z) parts.push(fmtHtFine(z, this.hunit)); } parts.push(`${x.lat[i].toFixed(2)}, ${x.lon[i].toFixed(2)}`); { const pl = this.placeAt(x.lon[i], x.lat[i]); if (pl) parts.push(pl); }
      if (x.ps[i] < p && this.terrain) parts.push('below ground'); else { for (const f of new Set([this.img, this.c1, this.c2])) if (this.fld(f) && this.fld(f).need.every(n => x.f[n])) { const v = s(this.fld(f).fn(x)); if (v === v) parts.push(`${this.fld(f).name} ${v.toFixed(1)} ${this.fld(f).unit}`); } if (x.f.uW && x.f.vW) { const u = s(x.f.uW), v = s(x.f.vW); if (u === u) parts.push(`${String(Math.round(((Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360) / 5) * 5 || 360).padStart(3, '0')}° ${(Math.hypot(u, v) * KT).toFixed(0)} kt`); } }
      this.read.textContent = parts.join('   ');
    }
  }
  private async loadPlaces() { if (!this.placeList.length) { this.placeList = await places(); if (this.cities) this.draw(); } }
  /** The place under a label: within a third of the label spacing (6-40 km), the most populous. */
  private placeLabel(c: CanvasRenderingContext2D, lon: number, lat: number, x: number, y: number, spacing: number) {
    if (!this.cities) return; if (!this.placeList.length) { void this.loadPlaces(); return; }
    const n = placeNear(this.placeList, lon, lat, Math.max(6e3, Math.min(40e3, spacing / 3))); if (!n) return;
    const keep = c.fillStyle; c.fillStyle = '#e8c878'; c.fillText(`${n.p.name}${n.p.st ? ` ${n.p.st}` : ''}`, x, y); c.fillStyle = keep;
  }
  /** "12 mi NE of Wichita, KS" for the readout (within 60 km), or '' when cities are off. */
  private placeAt(lon: number, lat: number) { if (!this.cities || !this.placeList.length) return ''; const n = placeNear(this.placeList, lon, lat, 60e3); return n ? placeText(n, this.dunit) : ''; }
  /** Surface analysis: a strip per chosen field along the line, sharing the distance axis. */
  private drawSfc(c: CanvasRenderingContext2D, W: number, H: number, x: SX, e: Entry) {
    const show = this.strips.filter(k => STRIPS[k].need.every(n => x.f[n])), miss = this.strips.filter(k => !show.includes(k));
    const g = this.geo = { x0: 56, x1: W - 56, y0: 22, y1: H - 34 - (this.cities ? 13 : 0) }, gap = 6, n = Math.max(1, show.length), sh = (g.y1 - g.y0 - gap * (n - 1)) / n, X = (i: number) => this.px(i / (x.n - 1));
    const iA = Math.max(0, Math.floor(this.zx[0] * (x.n - 1))), iB = Math.min(x.n - 1, Math.ceil(this.zx[1] * (x.n - 1)));
    this.resample();
    const F = (t: number) => this.tunit === 'F' ? t * 9 / 5 + 32 : t, tu = `°${this.tunit}`, font = '11px system-ui';
    const series = (k: string): { lines: { v: (i: number) => number; col: string; w?: number; dash?: number[] }[]; unit: string; lo?: number; hi?: number } => {
      const f = x.f;
      if (k === 'temp') return { unit: tu, lines: [{ v: i => F(f.T[i]), col: '#ff5a5a', w: 2 }, ...(f.Td ? [{ v: (i: number) => F(f.Td[i]), col: '#3ddc84', w: 2 }] : [])] };
      if (k === 'wind') return { unit: 'kt', lo: 0, lines: [{ v: i => Math.hypot(f.u[i], f.v[i]), col: '#ffffff', w: 1.6 }, ...(f.gust ? [{ v: (i: number) => f.gust[i], col: '#ffb84d', w: 1.3, dash: [4, 3] }] : [])] };
      if (k === 'rh') return { unit: '%', lo: 0, hi: 100, lines: [{ v: i => f.rh[i], col: '#4fb3ff', w: 1.8 }] };
      if (k === 'vis') return { unit: 'mi', lo: 0, lines: [{ v: i => f.vis[i] / 1609.344, col: '#c9a7ff', w: 1.8 }] };
      if (k === 'sky') return { unit: '%', lo: 0, hi: 100, lines: [{ v: i => f.sky[i], col: '#bfc7d1', w: 1.8 }] };
      if (k === 'p') return { unit: 'mb', lines: [{ v: i => f.p[i], col: '#ffd84d', w: 1.8 }] };
      return { unit: this.hunit === 'kft' ? 'ft' : 'm', lo: 0, lines: [{ v: i => this.hunit === 'kft' ? f.z[i] * 3.28084 : f.z[i], col: '#b98d5a', w: 1.8 }] };
    };
    const boxes: { k: string; y0: number; y1: number; lo: number; hi: number; s: ReturnType<typeof series> }[] = [];
    show.forEach((k, si) => {
      const y0 = g.y0 + si * (sh + gap), y1 = y0 + sh, s = series(k); let lo = Infinity, hi = -Infinity;
      for (const l of s.lines) for (let i = iA; i <= iB; i++) { const v = l.v(i); if (v === v) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
      if (!(hi >= lo)) return; if (s.lo !== undefined) lo = Math.min(lo, s.lo); if (s.hi !== undefined) hi = Math.max(hi, s.hi);
      const st = niceInterval(Math.max(hi - lo, 1e-6), Math.max(2, Math.floor(sh / 22))); lo = Math.floor(lo / st) * st; hi = Math.ceil(hi / st) * st; if (hi === lo) hi = lo + st;
      boxes.push({ k, y0, y1, lo, hi, s });
      const Y = (v: number) => y1 - (v - lo) / (hi - lo) * (y1 - y0);
      c.strokeStyle = '#333'; c.lineWidth = 1; c.font = font; c.fillStyle = '#aaa'; c.textAlign = 'right'; c.textBaseline = 'middle';
      for (let v = lo; v <= hi + st / 2; v += st) { const y = Y(v); c.beginPath(); c.moveTo(g.x0, y); c.lineTo(g.x1, y); c.stroke(); if (y1 - y0 > 30 || v === lo || v + st > hi) c.fillText(String(+v.toFixed(2)), g.x0 - 5, y); }
      c.save(); c.beginPath(); c.rect(g.x0, y0, g.x1 - g.x0, y1 - y0); c.clip();
      if (k === 'z') { c.beginPath(); c.moveTo(X(iA), y1); for (let i = iA; i <= iB; i++) { const v = s.lines[0].v(i); if (v === v) c.lineTo(X(i), Y(v)); } c.lineTo(X(iB), y1); c.closePath(); c.fillStyle = '#4a3522'; c.fill(); }
      for (const l of s.lines) { c.strokeStyle = l.col; c.lineWidth = l.w ?? 1.5; c.setLineDash(l.dash ?? []); c.beginPath(); let pen = false; for (let i = iA; i <= iB; i++) { const v = l.v(i); if (v !== v) { pen = false; continue; } pen ? c.lineTo(X(i), Y(v)) : c.moveTo(X(i), Y(v)); pen = true; } c.stroke(); c.setLineDash([]); }
      if (k === 'wind' && this.barbs) { c.strokeStyle = '#ddd'; c.lineWidth = 1.1; const step = Math.max(1, Math.round(34 / ((g.x1 - g.x0) / Math.max(1, iB - iA)))); for (let i = iA + Math.floor(step / 2); i <= iB; i += step) { const u = x.f.u[i], v = x.f.v[i]; if (u === u && v === v) barb(c, X(i), y0 + Math.min(18, (y1 - y0) / 2), Math.atan2(-u, -v), Math.hypot(u, v), 16); } }
      if (this.hover) { c.strokeStyle = '#fff'; c.setLineDash([3, 3]); c.beginPath(); c.moveTo(X(this.hover.i), y0); c.lineTo(X(this.hover.i), y1); c.stroke(); c.setLineDash([]); }
      c.restore(); c.strokeStyle = '#888'; c.strokeRect(g.x0, y0, g.x1 - g.x0, y1 - y0);
      c.textAlign = 'left'; c.fillStyle = '#ddd'; c.fillText(`${STRIPS[k].name} (${s.unit})`, g.x0 + 6, y0 + 9); if (k === 'temp' && x.f.Td) { const tw = c.measureText(`${STRIPS[k].name} (${s.unit})`).width; c.fillStyle = '#ff5a5a'; c.fillText('T', g.x0 + 14 + tw, y0 + 9); c.fillStyle = '#3ddc84'; c.fillText('Td', g.x0 + 26 + tw, y0 + 9); }
      if (k === 'wind' && x.f.gust) { const tw = c.measureText(`${STRIPS[k].name} (${s.unit})`).width; c.fillStyle = '#ffb84d'; c.fillText('gust (dashed)', g.x0 + 14 + tw, y0 + 9); }
    });
    (this as any)._sfc = boxes;
    if (!boxes.length) { c.fillStyle = '#ddd'; c.font = font; c.textAlign = 'center'; c.fillText(show.length ? 'Nothing along this line' : 'Pick a field to show', (g.x0 + g.x1) / 2, (g.y0 + g.y1) / 2); }
    // Distance axis: the ends, and lat/lon at even steps (with places when Cities is on).
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = 'bold 14px system-ui'; c.fillStyle = '#fff'; if (this.zx[0] <= 0) c.fillText(this.letter, g.x0, g.y1 + 12); if (this.zx[1] >= 1) c.fillText(this.letter + "'", g.x1, g.y1 + 12);
    c.font = font; c.fillStyle = '#ccc'; const nT = Math.max(2, Math.floor((g.x1 - g.x0) / 130));
    for (let j = 0; j <= nT; j++) { const i = Math.round(this.fx(j / nT) * (x.n - 1)), off = j === 0 ? 34 : j === nT ? -34 : 0; c.fillStyle = '#ccc'; c.fillText(`${Math.abs(x.lat[i]).toFixed(1)}${x.lat[i] < 0 ? 'S' : 'N'} ${Math.abs(x.lon[i]).toFixed(1)}${x.lon[i] < 0 ? 'W' : 'E'}`, X(i) + off, g.y1 + (off ? 26 : 12)); this.placeLabel(c, x.lon[i], x.lat[i], X(i) + off, g.y1 + (off ? 39 : 25), x.length / nT); }
    c.textAlign = 'left'; c.font = '12px Menlo, monospace'; c.fillStyle = '#fff'; c.fillText(`${x.model} ${zlabel(e.valid)}  surface analysis  ${fmtDist(x.length, this.dunit)}`, g.x0, 11);
    this.boxDraw(c); this.note.textContent = miss.length ? `${x.model} has no ${miss.map(k => STRIPS[k].name.toLowerCase()).join(', ')} here` : '';
  }
  private moveSfc(ev: Pt, x: SX) {
    const g = this.geo, b = this.cv.getBoundingClientRect(), fx = (ev.clientX - b.left - g.x0) / (g.x1 - g.x0), fy = (ev.clientY - b.top - g.y0) / (g.y1 - g.y0);
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) { this.hover = null; this.read.textContent = ''; return; }
    const i = Math.round(this.fx(fx) * (x.n - 1)), f = x.f, F = (t: number) => `${(this.tunit === 'F' ? t * 9 / 5 + 32 : t).toFixed(0)}°${this.tunit}`; this.hover = { i, p: 0 };
    const parts = [`${x.lat[i].toFixed(2)}, ${x.lon[i].toFixed(2)}`, fmtDist(x.length * i / (x.n - 1), this.dunit, true) + ' from ' + this.letter], ok = (a?: Float32Array) => a && a[i] === a[i];
    const pl = this.placeAt(x.lon[i], x.lat[i]); if (pl) parts.push(pl);
    if (ok(f.T)) parts.push(`T ${F(f.T[i])}${ok(f.Td) ? ` Td ${F(f.Td[i])}` : ''}`);
    if (ok(f.u) && ok(f.v)) { const d = (Math.atan2(-f.u[i], -f.v[i]) * 180 / Math.PI + 360) % 360; parts.push(`wind ${String(Math.round(d)).padStart(3, '0')}° ${Math.round(Math.hypot(f.u[i], f.v[i]))} kt${ok(f.gust) ? ` G${Math.round(f.gust[i])}` : ''}`); }
    if (ok(f.rh)) parts.push(`RH ${Math.round(f.rh[i])}%`); if (ok(f.vis)) parts.push(`vis ${(f.vis[i] / 1609.344).toFixed(f.vis[i] < 8000 ? 1 : 0)} mi`); if (ok(f.sky)) parts.push(`sky ${Math.round(f.sky[i])}%`);
    if (ok(f.p)) parts.push(`${f.p[i].toFixed(1)} mb`); if (ok(f.z)) parts.push(this.hunit === 'kft' ? `${Math.round(f.z[i] * 3.28084)} ft` : `${Math.round(f.z[i])} m`);
    this.read.textContent = parts.join('   ');
  }
  /** Window setting, and Maximize while docked. */
  private placeCtl() {
    const sel = select([['dock', 'Docked'], ['float', 'Floating'], ['window', 'Separate window']], this.where, v => { this.placePref = v as XsPlace; localStorage.setItem('xsPlace', v); this.mount(v as XsPlace); });
    sel.title = 'Where the cross section sits: docked under the map (default), a floating panel over it, or its own browser window (closing that window docks it again)';
    return [field('Window', sel), ...(this.where === 'dock' ? [h('button', { title: 'Maximize the section', 'aria-label': 'Maximize the section', class: '', onclick: () => { this.max = !this.max; this.el.classList.toggle('max', this.max); this.controls(); } }, this.max ? 'Restore' : 'Maximize')] : [])];
  }
  private makeTool(): Tool {
    let grab: null | 'a' | 'b' | 'new' | { ll: XY; l: Baseline } = null, moved = false;
    return {
      draw: (s: Scene) => {
        const c = s.ctx, l = this.line; if (!l) return; const [L, az] = distAz(...l.a, ...l.b), pts: XY[] = []; for (let i = 0; i <= 48; i++) pts.push(s.toPx(...(L < 1 ? l.a : dest(...l.a, az, L * i / 48))));
        for (const [w, col] of [[4.5, '#000'], [2.2, '#ff9bff']] as const) { c.lineWidth = w; c.strokeStyle = col; c.beginPath(); pts.forEach((p, i) => i ? c.lineTo(...p) : c.moveTo(...p)); c.stroke(); }
        c.font = 'bold 14px system-ui'; c.textAlign = 'center'; c.textBaseline = 'middle'; for (const [p, t] of [[pts[0], this.letter], [pts[48], this.letter + "'"]] as const) { c.beginPath(); c.arc(p[0], p[1], 6, 0, 7); c.fillStyle = '#ff9bff'; c.fill(); c.strokeStyle = '#000'; c.lineWidth = 1; c.stroke(); c.lineWidth = 3; c.strokeText(t, p[0], p[1] - 15); c.fillStyle = '#fff'; c.fillText(t, p[0], p[1] - 15); }
        const x = this.data(); if (x && this.hover) { const p = s.toPx(x.lon[this.hover.i], x.lat[this.hover.i]); c.beginPath(); c.arc(p[0], p[1], 5, 0, 7); c.fillStyle = '#fff'; c.fill(); c.strokeStyle = '#000'; c.lineWidth = 1.5; c.stroke(); }
      },
      down: (_e, ll, px) => {
        if (!Number.isFinite(ll[0])) return false; moved = false; if (this.drawing) { grab = 'new'; this.line = { a: ll, b: ll }; return true; }
        const near = (p: XY, t: number) => { const s = this.d.toPx(...p, px); return Math.hypot(s[0] - px[0], s[1] - px[1]) < t; }, l = this.line; if (near(l.a, 13)) { grab = 'a'; return true; } if (near(l.b, 13)) { grab = 'b'; return true; }
        const [L, az] = distAz(...l.a, ...l.b); for (let i = 1; i < 60; i++) if (near(dest(...l.a, az, L * i / 60), 9)) { grab = { ll, l }; return true; } return false;
      },
      move: (_e, ll) => {
        if (!grab || !Number.isFinite(ll[0])) return; moved = true; const l = this.line; if (grab === 'a') this.line = { a: ll, b: l.b }; else if (grab === 'b' || grab === 'new') this.line = { a: l.a, b: ll };
        else { const [m, az] = distAz(...grab.ll, ...ll); this.line = { a: dest(...grab.l.a, az, m), b: dest(...grab.l.b, az, m) }; }
      },
      up: () => { if (grab === 'new') { this.drawing = false; this.d.el.classList.remove('tooling'); this.controls(); if (distAz(...this.line.a, ...this.line.b)[0] < 20e3) this.line = getLines()[this.letter] ?? this.across(90); } if (grab && (moved || grab === 'new')) void this.newLine(); grab = null; },
    };
  }
}
