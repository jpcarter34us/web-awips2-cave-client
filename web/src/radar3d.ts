// The 3D Radar perspective: radar volumes (Level II, or EDEX's lowest tilts) on a 3D grid over
// terrain and maps, with surfaces, slices, sampling, cross sections and a time loop.
import { bin, cachedJson, json, q, type Feature } from './api.ts';
import { cm, cmapBytes, cmapRGBA } from './style.ts';
import { MAP_STYLES, barb, zlabel } from './resources.ts';
import { device, field, h, prefs, range, select, type Item } from './ui.ts';
import { ageText, locate, locText, myLoc } from './geoloc.ts';
import { PTYPES } from './style.ts';
import { DIST_UNITS, HT_UNITS, M_PER, distUnit, fmtDist, fmtHt, htUnit, type DistUnit, type HtUnit } from './xscalc.ts';
import { distAz } from './proj.ts';
import { FIELD_INFO, GROUND, alphaOf, apiField, invert, beamInfo, clipLines, codeValue, columns, dirSpd, envFrom, findCells, groundAt, groundValue, gridProj, homeOrbit, isField, meanMotion, neighbours, pick, rayAt, rayZ, section, stopColor, stormRelative, toScreen, trackCells, uvKt, moveLine, isPtype, ptypeColor, vwpAt, windAt, windDirSpd, D2R, type XsLine, type Cell, type Columns, type Env, type Field, type GroundKind, type Orbit, type Track, type Transfer, type Vol, type VolHeader } from './r3dcalc.ts';
import { analyze, type Lev } from './thermo.ts';
import { Renderer3D, type Slice } from './r3dgl.ts';
import type { WorkReq } from './r3dworker.ts';

/** One shared worker for the storm maths; the same work runs here if workers are unavailable. */
let worker: Worker | null | undefined, seq = 0; const waits = new Map<number, (d: any) => void>();
type Dist<T> = T extends unknown ? Omit<T, 'id'> : never;
async function offload<T>(req: Dist<WorkReq>): Promise<T> {
  if (worker === undefined) {
    try { worker = new Worker(new URL('./r3dworker.ts', import.meta.url), { type: 'module' }); worker.onmessage = e => { const w = waits.get(e.data.id); waits.delete(e.data.id); w?.(e.data); }; }
    catch { worker = null; }
  }
  if (worker) {
    const id = ++seq, r = await new Promise<any>(res => { waits.set(id, res); worker!.postMessage({ ...req, id }, [req.q.buffer]); });
    if (r.err) throw new Error(r.err); return r as T;
  }
  if (req.op === 'cols') { const cols = columns({ h: req.h, q: req.q }, req.env); return { cols, cells: findCells(cols) } as T; }
  return { q: stormRelative({ h: req.h, q: req.q }, req.mo) } as T;
}

export interface Site3 { id: string; name: string; lat: number; lon: number; tdwr?: boolean }
export interface Deps { sites: () => Site3[]; toast: (t: string) => void; homeRadar: () => string; onHover?: (ll: [number, number] | null) => void }
type Quality = 'low' | 'normal' | 'high';
const QUAL: Record<Quality, [number, number, string]> = { low: [160, 48, 'Low (fast)'], normal: [224, 64, 'Normal'], high: [320, 80, 'High (slow)'] };
const MAPS3 = ['states', 'county', 'interstate', 'ushwy', 'cwa', 'lake', 'city'];
interface Cfg {
  site: string; field: Field; km: number; ztop: number; quality: Quality; stitch: number; frames: number; render: 'vol' | 'iso' | 'both'; light: boolean; exag: number;
  tf: Partial<Record<Field, { lo: number; hi: number; opacity: number }>>; iso: Partial<Record<Field, number[]>>;
  cappi: { on: boolean; km: number }; ew: { on: boolean; km: number }; ns: { on: boolean; km: number }; maps: string[]; side: boolean; centre: { lat: number; lon: number } | null;
  /** A past time to review (ms), or null for live data. */
  caseTime: number | null;
  /** Hail growth zone: model 0 °C and −20 °C heights, or typed ones (m MSL). */
  env: { src: 'model' | 'manual'; z0: number; z20: number }; levels: boolean;
  /** Storm motion for storm-relative velocity: tracked cells, the model's Bunkers right mover, or typed (from deg, kt). */
  motion: { src: 'track' | 'bunkers' | 'manual'; dir: number; spd: number };
  ground: GroundKind; tracks: boolean;
  /** Cross-section nudge step, in the distance unit. */
  xsStep: number;
  /** Winds: the model to sample, and where to show them. */
  wind: { model: string; sample: boolean; xs: boolean; vwp: boolean; vwp3d: boolean };
  /** Show the device's location (as D2D's Use My Location); null follows D2D's setting. */
  loc: boolean | null;
}
const DEF: Cfg = { site: '', field: 'REF', km: 240, ztop: 16000, quality: 'normal', stitch: 2, frames: 6, render: 'both', light: true, exag: 3, tf: {}, iso: {}, cappi: { on: false, km: 3 }, ew: { on: false, km: 0 }, ns: { on: false, km: 0 }, maps: ['states', 'county', 'interstate'], side: true, centre: null, caseTime: null,
  env: { src: 'model', z0: 4000, z20: 7000 }, levels: true, motion: { src: 'track', dir: 240, spd: 30 }, ground: 'none', tracks: true, xsStep: 2,
  wind: { model: 'RAP13', sample: false, xs: false, vwp: false, vwp3d: false }, loc: null };
/** Phones and small tablets: lighter grids, fewer frames, the panel closed until asked for. */
const small = () => device.kind === 'phone' || (device.touch && Math.min(innerWidth, innerHeight) < 820);
function loadCfg(): Cfg { try { const saved = localStorage.getItem('r3d'), c = { ...DEF, ...(saved ? {} : small() ? { quality: 'low', frames: 4, side: false, km: 160 } : {}), ...JSON.parse(saved ?? '{}') } as Cfg; if (!isField(c.field)) c.field = 'REF'; if (!(c.quality in QUAL)) c.quality = 'normal'; if (!(c.ground in GROUND)) c.ground = 'none'; c.env = { ...DEF.env, ...c.env }; c.motion = { ...DEF.motion, ...c.motion }; c.wind = { ...DEF.wind, ...c.wind }; if (!WIND_MODELS.some(m => m[0] === c.wind.model)) c.wind.model = 'RAP13'; return c; } catch { return { ...DEF }; } }
interface Frame { t: number; vol: Vol | null; err: string | null; busy: boolean;
  /** Reflectivity: column products (and the levels they used) and cells. Storm-relative velocity: the plain velocity codes. */
  cols?: Columns; colsKey?: string; cells?: Cell[]; raw?: Uint8Array;
  /** Fetch again (a real-time scan has grown), keeping the old volume shown meanwhile. */
  stale?: boolean }
const LEVEL_RGB: [number, number, number][] = [[.31, .82, 1], [1, .42, .84]], LEVEL_CSS = ['#4fd1ff', '#ff6bd6'];
/** Model soundings EDEX keeps a day or two of: past cases need typed levels. */
const MODEL_DAYS = 1.5;
/** Models whose pressure-level winds the sample and cross section can use. */
export const WIND_MODELS: [string, string][] = [['RAP13', 'RAP (13 km)'], ['HRRR', 'HRRR'], ['NAM12', 'NAM (12 km)'], ['GFS20', 'GFS (20 km)'], ['RRFS-NA', 'RRFS']];
interface WindProf { levels: Lev[]; valid: number }
interface PtGrid { key: string; q: Uint8Array | null; n: number; label: string; err: string }
interface VwpTime { t: number; levels: { h: number; dir: number; spd: number }[] }
const hhmm = (ms: number) => { const d = new Date(ms); return `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}Z`; };

export class Radar3D {
  el: HTMLElement; private cfg = loadCfg(); private r: Renderer3D; private gl: HTMLCanvasElement; private ov: HTMLCanvasElement; private view: HTMLElement; private side: HTMLElement; private bar: HTMLElement;
  private frames: Frame[] = []; private idx = -1; private gen = 0; private shown: Vol | null = null; private orbit: Orbit = homeOrbit(240, 16); private looping = false; private loopT = 0; private dirty = true; private fast = false; private fastT = 0;
  private terr: Int16Array | null = null; private terrN = 0; private terrKey = ''; private mapKey = ''; private vp: Float32Array | null = null; private src = ''; private msg = '';
  sampling = false; private hover: [number, number] | null = null; private picking: 'xs' | 'centre' | null = null; private xsA: [number, number] | null = null; private xsLine: XsLine | null = null; private xsDrag: { kind: 'a' | 'b' | 'move'; from: [number, number]; line: XsLine } | null = null; private xsMark: [number, number, number] | null = null;
  /** The cross section's product: null follows the 3D view. Other products load per frame volume, on demand. */
  private xsField: Field | null = null; private xsVols = new WeakMap<Vol, Map<Field, Vol | 'wait' | { err: string }>>(); private xsFieldSel: HTMLSelectElement | null = null;
  /** Model profiles by model, place (0.1°) and half hour: the profile, null when there is none, 'wait' while loading. */
  private winds = new Map<string, WindProf | null | 'wait'>(); private windErr = new Map<string, string>();
  private vwps = new Map<string, VwpTime[] | null | 'wait'>();
  /** Cities in the box (grid km), biggest first. */
  private cities: { x: number; y: number; name: string }[] = [];
  /** Model precipitation type on the ground grid, for the frame it was fetched for. */
  private pt: PtGrid = { key: '', q: null, n: 0, label: '', err: '' }; private pts = new Map<string, PtGrid>();
  private locAsked = 0;
  private xsEl: HTMLElement; private xsCv: HTMLCanvasElement; private dunit: DistUnit = distUnit(localStorage.getItem('xsDist')); private hunit: HtUnit = htUnit(localStorage.getItem('xsHt'));
  private active = false; private viewed = false; private waiting = false; private refreshT = 0; private anchor: number | null = null; private frameLbl = h('span', { class: 'frame' }); private playBtn: HTMLButtonElement; private sampBtn: HTMLButtonElement; private xsBtn: HTMLButtonElement;
  private model: { env: Env | null; rm: [number, number] | null; label: string } | null = null; private modelKey = ''; private modelErr = '';
  private tracks: Track[] = []; private seen: { site: string; t: number; uv: [number, number] } | null = (() => { try { return JSON.parse(localStorage.getItem('r3dMotion') ?? 'null'); } catch { return null; } })(); private groundKey = ''; private cellsEl = h('div', { class: 'r3dcells' }); private motionHint = h('span', { class: 'hint' });
  private siteSel: HTMLSelectElement; private fieldSel: HTMLSelectElement; private ptrs = new Map<number, [number, number]>(); private drag: { x: number; y: number; moved: boolean; pan: boolean; pinch?: number; mid?: [number, number] } | null = null;

  constructor(private deps: Deps) {
    this.gl = h('canvas', { class: 'r3dgl' }); this.ov = h('canvas', { class: 'r3dov' }); this.view = h('div', { class: 'r3dview' }, this.gl, this.ov); this.side = h('div', { class: 'r3dside' });
    this.r = new Renderer3D(this.gl);
    this.playBtn = h('button', { title: 'Loop (Space)', onclick: () => this.setLoop(!this.looping) }, '⟳ Loop');
    this.sampBtn = h('button', { title: 'Sample (S): the value, height and beam under the cursor', onclick: () => this.setSampling(!this.sampling) }, 'Sample');
    this.xsBtn = h('button', { title: 'Cross section (X): click two points on the ground', onclick: () => this.startXs() }, 'Cross Section');
    this.siteSel = select([], '', v => this.setSite(v)); this.siteSel.title = 'Radar'; this.siteSel.setAttribute('aria-label', 'Radar');
    this.fieldSel = select(Object.entries(FIELD_INFO).map(([k, f]) => [k, f.name] as [string, string]), this.cfg.field, v => this.setField(v as Field)); this.fieldSel.title = 'Product'; this.fieldSel.setAttribute('aria-label', 'Product');
    const step = (t: string, l: string, f: () => void) => h('button', { title: l, 'aria-label': l, onclick: f }, t);
    this.bar = h('div', { class: 'toolbar' }, h('button', { title: 'Settings panel', onclick: () => { this.cfg.side = !this.cfg.side; this.save(); this.layout(); } }, '☰ Settings'), this.siteSel, this.fieldSel, h('span', { class: 'sep' }),
      step('⏮', 'First frame', () => this.go(0)), step('◀', 'Previous frame (Left)', () => this.go(this.idx - 1)), this.playBtn, step('▶', 'Next frame (Right)', () => this.go(this.idx + 1)), step('⏭', 'Last frame', () => this.go(this.frames.length - 1)), this.frameLbl, h('span', { class: 'sep' }),
      this.sampBtn, this.xsBtn, h('button', { title: 'Reset the view (R)', onclick: () => this.resetView() }, 'Reset View'), h('button', { title: 'Look straight down', onclick: () => { this.orbit = { ...this.orbit, pitch: 89, yaw: 180 }; this.redraw(); } }, 'Top'), h('button', { title: 'Reload volumes', onclick: () => this.reload() }, 'Reload'));
    this.xsCv = h('canvas', {}); this.xsEl = h('div', { class: 'r3dxs', hidden: true });
    this.el = h('div', { class: 'r3d' }, this.bar, h('div', { class: 'r3dwork' }, h('div', { class: 'r3dmain' }, this.view, this.xsEl), this.side));
    new ResizeObserver(() => this.redraw()).observe(this.view); new ResizeObserver(() => this.drawXs()).observe(this.xsEl);
    this.wire(); this.frameLoop();
  }
  private save() { localStorage.setItem('r3d', JSON.stringify(this.cfg)); }
  private get info() { return FIELD_INFO[this.cfg.field]; }
  private get tf(): Transfer { const f = this.info, t = this.cfg.tf[this.cfg.field]; return { lo: t?.lo ?? f.lo, hi: t?.hi ?? f.hi, opacity: t?.opacity ?? .5, ramp: f.ramp }; }
  private get isoLevels() { return (this.cfg.iso[this.cfg.field] ?? this.info.iso).slice(0, 3); }
  private siteObj(id = this.cfg.site) { return this.deps.sites().find(s => s.id === id); }
  private centre() { const s = this.siteObj(); return this.cfg.centre ?? (s ? { lat: s.lat, lon: s.lon } : { lat: 35.333, lon: -97.278 }); }
  /** Show the perspective. anchor: a D2D time to end the loop at (null for the latest). */
  show(o: { anchor?: number | null; lon?: number; lat?: number; site?: string } = {}) {
    this.active = true; this.anchor = o.anchor ?? null;
    if (o.site) { this.cfg.site = o.site; this.cfg.centre = o.lon != null && o.lat != null ? { lon: o.lon, lat: o.lat } : null; this.save(); }
    if (!this.cfg.site) this.cfg.site = this.deps.homeRadar();
    this.fillSites(); this.layout(); if (!this.viewed) { this.viewed = true; requestAnimationFrame(() => this.resetView()); }
    if (o.site || !this.frames.length || this.anchor !== null) this.reload(); else this.redraw();
    clearInterval(this.refreshT); this.refreshT = window.setInterval(() => { void this.refresh(); this.freshLoc(); }, 30000); this.freshLoc();
  }
  hide() { this.active = false; this.setLoop(false); clearInterval(this.refreshT); }
  /** Sites arrived or changed: refill the radar list. */
  fillSites() {
    const ss = [...this.deps.sites()].sort((a, b) => +!!a.tdwr - +!!b.tdwr || a.id.localeCompare(b.id));
    this.siteSel.replaceChildren(...ss.map(s => h('option', { value: s.id, selected: s.id === this.cfg.site }, `${s.id.toUpperCase()} ${s.name}${s.tdwr ? ' (TDWR)' : ''}`)));
    if (!ss.some(s => s.id === this.cfg.site)) this.siteSel.append(h('option', { value: this.cfg.site, selected: true }, this.cfg.site.toUpperCase()));
    this.fieldAvail();
    if (this.waiting && ss.length && this.active) this.reload();
  }
  /** TDWRs have only reflectivity and velocity. */
  private fieldAvail() {
    const tdwr = !!this.siteObj()?.tdwr; for (const o of this.fieldSel.options) { o.disabled = tdwr && !['REF', 'VEL', 'SRV'].includes(o.value); o.title = o.disabled ? 'TDWRs have no dual-pol or spectrum width tilts on EDEX' : ''; }
    if (tdwr && !['REF', 'VEL', 'SRV'].includes(this.cfg.field)) { this.cfg.field = 'REF'; this.fieldSel.value = 'REF'; this.save(); }
  }
  private layout() { this.side.hidden = !this.cfg.side; if (this.cfg.side) this.panel(); this.redraw(); }

