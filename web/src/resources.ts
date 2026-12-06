import { cloudTopText } from './cloudtop.ts';
import { prefs } from './ui.ts';
import { linePattern, vcpLabel, type LineStyle } from './linestyle.ts';
import { bin, cachedJson, json, grid, radar, q, type Geo, type Time, type Grid, type Radar, type Ob, type Warn, type Feature } from './api.ts';
import { GL, type View, type Mesh, type Lines } from './gl.ts';
import * as geom from './geom.ts';
import { traceStreamlines } from './geom.ts';
import { fromCrs, northAngle, type Proj, type XY } from './proj.ts';
import { gridStyle, satStyle, RADAR, HYDRO, PHEN, PTYPES, cmapBytes, cm, type Style } from './style.ts';

export interface Entry { valid: number; ref: number; fcst: number }
export type LoadMode = 'Valid time seq' | 'Latest' | 'Previous run' | 'Analysis loop' | 'Prognosis loop' | 'dProg/dt';
export const LOAD_MODES: LoadMode[] = ['Valid time seq', 'Latest', 'Previous run', 'Analysis loop', 'Prognosis loop', 'dProg/dt'];
/** What a resource needs from whoever is drawing it. */
export interface Scene {
  gl: GL; proj: Proj; view: View; dpr: number; valid: number;
  ctx: CanvasRenderingContext2D; x0: number; y0: number; w: number; h: number;  // overlay panel rect, css px
  toPx(lon: number, lat: number): XY; toLL(x: number, y: number): XY; redraw(): void;
}
export function selectTimes(ts: Time[], mode: LoadMode, n: number, atValid?: number): Entry[] {
  const e = ts.map(([ref, f]) => ({ ref, fcst: f, valid: ref + f * 1000 }));
  if (!e.length) return [];
  const refs = [...new Set(e.map(x => x.ref))].sort((a, b) => a - b), last = refs[refs.length - 1];
  const obsLike = e.every(x => x.fcst === 0), by = (a: Entry, b: Entry) => a.valid - b.valid;
  const run = (r: number) => e.filter(x => x.ref === r).sort(by);
  if (obsLike) return mode === 'Latest' ? e.sort(by).slice(-1) : e.sort(by).slice(-n);
  switch (mode) {
    case 'Latest': return run(last).slice(0, 1);
    case 'Previous run': return run(refs[refs.length - 2] ?? last).slice(0, n);
    case 'Analysis loop': return e.filter(x => x.fcst === 0).sort(by).slice(-n);
    case 'dProg/dt': {
      const lr = run(last); if (!lr.length) return [];
      const target = atValid && e.some(x => x.valid === atValid) ? atValid : lr[Math.min(lr.length - 1, Math.max(0, lr.findIndex(x => x.fcst >= 86400)))].valid;
      return e.filter(x => x.valid === target).sort((a, b) => a.ref - b.ref).slice(-n);
    }
    default: return run(last).slice(0, n);
  }
}
let uid = 0;
export abstract class Resource {
  id = ++uid; color = '#00ff00'; visible = true; alpha = 1; bright = 1; density = 1; mag = 1; width = 1.2; panel = -1; error = '';
  entries: Entry[] = []; mode: LoadMode = 'Valid time seq';
  /** Current-state overlays (hazards, outlooks): always shown, never the time match basis. */
  timeless = false;
  abstract kind: 'image' | 'graphic' | 'map';
  abstract name: string;
  protected data = new Map<string, { v?: any; err?: string }>();
  style?: Required<Style>; userStyle = false;
  /** Line pattern (legend menu > Line Style); 'default' keeps the product's own. */
  lineStyle: LineStyle = 'default';
  /** This resource's dash pattern in device px; fallback is its own pattern for 'default'. */
  dash(dpr: number, fallback: number[] = []) { return linePattern(this.lineStyle, this.width, dpr, fallback); }
  /** Apply the line pattern to a 2D canvas (css px). */
  canvasDash(c: CanvasRenderingContext2D, fallback: number[] = []) { c.setLineDash(this.dash(1, fallback)); }
  /** Show this product's sample readout on hover even when sampling is off. */
  hoverSample = false;
  /** Keep the product's own colour instead of the next free one. */
  ownColor = false;
  /** Categorical colour bar: each entry is a class's first table index and its name. */
  barCats?: [number, string][];
  key(e: Entry) { return `${e.ref}/${e.fcst}`; }
  abstract fetchTimes(): Promise<Time[]>;
  abstract load(e: Entry): Promise<unknown>;
  async refresh(n: number, at?: number) {
    try { this.entries = selectTimes(await this.fetchTimes(), this.mode, n, at); this.error = this.entries.length ? '' : 'No data available'; }
    catch (x) { this.error = (x as Error).message; }
  }
  payload(e: Entry | undefined): any { return e && this.data.get(this.key(e))?.v; }
  errorFor(e: Entry | undefined) { return e ? this.data.get(this.key(e))?.err : undefined; }
  ensure(e: Entry, done: () => void) {
    const k = this.key(e), have = this.data.get(k);
    if (have && !have.err) return;
    if (have?.err) return;
    this.data.set(k, {});
    this.load(e).then(v => this.data.set(k, { v }), x => {
      this.data.set(k, { err: (x as Error).message });
      setTimeout(() => { if (this.data.get(k)?.err) this.data.delete(k); }, 30000); // allow a later retry
    }).finally(done);
  }
  loaded(e: Entry | undefined) { const d = e && this.data.get(this.key(e)); return !!d && (d.v !== undefined || !!d.err); }
  drawGL(_s: Scene, _p: any, _e: Entry) { }
  drawOverlay(_s: Scene, _p: any, _e: Entry) { }
  sample(_p: any, _lon: number, _lat: number): string { return ''; }
  legend(e?: Entry): string { return this.name + (e ? this.timeLabel(e) : ''); }
  timeLabel(e: Entry) {
    const f = e.fcst ? ` ${e.fcst % 3600 ? (e.fcst / 3600).toFixed(2) : e.fcst / 3600}HR` : '';
    return ` ${zlabel(e.ref)}${f}${e.fcst ? ' ' + zlabel(e.valid) : ''}`;
  }
  /** Newest data much older than it should be, e.g. a discontinued model. */
  stale() { const l = this.entries[this.entries.length - 1]; return l ? Date.now() - Math.max(...this.entries.map(x => x.ref)) > 36 * 3600e3 : false; }
  dispose(_gl: GL) { this.data.clear(); }
  /** Projection changed: rebuild geometry but keep the data. */
  reproject(_gl: GL) { }
}
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const p2 = (n: number) => String(n).padStart(2, '0');
export function zlabel(ms: number) { const d = new Date(ms); return `${DAY[d.getUTCDay()]} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}Z ${p2(d.getUTCDate())}-${MON[d.getUTCMonth()]}-${p2(d.getUTCFullYear() % 100)}`; }

/** Shared by everything that draws a colour-mapped texture. */
abstract class ImageResource extends Resource {
  kind = 'image' as const;
  protected tex = new Map<string, WebGLTexture>(); protected mesh = new Map<string, Mesh>(); protected lutTex?: WebGLTexture; protected lutKey = '';
  reproject(gl: GL) { this.mesh.forEach(mesh => gl.free({ mesh })); this.mesh.clear(); }
  dispose(gl: GL) { this.reproject(gl); this.tex.forEach(tex => gl.free({ tex })); this.tex.clear(); if (this.lutTex) gl.free({ tex: this.lutTex }); super.dispose(gl); }
  protected lut(gl: GL, key: string, make: () => Uint8Array) {
    if (key !== this.lutKey) { if (this.lutTex) gl.free({ tex: this.lutTex }); this.lutTex = gl.lut(make()); this.lutKey = key; }
    return this.lutTex!;
  }
  protected trim(gl: GL) { // release textures for frames no longer in the loop
    if (this.tex.size <= this.entries.length + 4) return;
    const keep = new Set(this.entries.map(e => this.key(e)));
    for (const [k, t] of this.tex) if (!keep.has(k)) { gl.free({ tex: t }); this.tex.delete(k); this.data.delete(k); }
  }
  protected drawGrid(s: Scene, g: Grid, e: Entry) {
    const st = this.style!; const gl = s.gl, k = this.key(e), mk = JSON.stringify([g.h.crs, g.h.extent]) + s.proj.key;
    let t = this.tex.get(k); if (!t) { this.trim(gl); this.tex.set(k, t = gl.texture(g.h.nx, g.h.ny, g.q)); }
    let m = this.mesh.get(mk); if (!m) { const x = geom.gridMesh(g.h, s.proj); this.mesh.set(mk, m = gl.mesh(x.v, x.idx)); }
    gl.drawImage(s.view, m, t, this.lut(gl, st.cmap, () => cmapBytes(st.cmap)), {
      mode: 0, scale: g.h.scale * st.a, offset: g.h.offset * st.a + st.b, min: st.min, max: st.max, clipLo: st.clipLo, clipHi: 1e30, alpha: this.alpha, bright: this.bright, smooth: st.smooth,
    });
  }
  protected sampleG(g: Grid, lon: number, lat: number) {
    const v = geom.sampleGrid(g, lon, lat), st = this.style; if (v === null || !st) return '';
    const x = v * st.a + st.b; return x < st.clipLo ? '' : `${x.toFixed(st.dec)} ${st.unit}`;
  }
}
export interface GridSpec { model: string; params: string[]; levels: string[]; label: string }
const barbParam = (p: string) => p === 'Wind';
async function resolve(s: GridSpec): Promise<{ param: string; level: string }> {
  const av = new Set(await cachedJson<string[]>('grid/params' + q({ model: s.model })));
  for (const p of s.params) {
    const probe = barbParam(p) ? 'uW' : p; if (!av.has(probe)) continue;
    const lv = await cachedJson<string[]>('grid/levels' + q({ model: s.model, param: probe }));
    if (!s.levels.length && lv.length) return { param: p, level: lv[0] };
    const l = s.levels.find(x => lv.includes(x)); if (l) return { param: p, level: l };
  }
  throw new Error(`${s.label} is not available for ${s.model}`);
}
export class GridImage extends ImageResource {
  name: string; r?: { param: string; level: string };
  constructor(public spec: GridSpec) { super(); this.name = `${spec.model} ${spec.label} Img`; }
  async fetchTimes() { this.r ??= await resolve(this.spec); return json<Time[]>('grid/times' + q({ model: this.spec.model, ...this.r })); }
  async load(e: Entry) {
    const g = await grid('grid/data' + q({ model: this.spec.model, ...this.r!, ref: e.ref, fcst: e.fcst, maxdim: /^MRMS/.test(this.spec.model) ? 3600 : 2200 }));
    if (!this.userStyle && (!this.style || !g.h.empty)) this.style = gridStyle(this.r!.param, this.r!.level, g.h.unit, g.h.min, g.h.max);
    return g;
  }
  drawGL(s: Scene, g: Grid, e: Entry) { if (!g.h.empty) this.drawGrid(s, g, e); }
  sample(g: Grid, lon: number, lat: number) { return this.sampleG(g, lon, lat); }
  legend(e?: Entry) { return `${this.spec.model} ${this.spec.label}${this.style ? ` (${this.style.unit})` : ''} Img${e ? this.timeLabel(e) : ''}`; }
}
/** Precipitation type: model PTyp (from the categorical rain/snow/sleet/freezing rain flags) or the MRMS
 * surface precip flag, made into classes by the gateway and shaded by composite reflectivity where the model has it. */