  // ------------------------------------------------------------ data
  private ids(): string[] {
    const s = this.siteObj(), c = this.centre(); if (!s || s.tdwr || this.info.single || !this.cfg.stitch) return [this.cfg.site];
    return [this.cfg.site, ...neighbours(this.deps.sites(), c.lon, c.lat, this.cfg.stitch, Math.max(230, this.cfg.km * .5 + 150), this.cfg.site).map(x => x.id)];
  }
  reload() {
    // The grid centres on the radar, so wait for the site list.
    if (!this.deps.sites().length) { this.waiting = true; this.msg = 'Waiting for the radar list...'; this.ui(); return; }
    this.waiting = false; const g = ++this.gen; this.frames = []; this.idx = -1; this.shown = null; this.r.vol = null; this.msg = 'Loading volume list...'; this.ui();
    const c = this.centre(); void this.loadTerrain(c); void this.loadMaps(c); void this.loadModel(c); this.tracks = []; this.cellList();
    void (async () => {
      try {
        const end = this.endTime(), r = await json<{ src: string; times: number[] }>('r3d/times' + q({ icao: this.cfg.site, ...(end !== null ? { end } : {}) })); if (g !== this.gen) return;
        this.src = r.src; let ts = r.times; if (end !== null) ts = ts.filter(t => t <= end + 60e3);
        ts = ts.slice(-Math.max(1, this.cfg.frames)); if (!ts.length) { this.msg = `No ${this.cfg.site.toUpperCase()} volumes${this.cfg.caseTime !== null ? ' in the 4 hours before the case time' : this.anchor !== null ? ' before the D2D time' : ''}`; this.ui(); return; }
        this.frames = ts.map(t => ({ t, vol: null, err: null, busy: false })); this.idx = this.frames.length - 1; this.msg = ''; this.ui();
        await this.fill(g);
      } catch (e) { if (g === this.gen) { this.msg = `3D Radar: ${(e as Error).message}`; this.ui(); } }
    })();
  }
  /** Fetch frames newest first, two at a time. */
  private async fill(g: number) {
    const todo = [...this.frames].reverse(); const work = async () => { for (let f = todo.shift(); f; f = todo.shift()) { if (g !== this.gen) return; await this.fetchFrame(f, g); } };
    await Promise.all([work(), work()]);
  }
  private async fetchFrame(f: Frame, g: number) {
    if ((f.vol && !f.stale) || f.busy) return; f.busy = true; this.ui();
    const c = this.centre(), [n, nz] = QUAL[this.cfg.quality];
    try {
      const { h: hd, buf, off } = await bin('r3d/volume' + q({ sites: this.ids().join(','), t: f.t, field: apiField(this.cfg.field), lat: c.lat.toFixed(3), lon: c.lon.toFixed(3), km: this.cfg.km, n, nz, ztop: this.cfg.ztop }));
      if (g !== this.gen) return; const vh = hd as VolHeader, v: Vol = { h: vh, q: new Uint8Array(buf, off, vh.n * vh.n * vh.nz) };
      await this.derive(f, v, true); if (g !== this.gen) return; f.vol = v; f.err = null; f.stale = false; if (v.h.field === 'REF') this.retrack(); if (this.frames[this.idx] === f) this.shown = null;
      if (this.frames[this.idx] === f) this.redraw();
    } catch (e) { f.err = (e as Error).message; } finally { f.busy = false; this.ui(); }
  }
  /** Column products and cells for reflectivity; storm-relative velocity from velocity. */
  private async derive(f: Frame, v: Vol, fresh: boolean) {
    if (this.cfg.field === 'SRV') {
      if (fresh) f.raw = v.q; if (!f.raw) return;
      const r = await offload<{ q: Uint8Array }>({ op: 'srv', h: v.h, q: f.raw.slice(), mo: this.motion().uv }); v.h.field = 'SRV'; v.h.name = FIELD_INFO.SRV.name; v.q = r.q; return;
    }
    if (v.h.field !== 'REF') return;
    const env = this.env(), key = env ? `${env.z0},${env.z20}` : '';
    if (fresh || f.colsKey !== key || !f.cols) { const r = await offload<{ cols: Columns; cells: Cell[] }>({ op: 'cols', h: v.h, q: v.q.slice(), env }); f.cols = r.cols; f.colsKey = key; f.cells = r.cells; }
    if (!fresh) this.retrack();
  }
  private retrack() {
    const fs = this.frames.filter(f => f.cells).sort((a, b) => a.t - b.t); this.tracks = trackCells(fs.map(f => ({ t: f.t, cells: f.cells! })));
    const last = fs[fs.length - 1], m = last ? meanMotion(this.tracks, last.t) : null;
    if (m) { this.seen = { site: this.cfg.site, t: last.t, uv: [m[0] * 60000 / 1852, m[1] * 60000 / 1852] }; localStorage.setItem('r3dMotion', JSON.stringify(this.seen)); }
    this.groundKey = ''; this.cellList();
  }
  /** 0 °C and −20 °C heights: the model's, else typed ones. */
  private env(): Env | null { const e = this.cfg.env; return e.src === 'model' && this.model?.env ? this.model.env : e.z20 > e.z0 ? { z0: e.z0, z20: e.z20 } : null; }
  private envLabel() { const e = this.cfg.env; return e.src === 'model' && this.model?.env ? this.model.label : e.src === 'model' ? `typed${this.modelErr ? `; ${this.modelErr}` : ''}` : 'typed'; }
  /** Storm motion in kt (east, north) and where it came from. */
  private motion(): { uv: [number, number]; label: string } {
    const m = this.cfg.motion, ends = this.frames.length ? this.frames[this.frames.length - 1].t : this.endTime() ?? Date.now();
    if (m.src === 'track' && this.seen && this.seen.site === this.cfg.site && Math.abs(this.seen.t - ends) < 2 * 3600e3) return { uv: this.seen.uv, label: 'tracked cells' };
    if (m.src !== 'manual' && this.model?.rm) return { uv: this.model.rm, label: m.src === 'track' ? 'Bunkers right mover (no tracked cells yet)' : 'Bunkers right mover' };
    return { uv: uvKt(m.dir, m.spd), label: m.src === 'manual' ? 'typed' : 'typed (nothing better yet)' };
  }
  /** Model sounding at the centre for the levels and Bunkers motion. EDEX keeps only recent runs. */
  private async loadModel(c: { lat: number; lon: number }) {
    const end = this.endTime(), old = end !== null && Date.now() - end > MODEL_DAYS * 864e5, k = `${c.lat.toFixed(2)},${c.lon.toFixed(2)},${old ? end : 'now'}`; if (k === this.modelKey) return; this.modelKey = k; this.model = null; this.modelErr = '';
    if (old) { this.modelErr = 'no model data this old'; this.envChanged(); return; }
    try {
      const d = await json<{ ref: number; fcst: number; levels: Lev[] }>('modelsounding' + q({ model: 'RAP13', lat: c.lat.toFixed(2), lon: c.lon.toFixed(2) })); if (k !== this.modelKey) return;
      let rm: [number, number] | null = null; try { rm = analyze(d.levels).rm; } catch { /* too short */ }
      this.model = { env: envFrom(d.levels), rm, label: `RAP13 ${hhmm(d.ref + d.fcst * 1000)}` };
    } catch (e) { if (k === this.modelKey) this.modelErr = (e as Error).message.slice(0, 60); }
    this.envChanged();
  }
  /** Levels or motion changed: redo what depends on them. */
  private envChanged() {
    const g = this.gen; this.xsVols = new WeakMap(); // storm-relative sections follow the motion
    void Promise.all(this.frames.filter(f => f.vol).map(f => this.derive(f, f.vol!, false))).then(() => { if (g !== this.gen) return; this.shown = null; this.groundKey = ''; this.redraw(); if (this.xsLine) this.drawXs(); });
    this.groundKey = ''; this.panel(); this.redraw();
  }
  private async refresh() {
    if (!this.active || this.endTime() !== null || !this.frames.length) return; const g = this.gen;
    try {
      const r = await json<{ src: string; times: number[] }>('r3d/times' + q({ icao: this.cfg.site })); if (g !== this.gen) return; const last = this.frames[this.frames.length - 1].t;
      // Scans still in progress: fetch again for the tilts added since.
      for (const f of this.frames) if (f.vol?.h.radars.some(x => x.partial) && !f.busy) f.stale = true;
      const fresh = r.times.filter(t => t > last); if (!fresh.length) { if (this.frames.some(f => f.stale)) await this.fill(g); return; } const atEnd = this.idx === this.frames.length - 1;
      for (const t of fresh) this.frames.push({ t, vol: null, err: null, busy: false }); while (this.frames.length > this.cfg.frames) { this.frames.shift(); this.idx--; }
      if (atEnd) this.idx = this.frames.length - 1; this.idx = Math.max(0, this.idx); this.ui(); await this.fill(g);
    } catch { /* try again next time */ }
  }
  private async loadTerrain(c: { lat: number; lon: number }) {
    const k = `${c.lat.toFixed(3)},${c.lon.toFixed(3)},${this.cfg.km}`; if (k === this.terrKey) return; this.terrKey = k; this.terr = null; this.r.setTerrain(null, 2, this.cfg.km);
    try { const { h: th, buf, off } = await bin('r3d/terrain' + q({ lat: c.lat.toFixed(3), lon: c.lon.toFixed(3), km: this.cfg.km, n: 256 })); if (k !== this.terrKey) return; this.terr = new Int16Array(buf, off, th.n * th.n); this.terrN = th.n; this.r.setTerrain(this.terr, th.n, this.cfg.km); this.mapKey = ''; void this.loadMaps(c); }
    catch (e) { this.deps.toast(`Terrain unavailable (${(e as Error).message}); the ground is flat`); }
    this.redraw();
  }
  /** The loop's end: a case time, D2D's frame time, or null for live. */
  private endTime() { return this.cfg.caseTime ?? this.anchor; }
  private ground = (x: number, y: number) => this.terr ? groundAt(this.terr, this.terrN, this.cfg.km, x, y) : 0;
  private async loadMaps(c: { lat: number; lon: number }) {
    const k = `${c.lat},${c.lon},${this.cfg.km},${this.cfg.maps.join()},${!!this.terr}`; if (k === this.mapKey) return; this.mapKey = k;
    const p = gridProj(c), H = this.cfg.km / 2, sets = [];
    this.cities = [];
    if (this.cfg.maps.includes('city')) try {
      const fs = await cachedJson<Feature[]>('maps/city'); if (k !== this.mapKey) return;
      this.cities = fs.map(f => ({ f, pop: +(f.p.population || 0), xy: p.fwd(f.r[0][0][0], f.r[0][0][1]) })).filter(o => Math.abs(o.xy[0]) <= H * 1000 && Math.abs(o.xy[1]) <= H * 1000)
        .sort((a, b) => b.pop - a.pop || +(a.f.p.warngenlev || 9) - +(b.f.p.warngenlev || 9)).slice(0, 3000).map(o => ({ x: o.xy[0] / 1000, y: o.xy[1] / 1000, name: String(o.f.p.name) }));
    } catch { /* map unavailable */ }
    for (const t of this.cfg.maps) {
      if (t === 'city') continue;
      try {
        const fs = await cachedJson<Feature[]>('maps/' + t); if (k !== this.mapKey) return; const st = MAP_STYLES[t], hex = st[1];
        sets.push({ segs: fs.flatMap(f => clipLines(f.r, p, H)), color: [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)] as [number, number, number], alpha: t === 'county' ? .55 : .9 });
      } catch { /* map unavailable */ }
    }
    if (k !== this.mapKey) return; this.r.setLines(sets, this.ground); this.redraw();
  }

  // ------------------------------------------------------------ actions
  setSite(id: string) { this.cfg.site = id; this.cfg.centre = null; this.xsLine = null; this.xsEl.hidden = true; this.fieldAvail(); this.save(); this.resetView(false); this.reload(); this.panel(); }
  setField(f: Field) { this.cfg.field = f; this.fieldSel.value = f; this.save(); this.reload(); this.panel(); }
  /** Centre on a point with the nearest radar, at D2D's time (from D2D's map menu). */
  focus(lon: number, lat: number) {
    const near = neighbours(this.deps.sites(), lon, lat, 1, 460)[0]; this.cfg.site = near?.id ?? this.cfg.site; this.cfg.centre = { lon, lat }; this.cfg.caseTime = null; this.save(); this.fillSites(); this.resetView(false);
    if (this.active) this.reload();
  }
  private go(i: number) { if (!this.frames.length) return; this.setLoop(false); this.idx = (i + this.frames.length) % this.frames.length; this.ui(); }
  private setLoop(on: boolean) {
    this.looping = on; clearTimeout(this.loopT); this.ui();
    const tick = () => { if (!this.looping) return; const n = this.frames.length; if (n > 1) { this.idx = (this.idx + 1) % n; this.ui(); } this.loopT = window.setTimeout(tick, this.idx === n - 1 ? 1500 : 450); };
    if (on) this.loopT = window.setTimeout(tick, 300);
  }
  private setSampling(on: boolean) { this.sampling = on; if (!on) this.hover = null; this.ui(); this.redraw(); }
  private startXs() {
    if (this.picking === 'xs' || this.xsLine) { this.picking = null; this.xsA = null; this.xsLine = null; this.xsEl.hidden = true; this.ui(); this.redraw(); return; }
    this.picking = 'xs'; this.xsA = null; this.deps.toast('Cross section: click the start point on the ground, then the end point'); this.ui();
  }
  resetView(draw = true) { const t = this.cfg.ztop / 1000 * this.cfg.exag, w = this.view.clientWidth, ht = this.view.clientHeight; this.orbit = homeOrbit(this.cfg.km, t, w && ht ? w / ht : 1.5); if (draw) this.redraw(); }
  private redraw() { this.dirty = true; }
  private ui() {
    this.playBtn.textContent = this.looping ? '⏸ Stop' : '⟳ Loop'; this.playBtn.classList.toggle('on', this.looping); this.sampBtn.classList.toggle('on', this.sampling); this.xsBtn.classList.toggle('on', this.picking === 'xs' || !!this.xsLine);
    const f = this.frames[this.idx], n = this.frames.filter(x => x.vol).length, busy = this.frames.some(x => x.busy);
    this.frameLbl.textContent = f ? `${this.idx + 1}/${this.frames.length}  ${zlabel(f.t)}${busy ? `  (loading ${n}/${this.frames.length})` : ''}` : this.msg || 'No volumes';
    this.view.classList.toggle('picking', !!this.picking); this.cellList(); this.showMotion(); this.redraw();
  }

  // ------------------------------------------------------------ settings panel
  private panel() {
    if (!this.cfg.side) return; const c = this.cfg, f = this.info, tf = this.tf, set = (fn: () => void, reload = false) => { fn(); this.save(); if (reload) this.reload(); this.redraw(); };
    const sec = (t: string, ...k: (Node | null)[]) => h('div', { class: 'r3dsec' }, h('b', {}, t), ...k);
    const chk = (l: string, v: boolean, on: (b: boolean) => void, title = '') => { const x = h('input', { type: 'checkbox', checked: v, onchange: () => on(x.checked) }); return h('label', { class: 'field', title }, x, l); };
    const num = (v: number, step: number, on: (x: number) => void) => h('input', { type: 'number', value: String(v), step: String(step), style: 'width:6em', onchange: (e: Event) => { const x = +(e.target as HTMLInputElement).value; if (Number.isFinite(x)) on(x); } });
    const tfSet = (k: 'lo' | 'hi' | 'opacity', x: number) => set(() => { c.tf[c.field] = { ...{ lo: tf.lo, hi: tf.hi, opacity: tf.opacity }, [k]: x }; });
    const zMax = c.ztop / 1000, hl = (km: number) => fmtHt(km * 1000, this.hunit, true);
    const cap = h('span', { class: 'hint' }, hl(c.cappi.km)), ew = h('span', { class: 'hint' }, fmtDist(c.ew.km * 1000, this.dunit)), ns = h('span', { class: 'hint' }, fmtDist(c.ns.km * 1000, this.dunit));
    const multi = !f.single && !this.siteObj()?.tdwr;
    this.side.replaceChildren(
      sec('Data',
        field('Neighbouring radars', select([['0', 'None (one radar)'], ['1', '1 nearest'], ['2', '2 nearest'], ['3', '3 nearest'], ['4', '4 nearest']], String(c.stitch), v => set(() => { c.stitch = +v; }, true))),
        multi ? null : h('span', { class: 'hint' }, f.single ? `${f.name} is measured toward or away from each radar, so it is never merged.` : 'TDWRs are not merged with other radars.'),
        field('Box width', select(['120', '160', '240', '320', '480'].map(x => [x, `${x} km`] as [string, string]), String(c.km), v => set(() => { c.km = +v; this.resetView(false); }, true))),
        field('Top', select(['12000', '16000', '20000'].map(x => [x, fmtHt(+x, this.hunit)] as [string, string]), String(c.ztop), v => set(() => { c.ztop = +v; }, true))),
        field('Quality', select(Object.entries(QUAL).map(([k, x]) => [k, x[2]] as [string, string]), c.quality, v => set(() => { c.quality = v as Quality; }, true))),
        field('Frames', select(['1', '4', '6', '8', '12'], String(c.frames), v => set(() => { c.frames = +v; }, true))),
        this.casePicker(),
        h('div', { class: 'btns' }, h('button', { title: 'Click the ground to centre the box there', onclick: () => { this.picking = 'centre'; this.deps.toast('Click the ground where the box should be centred'); this.ui(); } }, 'Pick centre'), h('button', { disabled: !c.centre, onclick: () => set(() => { c.centre = null; }, true) }, `Centre on ${c.site.toUpperCase()}`)),
        h('span', { class: 'hint' }, this.src === 'edex' ? 'Source: EDEX Level III, lowest tilts only (no Level II for this radar). Storm tops may be cut off.' : 'Source: NEXRAD Level II (all tilts) from NSF Unidata\'s public AWS archive.')),
      sec('Display',
        field('Show', select([['both', 'Volume and surfaces'], ['vol', 'Volume'], ['iso', 'Surfaces only']], c.render, v => set(() => { c.render = v as Cfg['render']; }))),
        field(f.ramp === 'abs' ? 'Speeds from' : 'Values from', num(tf.lo, f.dec > 1 ? .05 : 1, x => tfSet('lo', x))), field('to', num(tf.hi, f.dec > 1 ? .05 : 1, x => tfSet('hi', x))),
        h('span', { class: 'hint' }, f.ramp === 'up' ? 'Higher values are more solid.' : f.ramp === 'down' ? 'Lower values are more solid (low CC: debris, hail, mixed echoes).' : 'Inbound and outbound speeds above the first value; faster is more solid.'),
        field('Opacity', range(.05, 1, .05, tf.opacity, x => tfSet('opacity', x))),
        field('Surfaces at', h('input', { type: 'text', value: this.isoLevels.join(', '), style: 'width:9em', title: 'Up to three values, e.g. 30, 50, 60', onchange: (e: Event) => { const l = (e.target as HTMLInputElement).value.split(/[ ,]+/).map(Number).filter(Number.isFinite).slice(0, 3).sort((a, b) => a - b); set(() => { c.iso[c.field] = l; }); } })),
        chk('Lighting', c.light, v => set(() => { c.light = v; })),
        field('Vertical stretch', range(1, 8, .5, c.exag, x => { const k = this.orbit.tz / c.exag; c.exag = x; this.orbit.tz = k * x; this.save(); this.redraw(); }))),
      this.stormSec(sec, chk, num),
      sec('Slices',
        h('div', { class: 'r3drow' }, chk('Horizontal (CAPPI)', c.cappi.on, v => set(() => { c.cappi.on = v; })), cap),
        range(.5, zMax - .25, .25, c.cappi.km, x => { c.cappi.km = x; cap.textContent = hl(x); this.save(); this.redraw(); }),
        h('div', { class: 'r3drow' }, chk('West-east', c.ew.on, v => set(() => { c.ew.on = v; })), ew),
        range(-c.km / 2, c.km / 2, 1, c.ew.km, x => { c.ew.km = x; ew.textContent = `${fmtDist(Math.abs(x) * 1000, this.dunit)} ${x < 0 ? 'S' : 'N'}`; this.save(); this.redraw(); }),
        h('div', { class: 'r3drow' }, chk('South-north', c.ns.on, v => set(() => { c.ns.on = v; })), ns),
        range(-c.km / 2, c.km / 2, 1, c.ns.km, x => { c.ns.km = x; ns.textContent = `${fmtDist(Math.abs(x) * 1000, this.dunit)} ${x < 0 ? 'W' : 'E'}`; this.save(); this.redraw(); }),
        h('span', { class: 'hint' }, 'Cross Section in the toolbar draws a vertical slice between two points you click.')),
      sec('Maps', ...MAPS3.map(t => chk(MAP_STYLES[t][0], c.maps.includes(t), v => { c.maps = v ? [...c.maps, t] : c.maps.filter(x => x !== t); this.save(); void this.loadMaps(this.centre()); })),
        chk('My location', this.locOn(), v => { c.loc = v; this.save(); if (v) this.freshLoc(true); this.panel(); this.redraw(); }, "The device's location, as D2D's Use My Location (the browser asks first)"),
        this.locOn() ? h('div', { class: 'btns' }, h('button', { disabled: !myLoc(), title: 'Centre the box on your location with the nearest radar', onclick: () => { const l = myLoc(); if (l) { this.focus(l.lon, l.lat); this.panel(); } } }, 'Centre on me'), h('button', { onclick: () => this.freshLoc(true) }, 'Refresh')) : null,
        this.locOn() ? h('span', { class: 'hint' }, (() => { const l = myLoc(); return l ? `${locText(l)}, found ${ageText(l.t)}. Sample gives the distance from you.` : 'Finding your location…'; })()) : null),
      sec('Units', field('Distance', select(DIST_UNITS, this.dunit, v => { this.dunit = distUnit(v); localStorage.setItem('xsDist', this.dunit); this.panel(); this.drawXs(); this.redraw(); })),
        field('Height', select(HT_UNITS, this.hunit, v => { this.hunit = htUnit(v); localStorage.setItem('xsHt', this.hunit); this.panel(); this.drawXs(); this.redraw(); }))),
      h('div', { class: 'hint', style: 'padding:6px 8px' }, 'Drag to orbit, right-drag or Shift-drag to pan, wheel or pinch to zoom, double-click to reset. Grids are interpolated between the radar\'s tilts; gaps above the top tilt and below the lowest beam stay empty.'));
  }

  /** Storm tools: hail levels, column maps, cell tracks and storm motion. */
  private stormSec(sec: (t: string, ...k: (Node | null)[]) => HTMLElement, chk: (l: string, v: boolean, on: (b: boolean) => void, title?: string) => HTMLElement, num: (v: number, step: number, on: (x: number) => void) => HTMLElement) {
    const c = this.cfg, refl = c.field === 'REF', per = this.hunit === 'kft' ? 304.8 : 1000, set = (fn: () => void) => { fn(); this.save(); this.envChanged(); };
    const env = this.env(); this.showMotion();
    const lev = (k: 'z0' | 'z20') => num(+(c.env[k] / per).toFixed(1), .5, x => set(() => { c.env[k] = x * per; }));
    return sec('Storm tools',
      chk('0 °C and −20 °C levels', c.levels, v => { c.levels = v; this.save(); this.redraw(); if (this.xsLine) this.drawXs(); }, 'Rings round the box at the hail growth zone'),
      field('Levels from', select([['model', 'Model (RAP13)'], ['manual', 'Typed']], c.env.src, v => set(() => { c.env.src = v as 'model' | 'manual'; }))),
      c.env.src === 'manual' || !this.model?.env ? h('div', { class: 'r3drow' }, h('span', { class: 'hint' }, `0 °C (${this.hunit})`), lev('z0'), h('span', { class: 'hint' }, '−20 °C'), lev('z20')) : null,
      h('span', { class: 'hint' }, env ? `0 °C ${fmtHt(env.z0, this.hunit, true)}, −20 °C ${fmtHt(env.z20, this.hunit, true)} MSL (${this.envLabel()}).` : 'No usable levels: MESH is off.'),
      field('Ground map', select(Object.entries({ none: 'None', ...Object.fromEntries(Object.entries(GROUND).map(([k, g]) => [k, g.name])) }) as [string, string][], c.ground, v => { c.ground = v as GroundKind; this.save(); this.groundKey = ''; this.redraw(); })),
      chk('Cell tracks', c.tracks, v => { c.tracks = v; this.save(); this.redraw(); }, 'The strongest cells (50 dBZ or VIL 20 kg/m² or more), followed through the loop'),
      refl ? null : h('span', { class: 'hint' }, 'Ground maps and cell tracks come from reflectivity.'),
      field('Winds from', select(WIND_MODELS, c.wind.model, v => { c.wind.model = v; this.save(); this.redraw(); if (this.xsLine) this.drawXs(); })),
      chk('Model wind in Sample', c.wind.sample, v => { c.wind.sample = v; this.save(); this.redraw(); }, 'The model wind at the sampled point and height, valid nearest the frame time'),
      chk('Model winds on cross section', c.wind.xs, v => { c.wind.xs = v; this.save(); if (this.xsLine) this.drawXs(); }),
      chk('Radar VWP in Sample and cross section', c.wind.vwp, v => { c.wind.vwp = v; this.save(); this.redraw(); if (this.xsLine) this.drawXs(); }, "The radar's VAD Wind Profile (from EDEX) nearest the frame time"),
      chk('VWP barbs above the radar', c.wind.vwp3d, v => { c.wind.vwp3d = v; this.save(); this.redraw(); }),
      field('Storm motion', select([['track', 'Tracked cells'], ['bunkers', 'Bunkers right mover'], ['manual', 'Typed']], c.motion.src, v => set(() => { c.motion.src = v as Cfg['motion']['src']; }))),
      c.motion.src === 'manual' ? h('div', { class: 'r3drow' }, h('span', { class: 'hint' }, 'From °'), num(c.motion.dir, 5, x => set(() => { c.motion.dir = (x % 360 + 360) % 360; })), h('span', { class: 'hint' }, 'kt'), num(c.motion.spd, 1, x => set(() => { c.motion.spd = Math.max(0, x); }))) : null,
      this.motionHint,
      this.cellsEl);
  }
  /** The tracked cells at the current frame, biggest VIL first; click one to centre the view on it. */
  private showMotion() { const mo = this.motion(), [d, sp] = dirSpd(mo.uv[0] * 1852 / 60000, mo.uv[1] * 1852 / 60000); this.motionHint.textContent = `From ${Math.round(d)}° at ${Math.round(sp)} kt (${mo.label}). Storm-Relative Velocity subtracts it.`; }
  /** The strongest cells at a frame (50 dBZ or VIL 20 kg/m² or more), biggest VIL first, at most 12. */
  private strongest(t: number) {
    const at = (tr: Track) => tr.pts.find(q => q.t === t)?.cell;
    return this.tracks.filter(tr => { const c = at(tr); return c && (c.maxZ >= 50 || c.vil >= 20); }).sort((a, b) => at(b)!.vil - at(a)!.vil).slice(0, 12);
  }
  private cellList() {
    const f = this.frames[this.idx], now = f ? this.strongest(f.t) : [];
    if (!now.length) { this.cellsEl.replaceChildren(this.cfg.field === 'REF' && f?.cells ? h('span', { class: 'hint' }, 'No cells of 50 dBZ or more.') : ''); return; }
    const ht = (m: number) => Number.isFinite(m) ? (m / (this.hunit === 'kft' ? 304.8 : 1000)).toFixed(0) : '–';
    const rows = now.slice(0, 12).map(t => {
      const c = t.pts.find(q => q.t === f!.t)!.cell, [d, sp] = dirSpd(t.u, t.v);
      return h('tr', { title: 'Centre the view on this cell', onclick: () => { this.orbit = { ...this.orbit, tx: c.x, ty: c.y, tz: 0, dist: Math.min(this.orbit.dist, 50 + (Number.isFinite(c.top) ? c.top / 1000 : 12) * this.cfg.exag * 2.5) }; this.redraw(); } },
        h('td', {}, t.id), h('td', {}, c.maxZ.toFixed(0)), h('td', {}, ht(c.top)), h('td', {}, ht(c.top50)), h('td', {}, c.vil.toFixed(0)), h('td', {}, Number.isFinite(c.mesh) ? (c.mesh / 25.4).toFixed(2) : '–'), h('td', {}, t.pts.length > 1 ? `${Math.round(d)}/${Math.round(sp)}` : 'new'));
    });
    this.cellsEl.replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, ...['Cell', 'dBZ', `Top ${this.hunit}`, `50 dBZ`, 'VIL', 'MESH in', 'From/kt'].map(x => h('th', {}, x)))), h('tbody', {}, ...rows)),
      h('span', { class: 'hint' }, 'Top: 18 dBZ echo top. VIL kg/m². MESH: expected largest hail. Click a row to centre on it.'));
  }

  /** Live data or a past case: the loop ends at a UTC time typed here (Level II goes back to the 1990s). */
  private casePicker() {
    const c = this.cfg, iso = (ms: number) => new Date(ms).toISOString().slice(0, 16);
    const inp = h('input', { type: 'datetime-local', value: iso(c.caseTime ?? Date.now()), disabled: c.caseTime === null, style: 'max-width:180px', onchange: () => { const t = Date.parse(inp.value + 'Z'); if (Number.isFinite(t)) { c.caseTime = Math.min(t, Date.now()); this.save(); this.reload(); } } });
    const mode = select([['live', 'Latest (live)'], ['case', 'Past case (UTC)']], c.caseTime === null ? 'live' : 'case', v => { c.caseTime = v === 'case' ? Date.parse(inp.value + 'Z') || Date.now() : null; this.save(); this.reload(); this.panel(); });
    return h('div', { style: 'display:flex;flex-direction:column;gap:4px' }, field('Time', mode), c.caseTime === null ? null : inp, this.anchor !== null && c.caseTime === null ? h('span', { class: 'hint' }, `Ending at the D2D frame, ${zlabel(this.anchor)}`) : null);
  }

  // ------------------------------------------------------------ drawing
  private frameLoop() {
    const tick = () => { if (this.dirty && this.active) { this.dirty = false; this.paint(); } requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }
  private slices(): Slice[] {
    const c = this.cfg, s: Slice[] = [];
    if (c.cappi.on) s.push({ kind: 'z', at: c.cappi.km }); if (c.ew.on) s.push({ kind: 'y', at: c.ew.km }); if (c.ns.on) s.push({ kind: 'x', at: c.ns.km });
    if (this.xsLine) s.push({ kind: 'line', a: this.xsLine[0], b: this.xsLine[1] }); return s;
  }
  private paint() {
    const w = this.view.clientWidth, ht = this.view.clientHeight; if (!w || !ht) return;
    const dpr = Math.min(devicePixelRatio || 1, small() ? 1 : 1.5) * (this.fast ? (small() ? .5 : .6) : 1), W = Math.round(w * dpr), H = Math.round(ht * dpr);
    if (this.gl.width !== W || this.gl.height !== H) { this.gl.width = W; this.gl.height = H; }
    const odpr = devicePixelRatio || 1, OW = Math.round(w * odpr), OH = Math.round(ht * odpr); if (this.ov.width !== OW || this.ov.height !== OH) { this.ov.width = OW; this.ov.height = OH; }
    const f = this.frames[this.idx], v = f?.vol ?? this.shown;
    if (v && v !== this.shown) { this.r.setVolume(v); this.shown = v; if (this.xsLine) this.drawXs(); }
    if (v) { const fi = FIELD_INFO[v.h.field]; this.r.setColormap(cmapBytes(cm(fi.cmap)), fi.min, fi.max); }
    const c = this.cfg, iso = this.isoLevels, mode = (c.render !== 'iso' ? 1 : 0) | (c.render !== 'vol' && iso.length ? 2 : 0);
    this.groundMap(f?.vol || isPtype(c.ground) ? f ?? null : null); const env = c.levels ? this.env() : null;
    const p = v ? gridProj(v.h) : gridProj(this.centre());
    const marks = (v?.h.radars ?? []).map(r => { const [x, y] = p.fwd(r.lon, r.lat); return { x: x / 1000, y: y / 1000, zKm: r.h / 1000 }; }).filter(m => Math.abs(m.x) <= c.km / 2 && Math.abs(m.y) <= c.km / 2);
    this.vp = this.r.draw({ orbit: this.orbit, exag: c.exag, transfer: this.tf, mode, iso, isoA: iso.map((_, i) => iso.length === 1 ? .8 : [.28, .55, .9][i + 3 - iso.length]), light: c.light, slices: this.slices(), fast: this.fast, marks, levels: env ? [{ zKm: env.z0 / 1000, rgb: LEVEL_RGB[0] }, { zKm: env.z20 / 1000, rgb: LEVEL_RGB[1] }] : [] });
    this.overlay(v, w, ht, p);
  }
  /** Show my location: the 3D setting, else D2D's Use My Location. */
  private locOn() { return this.cfg.loc ?? prefs.geoHome; }
  /** Ask the browser for a fresh location now and then (at most every five minutes) while it is shown. */
  private freshLoc(force = false) {
    if (!this.locOn()) return; const l = myLoc(); if (!force && ((l && Date.now() - l.t < 300e3) || Date.now() - this.locAsked < 300e3)) return; this.locAsked = Date.now();
    locate().then(() => { this.redraw(); this.panel(); }, e => { if (force) this.deps.toast((e as Error).message); });
  }
  /** "12 mi NNE of you" for a point, or null. */
  private fromMe(lon: number, lat: number) {
    const l = this.locOn() ? myLoc() : null; if (!l) return null; const [d, az] = distAz(l.lon, l.lat, lon, lat);
    if (d < Math.max(l.acc, 500)) return 'at your location';
    const pts = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    return `${fmtDist(d, this.dunit, true)} ${pts[Math.round(((az % 360) + 360) % 360 / 22.5) % 16]} of you`;
  }
  /** Model precipitation type for a frame time on the ground grid: fetched once per frame and box. */
  private ptFor(kind: 'ptRAP13' | 'ptHRRR', t: number) {
    const model = kind.slice(2), c = this.centre(), n = QUAL[this.cfg.quality][0], key = `${model},${Math.round(t / 900e3)},${c.lat.toFixed(3)},${c.lon.toFixed(3)},${this.cfg.km},${n}`;
    const hit = this.pts.get(key); if (hit) return this.pt = hit;
    const e: PtGrid = { key, q: null, n, label: '', err: '' }; this.pts.set(key, e); this.pt = e; if (this.pts.size > 24) this.pts.delete(this.pts.keys().next().value!);
    if (Date.now() - t > MODEL_DAYS * 864e5) { e.err = 'no model data this old'; return e; }
    bin('r3d/ptype' + q({ model, t: Math.round(t), lat: c.lat.toFixed(3), lon: c.lon.toFixed(3), km: this.cfg.km, n })).then(({ h: hd, buf, off }) => {
      const hh = hd as { ref: number; fcst: number; n: number };
      e.q = new Uint8Array(buf, off, hh.n * hh.n); e.n = hh.n; e.label = `${model} ${hhmm(hh.ref)} +${Math.round(hh.fcst / 3600)}h, valid ${hhmm(hh.ref + hh.fcst * 1000)}`;
    }, err => { e.err = (err as Error).message.slice(0, 70); }).then(() => { this.groundKey = ''; this.redraw(); });
    return e;
  }
  /** Upload the ground map for a frame (or clear it): radar column products from reflectivity, or a model's precipitation type. */
  private groundMap(f: Frame | null) {
    const kind = this.cfg.ground;
    if (isPtype(kind)) {
      const fr = f ?? this.frames[this.idx], pt = fr ? this.ptFor(kind, fr.t) : null, key = pt ? `pt,${pt.key},${!!pt.q}` : 'none'; if (key === this.groundKey) return; this.groundKey = key;
      if (!pt?.q) { this.r.setGround(null, 2); return; }
      const n = pt.n, rgba = new Uint8Array(n * n * 4);
      for (let o = 0; o < n * n; o++) { const col = ptypeColor(pt.q[o], PTYPES.map(p => p[1])); if (col) { rgba[o * 4] = col[0]; rgba[o * 4 + 1] = col[1]; rgba[o * 4 + 2] = col[2]; rgba[o * 4 + 3] = 215; } }
      this.r.setGround(rgba, n); return;
    }
    const cols = kind !== 'none' && f?.vol?.h.field === 'REF' ? f.cols : undefined, key = cols ? `${f!.t},${kind},${f!.colsKey}` : 'none'; if (key === this.groundKey) return; this.groundKey = key;
    if (!cols || kind === 'none') { this.r.setGround(null, 2); return; }
    const n = cols.n, rgba = new Uint8Array(n * n * 4), refm = kind === 'comp' || kind === 'base' ? cmapRGBA(cm(FIELD_INFO.REF.cmap)) : null, fi = FIELD_INFO.REF;
    for (let o = 0; o < n * n; o++) {
      const x = groundValue(cols, kind, o); let c: number[] | null = null;
      if (refm) { if (x >= 5) c = refm[Math.max(0, Math.min(refm.length - 1, Math.floor((x - fi.min) / (fi.max - fi.min) * refm.length)))]; } else c = stopColor(GROUND[kind].stops, x);
      if (c) { rgba[o * 4] = c[0]; rgba[o * 4 + 1] = c[1]; rgba[o * 4 + 2] = c[2]; rgba[o * 4 + 3] = 225; }
    }
    this.r.setGround(rgba, n);
  }
  private overlay(v: Vol | null, w: number, ht: number, p: ReturnType<typeof gridProj>) {
    const x = this.ov.getContext('2d')!, k = devicePixelRatio || 1, c = this.cfg, vp = this.vp!; x.setTransform(k, 0, 0, k, 0, 0); x.clearRect(0, 0, w, ht);
    x.font = `${w < 520 ? 10 : 12}px ` + getComputedStyle(document.body).getPropertyValue('--mono'); x.textBaseline = 'middle'; x.shadowColor = '#000'; x.shadowBlur = 3;
    const S = (q: [number, number, number]) => toScreen(vp, q, w, ht), H = c.km / 2, top = c.ztop / 1000 * c.exag;
    // Height labels on the near-left corner, north marker, radar names
    x.fillStyle = '#9aa3ad'; x.textAlign = 'right';
    // on the vertical edge furthest left on screen
    const edge = ([[-H, -H], [H, -H], [H, H], [-H, H]] as [number, number][]).map(e => ({ e, s: S([e[0], e[1], 0]) })).filter(q => q.s).sort((a, b) => a.s![0] - b.s![0])[0]?.e;
    if (edge) for (let km = 2; km * 1000 < c.ztop; km += 2) { const s = S([edge[0], edge[1], km * c.exag]); if (!s) continue; const right = s[0] > 70; x.textAlign = right ? 'right' : 'left'; x.fillText(fmtHt(km * 1000, this.hunit), s[0] + (right ? -6 : 6), s[1]); }
    const env = c.levels ? this.env() : null;
    if (edge && env && this.orbit.pitch < 75) [env.z0, env.z20].forEach((z, i) => { const s = S([edge[0], edge[1], z / 1000 * c.exag]); if (!s || z >= c.ztop) return; const right = s[0] > 150; x.textAlign = right ? 'right' : 'left'; x.fillStyle = LEVEL_CSS[i]; x.fillText(`${i ? '−20' : '0'} °C ${fmtHt(z, this.hunit, true)}`, s[0] + (right ? -70 : 70), s[1]); });
    this.drawTracks(x, S);
    const nn = S([0, H, 0]); if (nn) { x.fillStyle = '#e8e8e8'; x.textAlign = 'center'; x.fillText('N', nn[0], nn[1] - 10); }
    x.textAlign = 'left';
    for (const r of v?.h.radars ?? []) { const [a, b] = p.fwd(r.lon, r.lat); const s = S([a / 1000, b / 1000, (r.h / 1000 + 1.3) * c.exag]); if (s && Math.abs(a / 1000) <= H && Math.abs(b / 1000) <= H) { x.fillStyle = '#fff'; x.fillText(r.id.toUpperCase(), s[0] + 4, s[1]); } }
    if (this.xsLine) {
      // Labels at the top; handles on the ground to drag the ends, or the middle to move the whole line.
      for (const [i, e] of this.xsLine.entries()) { const s = S([e[0], e[1], top]); if (s) { x.fillStyle = '#ffd24a'; x.fillText(i ? 'B' : 'A', s[0] + 4, s[1]); } }
      for (const hd of this.xsHandles()) { x.fillStyle = hd.kind === 'move' ? 'rgba(255,210,74,.85)' : '#ffd24a'; x.strokeStyle = '#000'; x.beginPath(); if (hd.kind === 'move') x.arc(hd.s[0], hd.s[1], 5, 0, 7); else x.rect(hd.s[0] - 5, hd.s[1] - 5, 10, 10); x.fill(); x.stroke(); }
    }
    if (this.cities.length && c.maps.includes('city')) {
      // Biggest places first, no closer than about 70 px on screen, at most 60.
      const placed: [number, number][] = []; x.textAlign = 'left'; x.textBaseline = 'middle'; x.font = `${w < 520 ? 10 : 11}px system-ui`;
      for (const ct of this.cities) {
        const s = S([ct.x, ct.y, this.ground(ct.x, ct.y) / 1000 * c.exag + .02]); if (!s || s[0] < 0 || s[1] < 0 || s[0] > w || s[1] > ht) continue;
        if (placed.some(q => Math.abs(q[0] - s[0]) < 70 && Math.abs(q[1] - s[1]) < 22)) continue; placed.push(s); if (placed.length > 60) break;
        x.fillStyle = '#fff'; x.fillRect(s[0] - 1.5, s[1] - 1.5, 3, 3); x.fillStyle = 'rgba(0,0,0,.65)'; x.fillText(ct.name, s[0] + 5.6, s[1] + .6); x.fillStyle = '#e6e6e6'; x.fillText(ct.name, s[0] + 5, s[1]);
      }
      x.font = `${w < 520 ? 10 : 11}px ` + getComputedStyle(document.body).getPropertyValue('--mono');
    }
    const me = this.locOn() ? myLoc() : null;
    if (me) {
      // A pin: a dot on the ground with a stalk up to a label, in D2D's location blue.
      const [mx, my] = p.fwd(me.lon, me.lat).map(m => m / 1000);
      if (Math.abs(mx) <= H && Math.abs(my) <= H) {
        const gz = this.ground(mx, my) / 1000 * c.exag, g0 = S([mx, my, gz + .02]), g1 = S([mx, my, gz + 1.5 * c.exag]);
        if (g0 && g1) {
          x.strokeStyle = 'rgba(59,157,255,.9)'; x.lineWidth = 1.5; x.beginPath(); x.moveTo(...g0); x.lineTo(...g1); x.stroke(); x.lineWidth = 1;
          x.beginPath(); x.arc(g0[0], g0[1], 5, 0, 7); x.fillStyle = '#3b9dff'; x.fill(); x.lineWidth = 2; x.strokeStyle = '#fff'; x.stroke(); x.lineWidth = 1;
          x.textAlign = 'center'; x.fillStyle = '#7fb8ff'; x.fillText('You', g1[0], g1[1] - 8);
        }
      }
    }
    if (c.wind.vwp3d && v) this.vwpColumn(x, v, S);
    if (this.xsMark) { const m = this.xsMark, s = S([m[0], m[1], m[2] / 1000 * c.exag]), g = S([m[0], m[1], this.ground(m[0], m[1]) / 1000 * c.exag]); if (s && g) { x.strokeStyle = '#fff'; x.setLineDash([3, 3]); x.beginPath(); x.moveTo(...g); x.lineTo(...s); x.stroke(); x.setLineDash([]); x.beginPath(); x.arc(s[0], s[1], 5, 0, 7); x.stroke(); } }
    if (this.xsA && this.picking === 'xs') { const s = S([this.xsA[0], this.xsA[1], this.ground(...this.xsA) / 1000 * c.exag]); if (s) { x.fillStyle = '#ffd24a'; x.beginPath(); x.arc(s[0], s[1], 4, 0, 7); x.fill(); x.fillText('A', s[0] + 6, s[1]); } }
    // Legend
    x.textAlign = 'right'; const f = this.frames[this.idx], lines: [string, string][] = [];
    if (v) {
      const fi = FIELD_INFO[v.h.field], main = v.h.radars[0], src = (r: { src: string }) => r.src === 'l2' ? 'Level II' : 'EDEX tilts';
      lines.push([`${c.site.toUpperCase()} 3D ${fi.name} (${v.h.unit || '—'})  ${zlabel(f?.t ?? main?.t ?? 0)}${f && !f.vol ? '  (loading)' : ''}`, '#fff']);
      if (main) lines.push([`${src(main)}${main.vcp ? `, VCP ${main.vcp}` : ''}, ${main.elevs.length > 1 ? `tilts ${main.elevs[0].toFixed(1)}–${main.elevs[main.elevs.length - 1].toFixed(1)}°` : main.elevs.length ? `tilt ${main.elevs[0].toFixed(1)}°` : 'no complete tilt yet'}${main.partial ? ' so far (scan in progress)' : ''}`, main.partial ? '#ffd24a' : '#c8d0da']);
      if (v.h.radars.length > 1) lines.push([`Merged with ${v.h.radars.slice(1).map(r => `${r.id.toUpperCase()} ${hhmm(r.t)}${r.src === 'edex' ? ' (EDEX)' : r.partial ? ' (in progress)' : ''}`).join(', ')}`, '#c8d0da']);
      if (v.h.field === 'SRV') { const mo = this.motion(), [d, sp] = dirSpd(mo.uv[0] * 1852 / 60000, mo.uv[1] * 1852 / 60000); lines.push([`Storm motion from ${Math.round(d)}° at ${Math.round(sp)} kt (${mo.label})`, '#c8d0da']); }
      const env = this.env(); if (env && (c.levels || c.ground === 'mesh')) lines.push([`0 °C ${fmtHt(env.z0, this.hunit, true)}, −20 °C ${fmtHt(env.z20, this.hunit, true)} (${this.envLabel()})`, '#c8d0da']);
      const me = this.locOn() ? myLoc() : null; if (me) { const [mx, my] = p.fwd(me.lon, me.lat).map(m => m / 1000); if (Math.abs(mx) > c.km / 2 || Math.abs(my) > c.km / 2) lines.push([`My location is outside the box (${this.fromMe(v.h.lon, v.h.lat)?.replace(' of you', ' from you')} to the centre)`, '#7fb8ff']); }
      const want = this.ids().length; if (v.h.radars.length < want) lines.push([`${want - v.h.radars.length} neighbouring radar${want - v.h.radars.length > 1 ? 's' : ''} had no volume near this time`, '#ffb066']);
    } else lines.push([this.msg || (f?.err ? `No volume: ${f.err}` : f ? 'Loading volume...' : 'No volumes'), this.msg.startsWith('3D Radar:') || f?.err ? '#ffb066' : '#fff']);
    if (f?.err && v) lines.push([`This frame: ${f.err}`, '#ffb066']);
    // Wrap long lines on narrow screens.
    const out: [string, string][] = []; for (const [t, col] of lines) { let cur = ''; for (const wd of t.split(' ')) { const nx = cur ? cur + ' ' + wd : wd; if (cur && x.measureText(nx).width > w - 16) { out.push([cur, col]); cur = wd; } else cur = nx; } out.push([cur, col]); }
    const lh = w < 520 ? 13 : 16; out.forEach(([t, col], i) => { x.fillStyle = col; x.fillText(t, w - 8, 14 + i * lh); });
    if (v) this.colorBar(x, v.h, w, ht); if ((v || isPtype(c.ground)) && (this.groundKey !== 'none' || isPtype(c.ground)) && c.ground !== 'none') this.groundBar(x, ht);
    if (this.sampling && this.hover && v) this.readout(x, v, w, ht, p);
    x.shadowBlur = 0;
  }
  private colorBar(x: CanvasRenderingContext2D, hd: VolHeader, w: number, ht: number) {
    const fi = FIELD_INFO[hd.field], m = cmapRGBA(cm(fi.cmap)), bw = Math.min(420, w - 40), x0 = (w - bw) / 2, y0 = ht - 30, t = this.tf;
    for (let i = 0; i < bw; i++) { const val = fi.min + (fi.max - fi.min) * i / bw, cc = m[Math.min(m.length - 1, Math.floor(i / bw * m.length))], a = alphaOf(t, val) > 0 ? 1 : .25; x.fillStyle = `rgba(${cc[0]},${cc[1]},${cc[2]},${a})`; x.fillRect(x0 + i, y0, 1, 12); }
    x.strokeStyle = '#000'; x.strokeRect(x0, y0, bw, 12); x.fillStyle = '#ddd'; x.textAlign = 'center';
    const ticks = 6; for (let i = 0; i <= ticks; i++) { const val = fi.min + (fi.max - fi.min) * i / ticks; x.fillText(val.toFixed(fi.dec > 1 ? 1 : 0), x0 + bw * i / ticks, y0 + 22); }
    x.textAlign = 'left'; x.fillText(`${hd.unit}  (faded: hidden)`, x0 + bw + 8, y0 + 6);
  }
  /** Cell tracks at the current frame: past path, the cell at its echo top, and 15-60 minute forecast points. */
  private drawTracks(x: CanvasRenderingContext2D, S: (q: [number, number, number]) => [number, number] | null) {
    const f = this.frames[this.idx], c = this.cfg; if (!c.tracks || !f || this.shown?.h.field !== 'REF') return; const H = c.km / 2, inBox = (a: number, b: number) => Math.abs(a) <= H && Math.abs(b) <= H;
    const G = (a: number, b: number) => S([a, b, this.ground(a, b) / 1000 * c.exag + .05]);
    for (const t of this.strongest(f.t)) {
      const i = t.pts.findIndex(q => q.t === f.t); if (i < 0) continue; const cur = t.pts[i], past = t.pts.slice(0, i + 1);
      x.strokeStyle = 'rgba(255,255,255,.85)'; x.lineWidth = 1.5; x.setLineDash([]); x.beginPath(); past.forEach((q, k) => { const s = G(q.x, q.y); if (s) k ? x.lineTo(...s) : x.moveTo(...s); }); x.stroke();
      x.fillStyle = '#fff'; for (const q of past.slice(0, -1)) { const s = G(q.x, q.y); if (s) { x.beginPath(); x.arc(s[0], s[1], 2, 0, 7); x.fill(); } }
      if (i === t.pts.length - 1 && t.pts.length > 2) {
        x.strokeStyle = 'rgba(255,210,74,.9)'; x.setLineDash([5, 4]); x.beginPath(); const s0 = G(cur.x, cur.y); if (s0) x.moveTo(...s0);
        const fc = [15, 30, 45, 60].map(m => [cur.x + t.u * m, cur.y + t.v * m] as [number, number]).filter(q => inBox(...q));
        for (const q of fc) { const s = G(...q); if (s) x.lineTo(...s); } x.stroke(); x.setLineDash([]); x.fillStyle = '#ffd24a';
        for (const q of fc) { const s = G(...q); if (s) { x.beginPath(); x.arc(s[0], s[1], 2.5, 0, 7); x.fill(); } }
      }
      const g = G(cur.x, cur.y), topZ = Number.isFinite(cur.cell.top) ? cur.cell.top : 3000, st = S([cur.x, cur.y, topZ / 1000 * c.exag]);
      if (g) { x.strokeStyle = '#fff'; x.beginPath(); x.arc(g[0], g[1], 4, 0, 7); x.stroke(); }
      if (st && g) { x.strokeStyle = 'rgba(255,255,255,.35)'; x.beginPath(); x.moveTo(...g); x.lineTo(...st); x.stroke(); x.fillStyle = '#fff'; x.textAlign = 'left'; x.fillText(`${t.id} ${cur.cell.maxZ.toFixed(0)}`, st[0] + 4, st[1] - 6); }
    }
    x.lineWidth = 1;
  }
  private groundBar(x: CanvasRenderingContext2D, ht: number) {
    const k = this.cfg.ground as Exclude<GroundKind, 'none'>, g = GROUND[k]; if (k === 'comp' || k === 'base') return;
    if (isPtype(k)) {
      const pt = this.pt, y0 = ht - 60 - PTYPES.slice(0, 6).length * 16; x.textAlign = 'left'; x.fillStyle = pt.err ? '#ffb066' : '#ddd'; x.fillText(pt.err ? `${g.name}: ${pt.err}` : pt.q ? `${g.name}: ${pt.label}` : `${g.name}: loading…`, 10, y0 - 12);
      PTYPES.slice(0, 6).forEach(([name, cc], i) => { const y = y0 + i * 16; x.fillStyle = `rgb(${cc[1].join(',')})`; x.fillRect(10, y, 16, 14); x.fillStyle = '#ddd'; x.fillText(name, 32, y + 7); });
      return;
    }
    const stops = g.stops, bw = 16, y0 = ht - 60 - stops.length * 16;
    x.textAlign = 'left'; x.fillStyle = '#ddd'; x.fillText(`${g.name} (${g.unit === 'kft' && this.hunit === 'km' ? 'kft' : g.unit})`, 10, y0 - 12);
    stops.forEach(([v, col], i) => { const y = y0 + (stops.length - 1 - i) * 16; x.fillStyle = col; x.fillRect(10, y, bw, 14); x.fillStyle = '#ddd'; x.fillText(`${v}+`, 10 + bw + 6, y + 7); });
  }
  /** Screen positions of the section line's handles: the two ends and the middle, on the ground. */
  private xsHandles(): { kind: 'a' | 'b' | 'move'; s: [number, number] }[] {
    const l = this.xsLine, vp = this.vp; if (!l || !vp) return []; const w = this.view.clientWidth, ht = this.view.clientHeight, ex = this.cfg.exag;
    const at = (p: [number, number]) => toScreen(vp, [p[0], p[1], this.ground(p[0], p[1]) / 1000 * ex + .05], w, ht);
    const m: [number, number] = [(l[0][0] + l[1][0]) / 2, (l[0][1] + l[1][1]) / 2];
    return ([['a', l[0]], ['b', l[1]], ['move', m]] as const).map(([kind, p]) => ({ kind, s: at(p) })).filter((q): q is { kind: 'a' | 'b' | 'move'; s: [number, number] } => !!q.s);
  }
  /** Shift, slide or turn the section line by the step (or degrees). */
  private nudgeXs(op: { side?: number; along?: number; turn?: number }) {
    if (!this.xsLine) return; const k = this.cfg.xsStep * M_PER[this.dunit] / 1000;
    const n = moveLine(this.xsLine, { side: (op.side ?? 0) * k, along: (op.along ?? 0) * k, turn: op.turn }, this.cfg.km / 2);
    if (n === this.xsLine) { this.deps.toast('That would take the line outside the box'); return; } this.xsLine = n; this.drawXs(); this.redraw();
  }
  /** The frame on screen's time. */
  private frameTime() { return this.frames[this.idx]?.t ?? null; }
  /** Model profile near a point at a time: undefined while it loads (a redraw follows), null when there is none. */
  private windProfile(lat: number, lon: number, t: number): WindProf | null | undefined {
    // A quarter-degree grid of profiles (about 25 km), at most four requests at a time.
    const m = this.cfg.wind.model, la = (Math.round(lat * 4) / 4).toFixed(2), lo = (Math.round(lon * 4) / 4).toFixed(2), k = `${m},${la},${lo},${Math.round(t / 1800e3)}`, hit = this.winds.get(k);
    if (hit === 'wait') return undefined; if (hit !== undefined) return hit;
    if (Date.now() - t > MODEL_DAYS * 864e5) { this.winds.set(k, null); this.windErr.set(m, 'no model data this old'); return null; }
    if ([...this.winds.values()].filter(v => v === 'wait').length >= 4) return undefined;
    this.winds.set(k, 'wait');
    json<{ ref: number; fcst: number; levels: Lev[] }>('modelsounding' + q({ model: m, lat: la, lon: lo, valid: Math.round(t) }))
      .then(d => { this.winds.set(k, { levels: d.levels, valid: d.ref + d.fcst * 1000 }); this.windErr.delete(m); }, e => { this.winds.set(k, null); this.windErr.set(m, (e as Error).message.slice(0, 60)); })
      .then(() => { if (this.winds.size > 400) this.winds.delete(this.winds.keys().next().value!); this.redraw(); if (this.xsLine) this.drawXs(); });
    return undefined;
  }
  /** The main radar's VAD profile nearest a time (within 15 minutes); undefined while loading. */
  private vwpNear(t: number): VwpTime | null | undefined {
    const site = this.cfg.site, k = `${site},${Math.floor(t / 300e3)}`, hit = this.vwps.get(k);
    if (hit === 'wait') return undefined;
    if (hit === undefined) {
      this.vwps.set(k, 'wait');
      json<{ times: VwpTime[] }>('radar/vwp' + q({ icao: site, t: Math.round(t) })).then(d => { this.vwps.set(k, d.times); }, () => { this.vwps.set(k, null); })
        .then(() => { if (this.vwps.size > 60) this.vwps.delete(this.vwps.keys().next().value!); this.redraw(); if (this.xsLine) this.drawXs(); });
      return undefined;
    }
    const best = hit?.reduce<VwpTime | null>((b, x) => !b || Math.abs(x.t - t) < Math.abs(b.t - t) ? x : b, null);
    return best && Math.abs(best.t - t) <= 900e3 ? best : null;
  }
  /** Readout lines for the winds at a point: [text, from deg, kt] (no barb when the wind is unknown). */
  private windRows(lat: number, lon: number, zm: number): [string, number | null, number][] {
    const t = this.frameTime(), w = this.cfg.wind, out: [string, number | null, number][] = []; if (t === null) return out;
    if (w.sample) {
      const pr = this.windProfile(lat, lon, t), name = WIND_MODELS.find(m => m[0] === w.model)?.[0] ?? w.model, uv = pr ? windAt(pr.levels, zm, 500) : null;
      if (pr === undefined) out.push([`${name} wind: loading…`, null, 0]);
      else if (!pr) out.push([`${name} wind: ${this.windErr.get(w.model) ?? 'not available'}`, null, 0]);
      else if (!uv) out.push([`${name} ${hhmm(pr.valid)} wind: none at this height`, null, 0]);
      else { const [d, sp] = windDirSpd(...uv); out.push([`${name} ${hhmm(pr.valid)} wind: ${String(Math.round(d)).padStart(3, '0')}° ${Math.round(sp)} kt`, d, sp]); }
    }
    if (w.vwp) {
      const vw = this.vwpNear(t), id = this.cfg.site.toUpperCase(), at = vw ? vwpAt(vw.levels, zm) : null;
      if (vw === undefined) out.push([`${id} VWP: loading…`, null, 0]);
      else if (!vw) out.push([`${id} VWP: none within 15 min`, null, 0]);
      else if (!at) out.push([`${id} VWP ${hhmm(vw.t)}: none at this height`, null, 0]);
      else out.push([`${id} VWP ${hhmm(vw.t)}: ${String(Math.round(at[0])).padStart(3, '0')}° ${Math.round(at[1])} kt`, at[0], at[1]]);
    }
    return out;
  }
  /** Screen bearing of grid north at a grid point (radians clockwise from up). */
  private northOnScreen(gx: number, gy: number, gz: number) {
    const w = this.view.clientWidth, ht = this.view.clientHeight, a = toScreen(this.vp!, [gx, gy, gz], w, ht), b = toScreen(this.vp!, [gx, gy + 2, gz], w, ht);
    return a && b ? Math.atan2(b[0] - a[0], -(b[1] - a[1])) : 0;
  }
  /** VWP barbs up a column above the main radar. */
  private vwpColumn(x: CanvasRenderingContext2D, v: Vol, S: (q: [number, number, number]) => [number, number] | null) {
    const t = this.frameTime(), r = v.h.radars.find(q => q.id === this.cfg.site) ?? v.h.radars[0]; if (t === null || !r) return; const vw = this.vwpNear(t); if (!vw) return;
    const [rx, ry] = gridProj(v.h).fwd(r.lon, r.lat).map(m => m / 1000), ex = this.cfg.exag, b0 = S([rx, ry, r.h / 1000 * ex]); if (!b0) return;
    let last = 1e9, topS: [number, number] | null = null; x.lineWidth = 1.3;
    for (const l of [...vw.levels].sort((a, b) => a.h - b.h)) {
      const zm = l.h * .3048; if (zm > v.h.ztop) break; const s = S([rx, ry, zm / 1000 * ex]); if (!s || Math.abs(last - s[1]) < 14) continue; last = s[1]; topS = s;
      x.strokeStyle = '#7fe3ff'; barb(x, s[0], s[1], l.dir * D2R + this.northOnScreen(rx, ry, zm / 1000 * ex), l.spd, 20);
    }
    if (topS) { x.strokeStyle = 'rgba(127,227,255,.5)'; x.beginPath(); x.moveTo(...b0); x.lineTo(...topS); x.stroke(); x.fillStyle = '#7fe3ff'; x.textAlign = 'center'; x.fillText(`VWP ${hhmm(vw.t)}`, topS[0], topS[1] - 14); }
    x.lineWidth = 1;
  }
  private readout(x: CanvasRenderingContext2D, v: Vol, w: number, ht: number, p: ReturnType<typeof gridProj>) {
    const hit = this.pickAt(this.hover![0], this.hover![1]); if (!hit) return;
    const fi = FIELD_INFO[v.h.field], [lon, lat] = p.inv(hit.x * 1000, hit.y * 1000), g = this.ground(hit.x, hit.y), b = beamInfo(v.h, lon, lat, hit.zm);
    const val = hit.code >= 2 ? `${codeValue(v.h, hit.code).toFixed(fi.dec)} ${v.h.unit}` : hit.code === 1 ? 'No echo' : 'Not sampled';
    const rows = [`${val}${hit.what === 'ground' ? '  (at the ground)' : hit.what === 'slice' ? '  (slice)' : ''}`, `${fmtHt(hit.zm, this.hunit, true)} MSL, ${fmtHt(Math.max(0, hit.zm - g), this.hunit, true)} above ground`,
      `${Math.abs(lat).toFixed(3)}${lat < 0 ? 'S' : 'N'} ${Math.abs(lon).toFixed(3)}${lon < 0 ? 'W' : 'E'}`];
    const fr = this.frames[this.idx], cols = fr?.vol === v ? fr.cols : undefined;
    if (cols) {
      const i = Math.floor((hit.x / v.h.km + .5) * cols.n), j = Math.floor((hit.y / v.h.km + .5) * cols.n), o = j * cols.n + i, env = this.env();
      if (i >= 0 && j >= 0 && i < cols.n && j < cols.n && Number.isFinite(cols.comp[o])) {
        const ht = (m: number) => Number.isFinite(m) ? fmtHt(m, this.hunit) : '–', t50 = cols.top50[o];
        rows.push(`Column: max ${cols.comp[o].toFixed(0)} dBZ, tops ${ht(cols.top18[o])} (18 dBZ), ${ht(t50)} (50 dBZ)${env && Number.isFinite(t50) ? `, ${t50 > env.z20 ? `${fmtHt(t50 - env.z20, this.hunit)} above` : 'below'} −20 °C` : ''}`);
        rows.push(`VIL ${cols.vil[o].toFixed(0)} kg/m²${Number.isFinite(cols.mesh[o]) ? `, MESH ${(cols.mesh[o] / 25.4).toFixed(2)} in` : ''}`);
      }
      if (i >= 0 && j >= 0 && i < cols.n && j < cols.n && Number.isFinite(cols.baseZ[o])) rows.push(`Base ${Number.isFinite(cols.base[o]) ? `${cols.base[o].toFixed(0)} dBZ` : 'no echo'} (lowest sample, ${fmtHt(cols.baseZ[o], this.hunit, true)} MSL)`);
    }
    if (isPtype(this.cfg.ground) && this.pt.q) { const n = this.pt.n, i = Math.floor((hit.x / v.h.km + .5) * n), j = Math.floor((hit.y / v.h.km + .5) * n), pv = i >= 0 && j >= 0 && i < n && j < n ? this.pt.q[j * n + i] : 0; rows.push(`${GROUND[this.cfg.ground].name}: ${pv ? PTYPES[(pv >> 5) - 1]?.[0] ?? '?' : 'none'}`); }
    const fm = this.fromMe(lon, lat); if (fm) rows.push(fm[0].toUpperCase() + fm.slice(1));
    const wr = this.windRows(lat, lon, hit.zm), first = rows.length + (b ? 1 : 0);
    if (b) rows.push(`${b.id.toUpperCase()} ${fmtDist(b.km * 1000, this.dunit)}, beam ${b.elev.toFixed(1)}°: ${b.below === null ? `below the lowest tilt (${b.above?.toFixed(1)}°)` : b.above === null ? `above the top tilt (${b.below.toFixed(1)}°)` : `between ${b.below.toFixed(1)}° and ${b.above.toFixed(1)}° tilts`}`);
    rows.push(...wr.map(r => r[0]));
    const [px, py] = this.hover!, lw = Math.max(...rows.map(r => x.measureText(r).width)) + 12, bx = Math.min(px + 16, w - lw - 4), by = Math.min(py + 16, ht - rows.length * 16 - 10);
    x.shadowBlur = 0; x.fillStyle = 'rgba(0,0,0,.8)'; x.fillRect(bx, by, lw, rows.length * 16 + 6); x.textAlign = 'left'; rows.forEach((r, i) => { x.fillStyle = i >= first ? (wr[i - first][0].includes('VWP') ? '#7fe3ff' : '#ffe08a') : '#fff'; x.fillText(r, bx + 6, by + 11 + i * 16); });
    const gz = hit.zm / 1000 * this.cfg.exag, s = toScreen(this.vp!, [hit.x, hit.y, gz], w, ht);
    if (s) {
      x.strokeStyle = '#fff'; x.beginPath(); x.arc(s[0], s[1], 4, 0, 7); x.stroke();
      // The winds at the point, as barbs turned to the view: model in yellow, VWP in cyan.
      const nr = this.northOnScreen(hit.x, hit.y, gz); x.lineWidth = 1.6;
      for (const [txt, d, sp] of wr) if (d !== null) { x.strokeStyle = txt.includes('VWP') ? '#7fe3ff' : '#ffe08a'; barb(x, s[0], s[1], d * D2R + nr, sp, 30); }
      x.lineWidth = 1;
    }
    this.deps.onHover?.([lon, lat]);
  }
  private pickAt(px: number, py: number) {
    const v = this.shown, vp = this.vp; if (!v || !vp) return null; const w = this.view.clientWidth, ht = this.view.clientHeight;
    const { o, d } = rayAt(this.invVp(), px / w * 2 - 1, 1 - py / ht * 2);
    return pick(v, this.cfg.render === 'iso' ? { ...this.tf, lo: Math.min(...this.isoLevels, this.tf.hi) } : this.tf, this.cfg.exag, o, d, { cappiKm: this.cfg.cappi.on ? this.cfg.cappi.km : null, ground: this.ground });
  }
  private invVp() { return invertCached(this.vp!); }
  /** Ground point (grid km) under a screen point. */
  private groundAt(px: number, py: number): [number, number] | null {
    if (!this.vp) return null; const w = this.view.clientWidth, ht = this.view.clientHeight, { o, d } = rayAt(this.invVp(), px / w * 2 - 1, 1 - py / ht * 2), H = this.cfg.km / 2;
    let p = rayZ(o, d, 0); for (let i = 0; i < 3 && p; i++) p = rayZ(o, d, this.ground(p[0], p[1]) / 1000 * this.cfg.exag); // settle on the terrain
    return p && Math.abs(p[0]) <= H && Math.abs(p[1]) <= H ? [p[0], p[1]] : null;
  }

  // ------------------------------------------------------------ cross section panel
  /** The volume the section plots: the 3D view's, or the chosen product for the same frame (null while it loads). */
  private xsVol(): Vol | null | { err: string } {
    const base = this.shown, want = this.xsField; if (!base || !want || want === base.h.field) return base;
    const fr = this.frames.find(f => f.vol === base); if (!fr) return base;
    let per = this.xsVols.get(base); if (!per) { per = new Map(); this.xsVols.set(base, per); }
    const hit = per.get(want); if (hit === 'wait') return null; if (hit) return hit;
    per.set(want, 'wait'); const g = this.gen, c = this.centre(), [n, nz] = QUAL[this.cfg.quality], m = per;
    void (async () => {
      try {
        let v: Vol;
        // Velocity and storm-relative velocity share the plain velocity codes, which the frame may already hold.
        const plain = want === 'VEL' && base.h.field === 'SRV' && fr.raw ? fr.raw : want === 'SRV' && base.h.field === 'VEL' ? base.q : null;
        if (plain) v = { h: { ...base.h, field: 'VEL', name: FIELD_INFO.VEL.name }, q: plain };
        else {
          const { h: hd, buf, off } = await bin('r3d/volume' + q({ sites: this.ids().join(','), t: fr.t, field: apiField(want), lat: c.lat.toFixed(3), lon: c.lon.toFixed(3), km: this.cfg.km, n, nz, ztop: this.cfg.ztop }));
          const vh = hd as VolHeader; v = { h: vh, q: new Uint8Array(buf, off, vh.n * vh.n * vh.nz) };
        }
        if (want === 'SRV') { const r = await offload<{ q: Uint8Array }>({ op: 'srv', h: v.h, q: v.q.slice(), mo: this.motion().uv }); v = { h: { ...v.h, field: 'SRV', name: FIELD_INFO.SRV.name }, q: r.q }; }
        m.set(want, v);
      } catch (e) { m.set(want, { err: (e as Error).message.slice(0, 80) }); }
      if (g === this.gen && this.xsLine) this.drawXs();
    })();
    return null;
  }
  private drawXs() {
    const l = this.xsLine, base = this.shown; if (!l || !base) return; this.xsEl.hidden = false;
    if (!this.xsEl.firstChild) {
      const b = (t: string, title: string, f: () => void) => h('button', { title, 'aria-label': title, onclick: f }, t);
      const steps = select(['0.5', '1', '2', '5', '10'].map(v => [v, v] as [string, string]), String(this.cfg.xsStep), v => { this.cfg.xsStep = +v; this.save(); }); steps.title = 'Step for moving the line';
      this.xsFieldSel = select([], '', v => { this.xsField = v ? v as Field : null; this.drawXs(); }); this.xsFieldSel.title = 'Product for the cross section'; this.xsFieldSel.setAttribute('aria-label', 'Cross-section product');
      const ctl = h('div', { class: 'sndctl' }, h('b', {}, '3D cross section'), this.xsFieldSel, h('span', { class: 'hint xsinfo' }),
        h('span', { class: 'xsmove' }, b('◀', 'Shift the line left of A→B (Shift+Left)', () => this.nudgeXs({ side: -1 })), b('▶', 'Shift the line right of A→B (Shift+Right)', () => this.nudgeXs({ side: 1 })),
          b('▲', 'Slide toward B (Shift+Up)', () => this.nudgeXs({ along: 1 })), b('▼', 'Slide toward A (Shift+Down)', () => this.nudgeXs({ along: -1 })),
          b('⟲', 'Turn 5° anticlockwise ([)', () => this.nudgeXs({ turn: -5 })), b('⟳', 'Turn 5° clockwise (])', () => this.nudgeXs({ turn: 5 })), steps, h('span', { class: 'hint xsunit' })),
        h('button', { onclick: () => this.startXs() }, 'Close'));
      const plot = h('div', { class: 'sndplot' }, this.xsCv); this.xsEl.append(ctl, plot);
      this.xsCv.onpointermove = e => { const b = this.xsCv.getBoundingClientRect(); this.xsHover(e.clientX - b.left, e.clientY - b.top); }; this.xsCv.onpointerleave = () => { this.xsMark = null; this.drawXs(); this.redraw(); };
    }
    const sel = this.xsFieldSel!, same = `Same as 3D (${FIELD_INFO[this.cfg.field].name})`;
    if (sel.options[0]?.textContent !== same) sel.replaceChildren(h('option', { value: '' }, same), ...(Object.keys(FIELD_INFO) as Field[]).map(f => h('option', { value: f }, FIELD_INFO[f].name)));
    sel.value = this.xsField ?? '';
    const got = this.xsVol(), v = got && 'q' in got ? got : base, note = got === null ? `Loading ${FIELD_INFO[this.xsField!].name}…` : got && 'err' in got ? `${FIELD_INFO[this.xsField!].name}: ${got.err}` : '';
    const p = gridProj(v.h), [a, b] = l, len = Math.hypot(b[0] - a[0], b[1] - a[1]) * 1000;
    const [lo1, la1] = p.inv(a[0] * 1000, a[1] * 1000), [lo2, la2] = p.inv(b[0] * 1000, b[1] * 1000), az = distAz(lo1, la1, lo2, la2)[1];
    (this.xsEl.querySelector('.xsunit') as HTMLElement).textContent = this.dunit;
    (this.xsEl.querySelector('.xsinfo') as HTMLElement).textContent = `A ${la1.toFixed(2)}, ${lo1.toFixed(2)} → B ${la2.toFixed(2)}, ${lo2.toFixed(2)}: ${fmtDist(len, this.dunit, true)} toward ${Math.round((az + 360) % 360)}°`;
    const cv = this.xsCv, par = cv.parentElement!, w = par.clientWidth, ht = par.clientHeight, k = devicePixelRatio || 1; if (!w || !ht) return;
    cv.width = Math.round(w * k); cv.height = Math.round(ht * k); cv.style.width = w + 'px'; cv.style.height = ht + 'px';
    const x = cv.getContext('2d')!; x.setTransform(k, 0, 0, k, 0, 0); x.fillStyle = '#000'; x.fillRect(0, 0, w, ht);
    const g = { x0: 56, x1: w - 12, y0: 8, y1: ht - 26 }, cols = Math.max(2, Math.round((g.x1 - g.x0) / 2)), data = section(v, a, b, cols), fi = FIELD_INFO[v.h.field], m = cmapRGBA(cm(fi.cmap)), nz = v.h.nz;
    const cw = (g.x1 - g.x0) / cols, rh = (g.y1 - g.y0) / nz;
    if (!note) for (let kk = 0; kk < nz; kk++) for (let i = 0; i < cols; i++) {
      const c = data[kk * cols + i]; if (c < 2) continue; const val = codeValue(v.h, c), t = (val - fi.min) / (fi.max - fi.min); if (v.h.field === 'REF' && val < 5) continue;
      const cc = m[Math.max(0, Math.min(m.length - 1, Math.floor(t * m.length)))]; x.fillStyle = `rgb(${cc[0]},${cc[1]},${cc[2]})`; x.fillRect(g.x0 + i * cw, g.y1 - (kk + 1) * rh, cw + .6, rh + .6);
    }
    // Ground profile
    x.fillStyle = '#3a3226'; x.beginPath(); x.moveTo(g.x0, g.y1);
    for (let i = 0; i <= 100; i++) { const f = i / 100, gz = this.ground(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f); x.lineTo(g.x0 + (g.x1 - g.x0) * f, g.y1 - gz / v.h.ztop * (g.y1 - g.y0)); }
    x.lineTo(g.x1, g.y1); x.fill();
    x.strokeStyle = '#666'; x.strokeRect(g.x0, g.y0, g.x1 - g.x0, g.y1 - g.y0); x.fillStyle = '#bbb'; x.font = '11px ' + getComputedStyle(document.body).getPropertyValue('--mono'); x.textBaseline = 'middle';
    x.textAlign = 'right'; const stepM = this.hunit === 'kft' ? 10 * 304.8 : 2000; for (let z = stepM; z < v.h.ztop; z += stepM) { const y = g.y1 - z / v.h.ztop * (g.y1 - g.y0); x.fillText(fmtHt(z, this.hunit), g.x0 - 4, y); x.fillStyle = '#333'; x.fillRect(g.x0, y, g.x1 - g.x0, 1); x.fillStyle = '#bbb'; }
    x.textAlign = 'center'; for (let i = 0; i <= 5; i++) x.fillText(fmtDist(len * i / 5, this.dunit, true), g.x0 + (g.x1 - g.x0) * i / 5, g.y1 + 12);
    const env = this.cfg.levels ? this.env() : null;
    if (env) [env.z0, env.z20].forEach((z, i) => { if (z >= v.h.ztop) return; const y = g.y1 - z / v.h.ztop * (g.y1 - g.y0); x.strokeStyle = LEVEL_CSS[i]; x.setLineDash([6, 4]); x.beginPath(); x.moveTo(g.x0, y); x.lineTo(g.x1, y); x.stroke(); x.setLineDash([]); x.fillStyle = LEVEL_CSS[i]; x.textAlign = 'right'; x.fillText(i ? '−20 °C' : '0 °C', g.x1 - 4, y - 7); });
    this.xsWinds(x, v, g, a, b, len);
    x.textAlign = 'right'; x.fillStyle = note ? '#ffd24a' : '#ddd'; x.fillText(note || `${v.h.name}${v.h.unit ? ` (${v.h.unit})` : ''}`, g.x1 - 16, g.y0 + 8);
    x.fillStyle = '#ffd24a'; x.textAlign = 'left'; x.fillText('A', g.x0 + 3, g.y0 + 8); x.textAlign = 'right'; x.fillText('B', g.x1 - 3, g.y0 + 8);
    (this.xsCv as any)._g = { g, len, a, b, v: note ? null : v };
  }
  /** Model wind barbs at a few columns along the section, and the radar's VWP where the line passes nearest it. North is up. */
  private xsWinds(x: CanvasRenderingContext2D, v: Vol, g: { x0: number; x1: number; y0: number; y1: number }, a: [number, number], b: [number, number], len: number) {
    const t = this.frameTime(), w = this.cfg.wind; if (t === null || (!w.xs && !w.vwp)) return;
    const p = gridProj(v.h), Y = (zm: number) => g.y1 - zm / v.h.ztop * (g.y1 - g.y0), base = this.hunit === 'kft' ? 3 * 304.8 : 1000, step = base * Math.max(1, Math.ceil(22 / (base / v.h.ztop * (g.y1 - g.y0)))), notes: string[] = [];
    const column = (X: number, at: (zm: number) => [number, number] | null, col: string) => {
      x.strokeStyle = col; x.lineWidth = 1.2;
      for (let zm = step; zm < v.h.ztop - step / 2; zm += step) { const fx = (X - g.x0) / (g.x1 - g.x0), gz = this.ground(a[0] + (b[0] - a[0]) * fx, a[1] + (b[1] - a[1]) * fx); if (zm < gz + 150) continue; const wd = at(zm); if (wd) barb(x, X, Y(zm), wd[0] * D2R, wd[1], 20); }
      x.lineWidth = 1;
    };
    if (w.xs) {
      const n = Math.max(2, Math.min(7, Math.round((g.x1 - g.x0) / 110))); let waiting = false, valid = 0;
      for (let i = 0; i < n; i++) {
        const f = (i + .5) / n, [lo, la] = p.inv((a[0] + (b[0] - a[0]) * f) * 1000, (a[1] + (b[1] - a[1]) * f) * 1000), pr = this.windProfile(la, lo, t);
        if (pr === undefined) { waiting = true; continue; } if (!pr) continue; valid = pr.valid;
        column(g.x0 + (g.x1 - g.x0) * f, zm => { const uv = windAt(pr.levels, zm, 500); return uv && windDirSpd(...uv); }, '#ffe08a');
      }
      notes.push(waiting ? `${w.model} winds loading…` : valid ? `${w.model} ${hhmm(valid)} winds` : `${w.model}: ${this.windErr.get(w.model) ?? 'no winds'}`);
    }
    if (w.vwp) {
      const vw = this.vwpNear(t), r = v.h.radars.find(q => q.id === this.cfg.site) ?? v.h.radars[0];
      if (vw && r) {
        // Where the line passes nearest the radar.
        const [rx, ry] = p.fwd(r.lon, r.lat).map(m => m / 1000), dx = b[0] - a[0], dy = b[1] - a[1], f = Math.max(0, Math.min(1, ((rx - a[0]) * dx + (ry - a[1]) * dy) / Math.max(1e-6, dx * dx + dy * dy)));
        const off = Math.hypot(a[0] + dx * f - rx, a[1] + dy * f - ry) * 1000, X = g.x0 + (g.x1 - g.x0) * f;
        x.strokeStyle = 'rgba(127,227,255,.35)'; x.setLineDash([2, 3]); x.beginPath(); x.moveTo(X, g.y0); x.lineTo(X, g.y1); x.stroke(); x.setLineDash([]);
        // At the VWP's own heights, at least 16 px apart.
        x.strokeStyle = '#7fe3ff'; x.lineWidth = 1.2; let last = 1e9;
        for (const l of [...vw.levels].sort((p, q) => p.h - q.h)) { const y = Y(l.h * .3048); if (l.h * .3048 > v.h.ztop || last - y < 16) continue; last = y; barb(x, X, y, l.dir * D2R, l.spd, 20); }
        x.lineWidth = 1;
        notes.push(`${r.id.toUpperCase()} VWP ${hhmm(vw.t)}${off > 2000 ? ` (radar ${fmtDist(off, this.dunit)} off the line)` : ''}`);
      } else notes.push(vw === undefined ? 'VWP loading…' : 'no VWP within 15 min');
    }
    x.textAlign = 'left'; x.font = '11px ' + getComputedStyle(document.body).getPropertyValue('--mono');
    notes.forEach((n, i) => { x.fillStyle = n.includes('VWP') ? '#7fe3ff' : '#ffe08a'; x.fillText(n, g.x0 + 18, g.y0 + 22 + i * 14); });
  }
  private xsHover(mx: number, my: number) {
    this.drawXs(); const st = (this.xsCv as any)._g; if (!st || !st.v) return; const { g, len, a, b } = st, v: Vol = st.v;
    if (mx < g.x0 || mx > g.x1 || my < g.y0 || my > g.y1) { if (this.xsMark) { this.xsMark = null; this.redraw(); } return; } const f = (mx - g.x0) / (g.x1 - g.x0), zm = (g.y1 - my) / (g.y1 - g.y0) * v.h.ztop;
    const px = a[0] + (b[0] - a[0]) * f, py = a[1] + (b[1] - a[1]) * f; this.xsMark = [px, py, zm]; this.redraw(); const c = section(v, [px, py], [px, py], 1)[Math.min(v.h.nz - 1, Math.floor(zm / v.h.ztop * v.h.nz))], fi = FIELD_INFO[v.h.field];
    const [lo, la] = gridProj(v.h).inv(px * 1000, py * 1000), wr = this.cfg.wind.xs || this.cfg.wind.vwp ? this.windRows(la, lo, zm).filter(r => r[1] !== null).map(r => r[0].replace(/ wind:|:/, '')) : [];
    const t = `${c >= 2 ? `${codeValue(v.h, c).toFixed(fi.dec)} ${v.h.unit}` : c === 1 ? 'No echo' : 'Not sampled'}  ${fmtHt(zm, this.hunit, true)} MSL  ${fmtDist(len * f, this.dunit, true)} from A${wr.length ? '  ' + wr.join('  ') : ''}`;
    const x = this.xsCv.getContext('2d')!; x.font = '12px ' + getComputedStyle(document.body).getPropertyValue('--mono'); const tw = x.measureText(t).width + 10;
    x.strokeStyle = '#fff'; x.beginPath(); x.moveTo(mx, g.y0); x.lineTo(mx, g.y1); x.stroke(); x.fillStyle = 'rgba(0,0,0,.85)'; x.fillRect(Math.min(mx + 8, g.x1 - tw), my - 10, tw, 18); x.fillStyle = '#fff'; x.textAlign = 'left'; x.fillText(t, Math.min(mx + 8, g.x1 - tw) + 5, my);
  }

  // ------------------------------------------------------------ input
  private wire() {
    const ov = this.ov, end = () => { this.fast = false; this.redraw(); };
    const at = (e: PointerEvent | MouseEvent): [number, number] => { const b = ov.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
    ov.addEventListener('contextmenu', e => e.preventDefault());
    ov.addEventListener('pointerdown', e => {
      try { ov.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
      this.ptrs.set(e.pointerId, at(e));
      if (this.ptrs.size === 2) { const [p, q2] = [...this.ptrs.values()]; this.drag = { x: 0, y: 0, moved: true, pan: true, pinch: Math.hypot(p[0] - q2[0], p[1] - q2[1]), mid: [(p[0] + q2[0]) / 2, (p[1] + q2[1]) / 2] }; return; }
      const [ex, ey] = at(e);
      // Grab a section handle: an end, or the middle to move the line.
      if (this.xsLine && !this.picking && e.button === 0) { const hd = this.xsHandles().find(q => Math.hypot(q.s[0] - ex, q.s[1] - ey) <= (e.pointerType === 'touch' ? 18 : 10)), gp = hd && this.groundAt(ex, ey); if (hd && gp) { this.xsDrag = { kind: hd.kind, from: gp, line: this.xsLine }; return; } }
      this.drag = { x: ex, y: ey, moved: false, pan: e.button === 2 || e.shiftKey };
    });
    ov.addEventListener('pointermove', e => {
      const d = this.drag, [ex, ey] = at(e); if (this.ptrs.has(e.pointerId)) this.ptrs.set(e.pointerId, [ex, ey]);
      if (this.xsDrag) {
        const gp = this.groundAt(ex, ey), xd = this.xsDrag; if (!gp) return; const H = this.cfg.km / 2;
        if (xd.kind === 'a') this.xsLine = [gp, xd.line[1]]; else if (xd.kind === 'b') this.xsLine = [xd.line[0], gp];
        else {
          // Move the whole line, stopping at the box edge without changing its length or direction.
          const L = xd.line, xs = [L[0][0], L[1][0]], ys = [L[0][1], L[1][1]];
          const dx = Math.max(-H - Math.min(...xs), Math.min(H - Math.max(...xs), gp[0] - xd.from[0])), dy = Math.max(-H - Math.min(...ys), Math.min(H - Math.max(...ys), gp[1] - xd.from[1]));
          this.xsLine = [[L[0][0] + dx, L[0][1] + dy], [L[1][0] + dx, L[1][1] + dy]];
        }
        this.drawXs(); this.redraw(); return;
      }
      if (!d) { if (this.sampling) { this.hover = [ex, ey]; this.redraw(); } return; }
      if (d.pinch && this.ptrs.size === 2) {
        const [p, q2] = [...this.ptrs.values()], dist = Math.hypot(p[0] - q2[0], p[1] - q2[1]), mid: [number, number] = [(p[0] + q2[0]) / 2, (p[1] + q2[1]) / 2];
        this.orbit.dist = Math.max(8, Math.min(4000, this.orbit.dist * d.pinch / Math.max(1, dist))); this.pan(mid[0] - d.mid![0], mid[1] - d.mid![1]); d.pinch = dist; d.mid = mid; this.fast = true; this.redraw(); return;
      }
      const dx = ex - d.x, dy = ey - d.y; if (!d.moved && Math.hypot(dx, dy) < 4) return; d.moved = true; d.x = ex; d.y = ey; this.fast = true;
      if (d.pan) this.pan(dx, dy); else { this.orbit.yaw = (this.orbit.yaw - dx * .35 + 360) % 360; this.orbit.pitch = Math.max(2, Math.min(89, this.orbit.pitch + dy * .3)); }
      this.redraw();
    });
    const up = (e: PointerEvent) => {
      if (this.xsDrag) { this.xsDrag = null; this.ptrs.delete(e.pointerId); return; }
      const d = this.drag; this.ptrs.delete(e.pointerId); if (this.ptrs.size) return; this.drag = null; end();
      if (d && !d.moved) this.click(...at(e));
    };
    ov.addEventListener('pointerup', up); ov.addEventListener('pointercancel', up);
    ov.addEventListener('pointerleave', () => { if (this.sampling) { this.hover = null; this.redraw(); } });
    ov.addEventListener('wheel', e => { e.preventDefault(); this.orbit.dist = Math.max(8, Math.min(4000, this.orbit.dist * Math.exp(e.deltaY * .0012))); this.fast = true; clearTimeout(this.fastT); this.fastT = window.setTimeout(end, 160); this.redraw(); }, { passive: false });
    ov.addEventListener('dblclick', () => this.resetView());
  }
  private pan(dx: number, dy: number) {
    const s = this.orbit.dist / Math.max(200, this.view.clientHeight) * .85, yaw = this.orbit.yaw * Math.PI / 180;
    // Screen right is perpendicular to the view direction; screen up moves away from the camera.
    const rx = -Math.cos(yaw), ry = Math.sin(yaw), fx = -Math.sin(yaw), fy = -Math.cos(yaw), H = this.cfg.km / 2;
    this.orbit.tx = Math.max(-H, Math.min(H, this.orbit.tx - (dx * rx - dy * fx) * s)); this.orbit.ty = Math.max(-H, Math.min(H, this.orbit.ty - (dx * ry - dy * fy) * s));
  }
  private click(px: number, py: number) {
    // Touch has no hover: a tap samples there.
    if (this.sampling && !this.picking) { this.hover = [px, py]; this.redraw(); return; }
    if (this.picking === 'centre') {
      const gp = this.groundAt(px, py); if (!gp) return; const [lon, lat] = gridProj(this.centre()).inv(gp[0] * 1000, gp[1] * 1000);
      this.picking = null; this.cfg.centre = { lon, lat }; this.save(); this.resetView(false); this.reload(); this.panel(); return;
    }
    if (this.picking === 'xs') {
      const gp = this.groundAt(px, py); if (!gp) { this.deps.toast('Click inside the box'); return; }
      if (!this.xsA) { this.xsA = gp; this.redraw(); this.deps.toast('Now click the end point'); return; }
      this.xsLine = [this.xsA, gp]; this.xsA = null; this.picking = null; this.ui(); this.drawXs(); return;
    }
  }
  /** Keyboard while this perspective is showing; true when the key was used. */
  key(e: KeyboardEvent): boolean {
    if (this.xsLine) {
      const mv: Record<string, Parameters<Radar3D['nudgeXs']>[0]> = { ArrowLeft: { side: -1 }, ArrowRight: { side: 1 }, ArrowUp: { along: 1 }, ArrowDown: { along: -1 } };
      if (e.shiftKey && mv[e.key]) { this.nudgeXs(mv[e.key]); return true; }
      if (e.key === '[' || e.key === ']') { this.nudgeXs({ turn: e.key === '[' ? -5 : 5 }); return true; }
    }
    const k = e.key, act: Record<string, () => void> = { ArrowLeft: () => this.go(this.idx - 1), ArrowRight: () => this.go(this.idx + 1), Home: () => this.go(0), End: () => this.go(this.frames.length - 1), ' ': () => this.setLoop(!this.looping), s: () => this.setSampling(!this.sampling), x: () => this.startXs(), r: () => this.resetView(), Escape: () => { if (this.picking) { this.picking = null; this.xsA = null; this.ui(); } } };
    const f = act[k] ?? act[k.toLowerCase()]; if (!f) return false; f(); return true;
  }
  /** Menus for this perspective; cave is the shared CAVE menu. */
  menus(cave: () => Item[]): [string, () => Item[]][] {
    const fieldItems = (): Item[] => (Object.keys(FIELD_INFO) as Field[]).map(f => ({ label: FIELD_INFO[f].name, on: () => this.cfg.field === f, run: () => this.setField(f) }));
    const near = (): Item[] => { const c = this.centre(); return neighbours(this.deps.sites(), c.lon, c.lat, 12, 600).map(s => ({ label: `${s.id.toUpperCase()} ${s.name}`, on: () => this.cfg.site === s.id, run: () => this.setSite(s.id) })); };
    return [['CAVE', cave],
      ['File', () => [{ label: 'Reload Volumes', run: () => this.reload() }, { label: 'Export Image (PNG)', run: () => this.exportPng() }]],
      ['View', () => [{ label: 'Reset View', run: () => this.resetView(), key: 'R' }, { label: 'Look Straight Down', run: () => { this.orbit = { ...this.orbit, pitch: 89, yaw: 180 }; this.redraw(); } }, { label: 'From the South', run: () => { this.orbit = { ...this.orbit, pitch: 12, yaw: 180 }; this.redraw(); } }, { label: 'From the West', run: () => { this.orbit = { ...this.orbit, pitch: 12, yaw: 270 }; this.redraw(); } }, null, { label: 'Settings Panel', on: () => this.cfg.side, run: () => { this.cfg.side = !this.cfg.side; this.save(); this.layout(); } }]],
      ['Radar', () => [{ label: 'Product', sub: fieldItems }, { label: 'Nearby radars', sub: near }, { label: `Home radar (${this.deps.homeRadar().toUpperCase()})`, run: () => this.setSite(this.deps.homeRadar()) }, null, { label: 'Neighbouring radars', sub: [0, 1, 2, 3, 4].map(n => ({ label: n ? `${n} nearest` : 'None', on: () => this.cfg.stitch === n, run: () => { this.cfg.stitch = n; this.save(); this.reload(); this.panel(); } })) }]],
      ['Tools', () => [{ label: 'Sample', on: () => this.sampling, run: () => this.setSampling(!this.sampling), key: 'S' }, { label: 'Cross Section', on: () => !!this.xsLine || this.picking === 'xs', run: () => this.startXs(), key: 'X' }, { label: 'Loop', on: () => this.looping, run: () => this.setLoop(!this.looping), key: 'Space' }]]];
  }
  private exportPng() { this.paint(); const c = document.createElement('canvas'); c.width = this.ov.width; c.height = this.ov.height; const x = c.getContext('2d')!; x.drawImage(this.gl, 0, 0, c.width, c.height); x.drawImage(this.ov, 0, 0); const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = `radar3d-${this.cfg.site}-${hhmm(this.frames[this.idx]?.t ?? Date.now())}.png`; a.click(); }
}
let lastVp: Float32Array | null = null, lastInv: Float32Array | null = null;
function invertCached(vp: Float32Array) { if (vp !== lastVp) { lastVp = vp; lastInv = invert(vp); } return lastInv!; }