export class PrecipType extends GridImage {
  shaded = false;
  constructor(spec: GridSpec) { super(spec); this.name = `${spec.model} ${spec.label}`; }
  /** Model analyses (F00) carry no precipitation flags, so loops start at F01. */
  async fetchTimes() { const t = await super.fetchTimes(); return /^MRMS/.test(this.spec.model) ? t : t.filter(x => x[1] > 0); }
  async load(e: Entry) {
    const mrms = /^MRMS/.test(this.spec.model), g = await grid('grid/ptype' + q({ model: this.spec.model, ref: e.ref, fcst: e.fcst, maxdim: mrms ? 3600 : 2200 }));
    this.shaded = !!(g.h as any).shaded; this.barCats = PTYPES.slice(0, mrms ? 7 : 6).map(([n], i): [number, string] => [(i + 1) * 32, n]).filter(([, n]) => !mrms || ['Rain', 'Snow', 'Hail'].includes(n));
    if (!this.userStyle) this.style = { unit: '', a: 1, b: 0, cmap: 'Modern/Precip Type', min: -.5, max: 255.5, step: 0, clipLo: -1e30, dec: 0, smooth: false };
    return g;
  }
  sample(g: Grid, lon: number, lat: number) {
    const v = geom.sampleGrid(g, lon, lat); if (v === null) return ''; const c = Math.floor((v + .5) / 32), b = Math.round(v) - c * 32, n = PTYPES[c - 1]?.[0]; if (!n) return '';
    return `${n}${this.shaded ? ` (${Math.round(5 + b / 31 * 50)} dBZ composite)` : ''}`;
  }
  legend(e?: Entry) { return `${this.spec.model} ${this.spec.label}${this.shaded ? ' (shaded by reflectivity)' : ''}${e ? this.timeLabel(e) : ''}`; }
}
interface ContourData { g: Grid; f: Float32Array; lines: geom.Contour[]; step: number }
export class GridContour extends Resource {
  kind = 'graphic' as const; name: string; r?: { param: string; level: string }; step = 0;
  private gls = new Map<string, { pos: Lines; neg: Lines; step: number }>();
  constructor(public spec: GridSpec) { super(); this.name = `${spec.model} ${spec.label}`; }
  async fetchTimes() { this.r ??= await resolve(this.spec); return json<Time[]>('grid/times' + q({ model: this.spec.model, ...this.r })); }
  async load(e: Entry): Promise<ContourData> {
    const g = await grid('grid/data' + q({ model: this.spec.model, ...this.r!, ref: e.ref, fcst: e.fcst, maxdim: 400 }));
    const st = this.style ??= gridStyle(this.r!.param, this.r!.level, g.h.unit, g.h.min, g.h.max);
    const f = new Float32Array(g.q.length);
    for (let i = 0; i < f.length; i++) f[i] = g.q[i] === 65535 ? NaN : g.q[i] * g.h.scale * st.a + g.h.offset * st.a + st.b;
    return { g, f, lines: [], step: 0 };
  }
  private build(d: ContourData) {
    const st = this.style!, step = (this.step || st.step || geom.niceInterval(st.a * (d.g.h.max - d.g.h.min))) / (this.density >= 2 ? 2 : this.density <= .5 ? .5 : 1);
    if (d.step === step) return;
    const lo = d.g.h.min * st.a + st.b, hi = d.g.h.max * st.a + st.b, lv: number[] = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi && lv.length < 80; v += step) lv.push(Math.round(v * 1e6) / 1e6);
    d.lines = geom.contours(d.f, d.g.h.nx, d.g.h.ny, lv); d.step = step;
  }
  drawGL(s: Scene, d: ContourData, e: Entry) {
    if (d.g.h.empty) return; this.build(d);
    const k = this.key(e) + s.proj.key; let L = this.gls.get(k);
    if (L && L.step !== d.step) { s.gl.free({ lines: L.pos }); s.gl.free({ lines: L.neg }); L = undefined; }
    if (!L) {
      const f = (i: number, j: number) => { const [lo, la] = geom.gridLL(d.g.h, i, j); return s.proj.fwd(lo, la); };
      const mk = (neg: boolean) => s.gl.lines(geom.segs(d.lines.filter(c => (c.level < 0) === neg).map(c => c.pts), 2, f));
      this.gls.set(k, L = { pos: mk(false), neg: mk(true), step: d.step });
    }
    // Negative values dashed unless a line style is chosen, which then applies to every contour.
    const pos = this.dash(s.dpr), neg = this.lineStyle === 'default' ? [6 * s.dpr, 6 * s.dpr] : pos;
    s.gl.drawLines(s.view, L.pos, this.color, this.width * s.dpr, pos, this.alpha); s.gl.drawLines(s.view, L.neg, this.color, this.width * s.dpr, neg, this.alpha);
  }
  drawOverlay(s: Scene, d: ContourData) {
    const c = s.ctx; c.font = `${11 * this.mag}px "JetBrains Mono", Menlo, monospace`; c.textAlign = 'center'; c.textBaseline = 'middle';
    const taken: XY[] = [];
    for (const l of d.lines) {
      let run = 90; let px = NaN, py = NaN;
      for (let i = 0; i < l.pts.length; i += 2) {
        const ll = geom.gridLL(d.g.h, l.pts[i], l.pts[i + 1]), [x, y] = s.toPx(ll[0], ll[1]);
        const seg = Math.hypot(x - px, y - py); if (seg === seg && seg < 500) run += seg; px = x; py = y;
        if (run < 260 || x < s.x0 + 20 || y < s.y0 + 12 || x > s.x0 + s.w - 20 || y > s.y0 + s.h - 12) continue;
        if (taken.some(t => Math.hypot(t[0] - x, t[1] - y) < 70)) continue;
        taken.push([x, y]); run = 0;
        const t = String(+l.level.toFixed(2)), w = c.measureText(t).width;
        c.fillStyle = 'rgba(0,0,0,.75)'; c.fillRect(x - w / 2 - 1, y - 6, w + 2, 12); c.fillStyle = this.color; c.fillText(t, x, y);
      }
    }
  }
  sample(d: ContourData, lon: number, lat: number) { const v = geom.sampleGrid(d.g, lon, lat), st = this.style; return v === null || !st ? '' : `${(v * st.a + st.b).toFixed(st.dec)} ${st.unit}`; }
  legend(e?: Entry) { return `${this.name}${this.style ? ` (${this.style.unit})` : ''}${e ? this.timeLabel(e) : ''}`; }
  reproject(gl: GL) { this.gls.forEach(l => { gl.free({ lines: l.pos }); gl.free({ lines: l.neg }); }); this.gls.clear(); }
  dispose(gl: GL) { this.reproject(gl); super.dispose(gl); }
}
export function barb(c: CanvasRenderingContext2D, x: number, y: number, fromRad: number, kt: number, L: number, flip = false) {
  // fromRad: screen bearing (clockwise from up) the wind blows from.
  if (kt < 2.5) { c.beginPath(); c.arc(x, y, 3, 0, 7); c.stroke(); return; }
  const dx = Math.sin(fromRad), dy = -Math.cos(fromRad), nx = flip ? dy : -dy, ny = flip ? -dx : dx;
  c.beginPath(); c.moveTo(x, y); c.lineTo(x + dx * L, y + dy * L);
  let n = Math.round(kt / 5) * 5, p = L; const st = L * .15, fl = L * .4;
  while (n >= 50) {
    c.moveTo(x + dx * p, y + dy * p); c.lineTo(x + dx * (p - st * .5) + nx * fl, y + dy * (p - st * .5) + ny * fl); c.lineTo(x + dx * (p - st * 1.2), y + dy * (p - st * 1.2)); n -= 50; p -= st * 1.6;
  }
  while (n >= 10) { c.moveTo(x + dx * p, y + dy * p); c.lineTo(x + dx * (p + st * .5) + nx * fl, y + dy * (p + st * .5) + ny * fl); n -= 10; p -= st; }
  if (n >= 5) { if (p === L) p -= st; c.moveTo(x + dx * p, y + dy * p); c.lineTo(x + dx * (p + st * .25) + nx * fl / 2, y + dy * (p + st * .25) + ny * fl / 2); }
  c.stroke();
}
export type WindStyle = 'barbs' | 'arrows' | 'streamlines';
export const WIND_STYLES: [WindStyle, string][] = [['barbs', 'Wind Barbs'], ['arrows', 'Arrows'], ['streamlines', 'Streamlines']];
export let windDefault: WindStyle = (() => { try { const v = localStorage.getItem('windStyle'); return v === 'arrows' || v === 'streamlines' ? v : 'barbs'; } catch { return 'barbs'; } })();
export function setWindDefault(v: WindStyle) { windDefault = v; try { localStorage.setItem('windStyle', v); } catch { /* private mode */ } }
/** Arrow centred on (x, y) pointing where the wind blows; length grows with speed. */
export function arrow(c: CanvasRenderingContext2D, x: number, y: number, fromRad: number, kt: number, m: number) {
  if (kt < 1) { c.beginPath(); c.arc(x, y, 2 * m, 0, 7); c.stroke(); return; }
  const bx = -Math.sin(fromRad), by = Math.cos(fromRad), L = Math.min(46, 7 + kt * .65) * m, hd = Math.min(7 * m, L * .45), nx = -by, ny = bx;
  const x1 = x + bx * L / 2, y1 = y + by * L / 2;
  c.beginPath(); c.moveTo(x - bx * L / 2, y - by * L / 2); c.lineTo(x1, y1); c.stroke();
  c.beginPath(); c.moveTo(x1, y1); c.lineTo(x1 - bx * hd + nx * hd * .5, y1 - by * hd + ny * hd * .5); c.lineTo(x1 - bx * hd - nx * hd * .5, y1 - by * hd - ny * hd * .5); c.closePath(); c.fill();
}
export class GridBarbs extends Resource {
  kind = 'graphic' as const; name: string; level = ''; wstyle: WindStyle = windDefault;
  private sl?: { key: string; paths: XY[][] };
  constructor(public spec: GridSpec) { super(); this.name = `${spec.model} ${spec.label}`; }
  async fetchTimes() {
    this.level ||= (await resolve({ ...this.spec, params: ['Wind'] })).level;
    return json<Time[]>('grid/times' + q({ model: this.spec.model, param: 'uW', level: this.level }));
  }
  async load(e: Entry) {
    const o = { model: this.spec.model, level: this.level, ref: e.ref, fcst: e.fcst, maxdim: 800 };
    const [u, v] = await Promise.all([grid('grid/data' + q({ ...o, param: 'uW' })), grid('grid/data' + q({ ...o, param: 'vW' }))]);
    return { u, v, src: fromCrs(u.h.crs) };
  }
  /** True wind [from deg, kt]: grid-relative components rotated by grid convergence. */
  private wind(d: { u: Grid; v: Grid; src: Proj }, lon: number, lat: number): XY | null {
    const u = geom.sampleGrid(d.u, lon, lat), v = geom.sampleGrid(d.v, lon, lat); if (u === null || v === null) return null;
    const b = Math.atan2(-u, -v) - northAngle(d.src, lon, lat);
    return [(b * 180 / Math.PI + 720) % 360, Math.hypot(u, v) * 1.94384];
  }
  drawOverlay(s: Scene, d: any, e: Entry) {
    if (this.wstyle === 'streamlines') { this.streamlines(s, d, e); return; }
    const st = (this.wstyle === 'arrows' ? 46 : 56) * Math.sqrt(this.mag) / this.density, c = s.ctx; c.strokeStyle = c.fillStyle = this.color; c.lineWidth = this.width;
    // Anchor to the map so barbs do not swim while panning.
    const a = s.toPx(0, 0), ox = Number.isFinite(a[0]) ? ((a[0] - s.x0) % st + st) % st : 0, oy = Number.isFinite(a[1]) ? ((a[1] - s.y0) % st + st) % st : 0;
    for (let y = s.y0 + oy; y < s.y0 + s.h; y += st) for (let x = s.x0 + ox; x < s.x0 + s.w; x += st) {
      const [lon, lat] = s.toLL(x, y); if (!Number.isFinite(lon)) continue;
      const w = this.wind(d, lon, lat); if (!w) continue;
      const b = w[0] * Math.PI / 180 + northAngle(s.proj, lon, lat);
      if (this.wstyle === 'arrows') arrow(c, x, y, b, w[1], this.mag); else barb(c, x, y, b, w[1], 24 * this.mag, lat < 0);
    }
  }
  /** Evenly spaced streamlines traced in screen space, cached until the view or frame changes. */
  private streamlines(s: Scene, d: any, e: Entry) {
    const k = [this.key(e), s.x0, s.y0, s.w, s.h, ...s.toLL(s.x0 + s.w / 2, s.y0 + s.h / 2), ...s.toLL(s.x0, s.y0), this.density, this.mag].join();
    if (this.sl?.key !== k) this.sl = { key: k, paths: traceStreamlines(s.w, s.h, 34 * this.mag / this.density, (x, y) => {
      const [lon, lat] = s.toLL(s.x0 + x, s.y0 + y); if (!Number.isFinite(lon)) return null;
      const w = this.wind(d, lon, lat); if (!w || w[1] < .5) return null; const b = w[0] * Math.PI / 180 + northAngle(s.proj, lon, lat); return [-Math.sin(b), Math.cos(b)];
    }) };
    const c = s.ctx, m = this.mag; c.strokeStyle = c.fillStyle = this.color; c.lineWidth = this.width; c.lineJoin = 'round';
    for (const p of this.sl.paths) {
      this.canvasDash(c); c.beginPath(); p.forEach(([x, y], i) => i ? c.lineTo(s.x0 + x, s.y0 + y) : c.moveTo(s.x0 + x, s.y0 + y)); c.stroke(); c.setLineDash([]);
      const i = Math.floor(p.length / 2), [ax, ay] = p[i - 1], [bx, by] = p[i + 1] ?? p[i], L = Math.hypot(bx - ax, by - ay); if (!L) continue;
      const ux = (bx - ax) / L, uy = (by - ay) / L, hx = s.x0 + p[i][0], hy = s.y0 + p[i][1], hd = 6 * m;
      c.beginPath(); c.moveTo(hx + ux * hd * .6, hy + uy * hd * .6); c.lineTo(hx - ux * hd - uy * hd * .55, hy - uy * hd + ux * hd * .55); c.lineTo(hx - ux * hd + uy * hd * .55, hy - uy * hd - ux * hd * .55); c.closePath(); c.fill();
    }
  }
  sample(d: any, lon: number, lat: number) { const w = this.wind(d, lon, lat); return w ? `${String(Math.round(w[0] / 5) * 5 || 360).padStart(3, '0')}° ${w[1].toFixed(0)} kt` : ''; }
}
export class Satellite extends ImageResource {
  name: string;
  constructor(public sector: string, public param: string, label?: string) { super(); this.name = label ?? `${sector} ${param}`; }
  fetchTimes() { return json<Time[]>('sat/times' + q({ sector: this.sector, param: this.param })); }
  async load(e: Entry) {
    const g = await grid('sat/data' + q({ sector: this.sector, param: this.param, ref: e.ref }));
    if (!this.userStyle) this.style ??= satStyle(this.param, g.h.unit, g.h.min, g.h.max);
    return g;
  }
  private scene?: Scene; private curE?: Entry;
  /** Clean longwave IR window channels, whose brightness temperature is about the cloud-top temperature. */
  get ir() { return /^CH-1[345]\b/.test(this.param); }
  drawGL(s: Scene, g: Grid, e: Entry) { this.scene = s; this.curE = e; if (!g.h.empty) this.drawGrid(s, g, e); }
  sample(g: Grid, lon: number, lat: number) {
    const base = this.sampleG(g, lon, lat), s = this.scene, e = this.curE; if (!base || !this.ir || !prefs.irCloudTop || !s || !e) return base;
    const v = geom.sampleGrid(g, lon, lat); if (v === null) return base; const bt = /C/.test(g.h.unit) && !/K/.test(g.h.unit) ? v + 273.15 : v;
    const ct = cloudTopText(lon, lat, e.valid, bt, () => s.redraw()); return ct ? `${base}  ${ct}` : base;
  }
  legend(e?: Entry) { return `${this.name}${this.style?.unit ? ` (${this.style.unit})` : ''}${e ? this.timeLabel(e) : ''}`; }
}
/** Multi-channel composites made by the gateway (see server/rgb.py). */
export const SAT_RGB: Record<string, string> = { geocolor: 'GeoColor (true colour day, IR night)', airmass: 'Airmass RGB', nightmicro: 'Nighttime Microphysics RGB', daycloudphase: 'Day Cloud Phase RGB', firetemp: 'Fire Temperature RGB', dust: 'Dust RGB' };
interface Rgb { h: Geo; d: Uint8Array }
export class SatRGB extends ImageResource {
  name: string;
  constructor(public sector: string, public rgb: string, label?: string) { super(); this.name = label ?? `${sector} ${SAT_RGB[rgb] ?? rgb}`; }
  fetchTimes() { return json<Time[]>('sat/rgb/times' + q({ sector: this.sector, rgb: this.rgb })); }
  async load(e: Entry): Promise<Rgb> { const { h, buf, off } = await bin('sat/rgb/data' + q({ sector: this.sector, rgb: this.rgb, ref: e.ref })); return { h, d: new Uint8Array(buf, off, h.nx * h.ny * 4) }; }
  drawGL(s: Scene, g: Rgb, e: Entry) {
    const gl = s.gl, k = this.key(e), mk = JSON.stringify([g.h.crs, g.h.extent]) + s.proj.key;
    let t = this.tex.get(k); if (!t) { this.trim(gl); this.tex.set(k, t = gl.rgbaTexture(g.h.nx, g.h.ny, g.d)); }
    let m = this.mesh.get(mk); if (!m) { const x = geom.gridMesh(g.h, s.proj); this.mesh.set(mk, m = gl.mesh(x.v, x.idx)); }
    gl.drawRGB(s.view, m, t, this.alpha, this.bright);
  }
}
export class RadarRes extends ImageResource {
  name: string; tilts: number[] = [];
  constructor(public icao: string, public code: number, public tilt: number) { super(); this.name = ''; this.setName(); }
  private setName() { const p = RADAR[this.code]; this.name = `${this.icao} ${p.tilts ? this.tilt.toFixed(1) + ' ' : ''}${p.name}`; }
  key(e: Entry) { return `${this.tilt}/${e.ref}`; }
  async fetchTimes() {
    if (!this.tilts.length) {
      this.tilts = await cachedJson<number[]>('radar/tilts' + q({ icao: this.icao, code: this.code }));
      if (!this.tilts.length) throw new Error('product not available for this radar');
      if (!this.tilts.includes(this.tilt)) this.tilt = this.tilts[0]; this.setName();
    }
    return json<Time[]>('radar/times' + q({ icao: this.icao, code: this.code, tilt: this.tilt }));
  }
  stepTilt(d: number) {
    const i = this.tilts.indexOf(this.tilt) + d; if (!RADAR[this.code].tilts || i < 0 || i >= this.tilts.length) return false;
    this.tilt = this.tilts[i]; this.setName(); this.entries = []; return true;
  }
  async load(e: Entry) {
    const r = await radar('radar/data' + q({ icao: this.icao, code: this.code, tilt: this.tilt, ref: e.ref })), p = RADAR[this.code];
    if (!this.userStyle) this.style ??= { unit: r.h.unit, a: 1, b: 0, cmap: cm(p.cmap), min: p.min ?? this.val(r, 0)!, max: p.max ?? this.val(r, 255)!, step: 0, clipLo: -1e30, dec: r.h.code === 161 ? 3 : 1, smooth: false };
    return r;
  }
  private val(r: Radar, lev: number): number | null { return r.h.lut ? r.h.lut[lev] ?? (lev > 200 ? r.h.lut[r.h.lut.length - 1] : null) : r.h.offset + lev * r.h.scale; }
  drawGL(s: Scene, r: Radar, e: Entry) {
    const gl = s.gl, k = this.key(e), st = this.style!, mk = r.h.mode === 'radial' ? k + s.proj.key : 'ras' + s.proj.key;
    let t = this.tex.get(k); if (!t) { this.trim(gl); this.tex.set(k, t = gl.texture(r.h.ng, r.h.nr, r.data)); }
    let m = this.mesh.get(mk); if (!m) { const x = r.h.mode === 'radial' ? geom.radarMesh(r, s.proj) : geom.gridMesh(geom.rasterGeo(r), s.proj, 48); this.mesh.set(mk, m = gl.mesh(x.v, x.idx)); }
    const l = this.lut(gl, [st.cmap, st.min, st.max, r.h.scale, r.h.offset, st.clipLo].join(), () => this.levelLut(r, st));
    gl.drawImage(s.view, m, t, l, { mode: 1, scale: 1, offset: 0, min: 0, max: 255, clipLo: 0, clipHi: 1e9, alpha: this.alpha, bright: this.bright, smooth: false });
  }
  /** Level -> colour, so thresholds and range folding are exact. */
  private levelLut(r: Radar, st: Required<Style>) {
    const cm = cmapBytes(st.cmap), o = new Uint8Array(1024);
    const cat = r.h.code === 165 || r.h.code === 177;
    for (let i = 0; i < 256; i++) {
      if (r.h.lut ? i >= r.h.lut.length && r.h.code !== 135 || r.h.lut[i] == null : i < r.h.first) {
        if (i === 1 && (r.h.code === 154 || r.h.code === 99 || r.h.code === 182)) o.set([119, 0, 125, 255], 4); // range folded
        if (i === 15 && r.h.code === 56) o.set([119, 0, 125, 255], 60);
        continue;
      }
      const v = this.val(r, i); if (v === null || v < st.clipLo) continue;
      if (r.h.lut && (r.h.code === 37 || r.h.code === 56) && v <= (r.h.code === 37 ? 0 : -1e9)) continue;
      const c = cat ? i : Math.max(0, Math.min(255, Math.round((v - st.min) / (st.max - st.min) * 255)));
      o.set(cm.subarray(c * 4, c * 4 + 4), i * 4);
      if (cat) o[i * 4 + 3] = 255;
    }
    return o;
  }
  sample(r: Radar, lon: number, lat: number) {
    const s = geom.radarLevel(r, lon, lat); if (!s) return '';
    const ht = geom.beamHeight(s.range, r.h.elev) * 3.28084, where = r.h.mode === 'radial' && RADAR[this.code].tilts ? ` ${(ht).toFixed(0)}ft ${(s.range / 1852).toFixed(0)}nm@${s.az.toFixed(0)}°` : '';
    if (r.h.code === 165 || r.h.code === 177) return (HYDRO[s.lev] ?? '') + (HYDRO[s.lev] ? where : '');
    if ((r.h.code === 154 || r.h.code === 99 || r.h.code === 182) && s.lev === 1) return 'RF' + where;
    if (!r.h.lut && s.lev < r.h.first) return ''; const v = this.val(r, s.lev); if (v === null) return '';
    return `${v.toFixed(r.h.code === 161 ? 3 : 1)} ${r.h.unit}${where}`;
  }
  /** VCP of the frame shown, or of the newest loaded frame while it loads. */
  vcp(e?: Entry): number | undefined {
    const r = this.payload(e) as Radar | undefined; if (r) return r.h.vcp;
    for (const x of [...this.entries].reverse()) { const p = this.payload(x) as Radar | undefined; if (p) return p.h.vcp; }
    return undefined;
  }
  legend(e?: Entry) { const r = this.payload(e) as Radar | undefined, v = vcpLabel(this.vcp(e)); return `${this.name}${r?.h.unit ? ` (${r.h.unit})` : ''}${v ? ` ${v}` : ''}${e ? this.timeLabel(e) : ''}`; }
}
const COVER: Record<string, number> = { CLR: 0, SKC: 0, NCD: 0, NSC: 0, CAVOK: 0, FEW: 2, SCT: 4, BKN: 6, OVC: 8, VV: 9 };
export function parseMetar(raw: string) {
  const t = raw.replace(/^[\s\S]*?(METAR|SPECI)\s+/, '').split(/\sRMK/)[0];
  let cover = -1; for (const m of t.matchAll(/\b(CLR|SKC|NCD|NSC|CAVOK|FEW|SCT|BKN|OVC|VV)(\d{3})?/g)) cover = Math.max(cover, COVER[m[1]]);
  const ceil = [...t.matchAll(/\b(BKN|OVC|VV)(\d{3})/g)].map(m => +m[2] * 100).sort((a, b) => a - b)[0];
  const wx = t.split(/\s+/).filter(x => /^(\+|-|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?(DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS|TS)+$/.test(x)).join(' ');
  return { cover, wx, ceil };
}
export class Metar extends Resource {
  kind = 'graphic' as const; name = 'METAR Station Plot';
  async fetchTimes(): Promise<Time[]> { const n = Math.floor(Date.now() / 300000) * 300000, o: Time[] = [[n, 0]]; for (let h = Math.floor(n / 3600000) * 3600000; o.length < 64; h -= 3600000) if (h < n - 120000) o.push([h, 0]); return o.reverse(); }
  async load(e: Entry) { return json<Ob[]>('obs?t=' + e.ref); }
  drawOverlay(s: Scene, obs: Ob[]) {
    const c = s.ctx, gap = 62 * this.mag / this.density, used = new Set<string>(); c.lineWidth = 1.1;
    const f = 11 * this.mag, cell = (x: number, y: number) => [Math.floor(x / gap), Math.floor(y / gap)];
    // Major stations (with sea-level pressure) win the space.
    const list = obs.map(o => ({ o, p: s.toPx(o.lon, o.lat) })).filter(({ p }) => p[0] > s.x0 && p[1] > s.y0 && p[0] < s.x0 + s.w && p[1] < s.y0 + s.h)
      .sort((a, b) => (b.o.slp ? 1 : 0) - (a.o.slp ? 1 : 0) || (a.o.id < b.o.id ? -1 : 1));
    const pts: XY[] = [];
    for (const { o, p: [x, y] } of list) {
      const [gx, gy] = cell(x, y); let hit = false;
      for (let i = -1; i < 2 && !hit; i++) for (let j = -1; j < 2; j++) if (used.has(`${gx + i},${gy + j}`) && pts.some(q => Math.hypot(q[0] - x, q[1] - y) < gap)) { hit = true; break; }
      if (hit) continue; used.add(`${gx},${gy}`); pts.push([x, y]);
      const m = parseMetar(o.raw); c.strokeStyle = c.fillStyle = this.color; c.font = `${f}px "JetBrains Mono", Menlo, monospace`; c.textBaseline = 'middle';
      c.beginPath(); c.arc(x, y, 4 * this.mag, 0, 7); c.stroke();
      if (m.cover > 0 && m.cover < 9) { c.beginPath(); c.moveTo(x, y); c.arc(x, y, 4 * this.mag, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * m.cover / 8); c.fill(); }
      if (o.ws !== null && o.wd !== null && o.ws > 0) barb(c, x, y, o.wd * Math.PI / 180 + northAngle(s.proj, o.lon, o.lat), o.ws, 24 * this.mag, o.lat < 0);
      c.textAlign = 'right'; const F = (t: number) => String(Math.round(t * 1.8 + 32));
      if (o.temp !== null) c.fillText(F(o.temp), x - 7 * this.mag, y - 8 * this.mag);
      if (o.dew !== null) c.fillText(F(o.dew), x - 7 * this.mag, y + 9 * this.mag);
      if (m.wx) c.fillText(m.wx, x - 8 * this.mag, y + .5);
      c.textAlign = 'left'; if (o.slp) c.fillText(String(Math.round(o.slp * 10) % 1000).padStart(3, '0'), x + 7 * this.mag, y - 8 * this.mag);
    }
  }
  sample(obs: Ob[], lon: number, lat: number) {
    let b: Ob | null = null, bd = .15; for (const o of obs) { const d = Math.hypot((o.lon - lon) * Math.cos(lat * Math.PI / 180), o.lat - lat); if (d < bd) { bd = d; b = o; } }
    return b ? b.raw.replace(/^[\s\S]*?(?=METAR|SPECI)/, '').replace(/\s+/g, ' ').slice(0, 110) : '';
  }
  stale() { return false; }
}
/** Issuing office from the VTEC string ("KOUN" -> "OUN", SPC's "KWNS" -> "SPC"); the record's own id otherwise. */
export function wwaOffice(w: Warn) { const m = /\/[OTEX]\.[A-Z]{3}\.([A-Z]{4})\./.exec(w.vtec)?.[1]; return !m ? w.office : m === 'KWNS' ? 'SPC' : m.slice(1); }
/** Event tracking number without leading zeros ("0023" -> "23"). */
export const etnText = (w: Warn) => String(Number(w.etn) || w.etn);
/** "Tornado Warning", or "Tornado Warning #23" when the WWA number preference is on (or num is set). */
export function wwaName(w: Warn, num = prefs.wwaNumber) { return `${(PHEN[w.phensig] ?? [w.phensig])[0]}${num && w.etn ? ` #${etnText(w)}` : ''}`; }
/** Which hazard to open first where several overlap: warnings (most dangerous first), then watches, then the rest. */
export function wwaRank(w: Warn) { const i = ['TO.W', 'EW.W', 'SV.W', 'FF.W', 'MA.W', 'SQ.W'].indexOf(w.phensig); return i < 0 ? (w.phensig.endsWith('W') ? 20 : w.phensig.endsWith('A') ? 30 : 40) : i; }
export const WARN_FILLS: [number, string][] = [[0, 'None (outline only)'], [.12, 'Light'], [.25, 'Medium'], [.45, 'Heavy']];
export let warnFillDefault = +(localStorage.getItem('warnFill') ?? .12);
export function setWarnFillDefault(v: number) { warnFillDefault = v; localStorage.setItem('warnFill', String(v)); }
export class Warnings extends Resource {
  kind = 'graphic' as const; name: string; private L = new Map<string, Lines>(); private last?: Warn[]; complete = false;
  timeless = true;
  /** Opacity of the colour fill inside each polygon; 0 draws outlines only. */
  fill = warnFillDefault;
  constructor(public filter: 'short' | 'all' | 'watch') { super(); this.color = '#ffffff'; this.name = filter === 'short' ? 'Active Warnings' : filter === 'watch' ? 'SPC Watches' : 'Watches, Warnings, Advisories'; this.width = filter === 'all' ? 1.5 : 3; }
  async fetchTimes(): Promise<Time[]> { const n = Math.floor(Date.now() / 60000) * 60000; return [[n, 0]]; }
  async load() {
    const r = await json<{ complete: boolean; items: Warn[] }>('warnings'); this.complete = r.complete;
    const short = /^(TO|SV|FF|MA|EW|SQ|DS|FL|FA)\.W$/, watch = /^(TO|SV)\.A$/;
    return this.last = this.filter === 'short' ? r.items.filter(w => short.test(w.phensig)) : this.filter === 'watch' ? r.items.filter(w => watch.test(w.phensig)) : r.items;
  }
  payload(e: Entry | undefined) { return super.payload(e) ?? this.last; }
  drawGL(s: Scene, ws: Warn[]) {
    const by = new Map<string, number[][]>();
    for (const w of ws) { if (w.start > s.valid && this.filter === 'short') continue; for (const r of w.rings) (by.get(w.phensig) ?? by.set(w.phensig, []).get(w.phensig)!).push(r.flat()); }
    for (const [ps, rings] of by) {
      const k = `${ps}${rings.length}${rings[0][0]}${this.entries[0]?.ref}${s.proj.key}`; let l = this.L.get(k);
      if (!l) this.L.set(k, l = s.gl.lines(geom.segs(rings, 2, s.proj.fwd)));
      s.gl.drawLines(s.view, l, (PHEN[ps] ?? ['', '#cccccc'])[1], this.width * s.dpr, this.dash(s.dpr), this.alpha);
    }
    if (this.L.size > 300) this.reproject(s.gl);
  }
  drawOverlay(s: Scene, ws: Warn[]) {
    if (!(this.fill > 0)) return; const c = s.ctx; c.save(); c.globalAlpha = this.fill * this.alpha;
    // Widest areas first, so a small warning inside a big watch still shows its own colour on top.
    const list = ws.filter(w => !(w.start > s.valid && this.filter === 'short')).map(w => ({ w, a: w.rings.reduce((t, r) => t + Math.abs(geom.area(r)), 0) })).sort((a, b) => b.a - a.a);
    for (const { w } of list) {
      c.fillStyle = (PHEN[w.phensig] ?? ['', '#cccccc'])[1]; c.beginPath();
      for (const r of w.rings) r.forEach((p, i) => { const q = s.toPx(p[0], p[1]); if (i) c.lineTo(q[0], q[1]); else c.moveTo(q[0], q[1]); });
      c.fill('evenodd');
    }
    c.restore();
  }
  at(ws: Warn[] | undefined, lon: number, lat: number) { return (ws ?? []).filter(w => w.rings.some(r => geom.pip(lon, lat, r))); }
  /** The hazard to open at a point (shown at time valid): highest rank, then the smallest area; and how many are there. */
  pick(lon: number, lat: number, valid: number): { w: Warn; n: number } | null {
    const ws = this.at(this.last, lon, lat).filter(w => !(w.start > valid && this.filter === 'short')); if (!ws.length) return null;
    const a = (w: Warn) => w.rings.reduce((t, r) => t + Math.abs(geom.area(r)), 0);
    return { w: [...ws].sort((x, y) => wwaRank(x) - wwaRank(y) || a(x) - a(y))[0], n: ws.length };
  }
  sample(ws: Warn[], lon: number, lat: number) { return this.at(ws, lon, lat).slice(0, 4).map(w => `${wwaOffice(w)} ${wwaName(w)} until ${zlabel(w.end).slice(4, 10)}`).join('; '); }
  reproject(gl: GL) { this.L.forEach(lines => gl.free({ lines })); this.L.clear(); }
  legend() { return this.name + (this.last ? ` (${this.last.length}${this.complete ? '' : ', loading'})` : ''); }
}
export const MAP_STYLES: Record<string, [string, string, number]> = {
  world: ['World Countries', '#8a8a8a', 1], states: ['States', '#e8e8e8', 1.4], county: ['Counties', '#6f6f6f', .8], cwa: ['CWA Boundaries', '#5aa0ff', 1.2],
  interstate: ['Interstates', '#a0522d', 1.2], ushwy: ['US Highways', '#c89650', .9], sthwy: ['State Highways', '#8f8a6a', .7], lake: ['Lakes', '#4d7cc7', .8], rfc: ['RFC Boundaries', '#b070ff', 1.2], artcc: ['ARTCC Boundaries', '#c08040', 1], city: ['Cities', '#c8c8c8', 1],
};
export class MapRes extends Resource {
  kind = 'map' as const; name: string; private feats?: Feature[]; private L?: Lines; private pk = '';
  constructor(public table: string) { super(); const m = MAP_STYLES[table]; this.name = m[0]; this.color = m[1]; this.width = m[2]; this.entries = [{ ref: 0, fcst: 0, valid: 0 }]; }
  async fetchTimes(): Promise<Time[]> { return [[0, 0]]; }
  async load() { return this.feats = await cachedJson<Feature[]>('maps/' + this.table); }
  drawGL(s: Scene, f: Feature[]) {
    if (this.table === 'city') return;
    if (!this.L || this.pk !== s.proj.key) { if (this.L) s.gl.free({ lines: this.L }); this.L = s.gl.lines(geom.segs(f.flatMap(x => x.r.map(r => r.flat())), 2, s.proj.fwd)); this.pk = s.proj.key; }
    s.gl.drawLines(s.view, this.L, this.color, this.width * s.dpr, this.dash(s.dpr), this.alpha);
  }
  drawOverlay(s: Scene, f: Feature[]) {
    if (this.table !== 'city') return; const c = s.ctx, pts: XY[] = []; c.fillStyle = this.color; c.font = `${11 * this.mag}px system-ui`; c.textAlign = 'left'; c.textBaseline = 'middle';
    const gap = 75 / this.density, sorted = ((f as any).sorted ??= [...f].sort((a, b) => +(b.p.population || 0) - +(a.p.population || 0))) as Feature[];
    for (const x of sorted) {
      const [lon, lat] = x.r[0][0], [px, py] = s.toPx(lon, lat); if (!(px > s.x0 && py > s.y0 && px < s.x0 + s.w && py < s.y0 + s.h)) continue;
      if (pts.some(t => Math.abs(t[0] - px) < gap && Math.abs(t[1] - py) < gap * .45)) continue; pts.push([px, py]); if (pts.length > 250) break;
      c.fillRect(px - 1.5, py - 1.5, 3, 3); c.fillText(x.p.name, px + 5, py);
    }
  }
  stale() { return false; }
  legend() { return this.name; }
  reproject(gl: GL) { if (this.L) gl.free({ lines: this.L }); this.L = undefined; }
}
/** Outline of the user's home forecast area. */
export class HomeCwa extends MapRes {
  constructor(public wfo: string) { super('cwa'); this.table = 'home'; this.name = `Home CWA (${wfo})`; this.color = '#ffd24a'; this.width = 2.4; }
  async load() { return (await cachedJson<Feature[]>('maps/cwa')).filter(f => (f.p.wfo ?? '').trim().slice(-3) === this.wfo); }
}
export class RangeRings extends Resource {
  kind = 'map' as const; name = 'Range Rings'; private L?: Lines; private pk = '';
  constructor(public lon: number, public lat: number) { super(); this.color = '#888888'; this.width = .8; this.entries = [{ ref: 0, fcst: 0, valid: 0 }]; }
  async fetchTimes(): Promise<Time[]> { return [[0, 0]]; } async load() { return 1; } legend() { return this.name; } stale() { return false; }
  drawGL(s: Scene) {
    const k = s.proj.key; if (!this.L || this.pk !== k) {
      const l: number[][] = []; for (const nm of [60, 124]) { const r: number[] = []; for (let a = 0; a <= 360; a += 3) { const [x, y] = destLL(this.lon, this.lat, a, nm * 1852); r.push(x, y); } l.push(r); }
      this.L = s.gl.lines(geom.segs(l, 2, s.proj.fwd)); this.pk = k;
    }
    s.gl.drawLines(s.view, this.L, this.color, this.width * s.dpr, this.dash(s.dpr, [5 * s.dpr, 5 * s.dpr]), this.alpha);
  }
}
import { dest as destLL } from './proj.ts';
