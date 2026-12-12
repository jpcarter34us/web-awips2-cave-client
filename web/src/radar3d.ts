// The 3D Radar perspective: radar volumes (Level II, or EDEX's lowest tilts) on a 3D grid over
// terrain and maps, with surfaces, slices, sampling, cross sections and a time loop.
import { bin, cachedJson, json, q, type Feature } from './api.ts';
import { cm, cmapBytes, cmapRGBA } from './style.ts';
import { MAP_STYLES, zlabel } from './resources.ts';
import { field, h, range, select, type Item } from './ui.ts';
import { DIST_UNITS, HT_UNITS, distUnit, fmtDist, fmtHt, htUnit, type DistUnit, type HtUnit } from './xscalc.ts';
import { distAz } from './proj.ts';
import { FIELD_INFO, alphaOf, invert, beamInfo, clipLines, codeValue, groundAt, gridProj, homeOrbit, isField, neighbours, pick, rayAt, rayZ, section, toScreen, type Field, type Orbit, type Transfer, type Vol, type VolHeader } from './r3dcalc.ts';
import { Renderer3D, type Slice } from './r3dgl.ts';

export interface Site3 { id: string; name: string; lat: number; lon: number; tdwr?: boolean }
export interface Deps { sites: () => Site3[]; toast: (t: string) => void; homeRadar: () => string; onHover?: (ll: [number, number] | null) => void }
type Quality = 'low' | 'normal' | 'high';
const QUAL: Record<Quality, [number, number, string]> = { low: [160, 48, 'Low (fast)'], normal: [224, 64, 'Normal'], high: [320, 80, 'High (slow)'] };
const MAPS3 = ['states', 'county', 'interstate', 'ushwy', 'cwa', 'lake'];
interface Cfg {
  site: string; field: Field; km: number; ztop: number; quality: Quality; stitch: number; frames: number; render: 'vol' | 'iso' | 'both'; light: boolean; exag: number;
  tf: Partial<Record<Field, { lo: number; hi: number; opacity: number }>>; iso: Partial<Record<Field, number[]>>;
  cappi: { on: boolean; km: number }; ew: { on: boolean; km: number }; ns: { on: boolean; km: number }; maps: string[]; side: boolean; centre: { lat: number; lon: number } | null;
  /** A past time to review (ms), or null for live data. */
  caseTime: number | null;
}
const DEF: Cfg = { site: '', field: 'REF', km: 240, ztop: 16000, quality: 'normal', stitch: 2, frames: 6, render: 'both', light: true, exag: 3, tf: {}, iso: {}, cappi: { on: false, km: 3 }, ew: { on: false, km: 0 }, ns: { on: false, km: 0 }, maps: ['states', 'county', 'interstate'], side: true, centre: null, caseTime: null };
function loadCfg(): Cfg { try { const c = { ...DEF, ...JSON.parse(localStorage.getItem('r3d') ?? '{}') } as Cfg; if (!isField(c.field)) c.field = 'REF'; if (!(c.quality in QUAL)) c.quality = 'normal'; return c; } catch { return { ...DEF }; } }
interface Frame { t: number; vol: Vol | null; err: string | null; busy: boolean }
const hhmm = (ms: number) => { const d = new Date(ms); return `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}Z`; };

export class Radar3D {
  el: HTMLElement; private cfg = loadCfg(); private r: Renderer3D; private gl: HTMLCanvasElement; private ov: HTMLCanvasElement; private view: HTMLElement; private side: HTMLElement; private bar: HTMLElement;
  private frames: Frame[] = []; private idx = -1; private gen = 0; private shown: Vol | null = null; private orbit: Orbit = homeOrbit(240, 16); private looping = false; private loopT = 0; private dirty = true; private fast = false; private fastT = 0;
  private terr: Int16Array | null = null; private terrN = 0; private terrKey = ''; private mapKey = ''; private vp: Float32Array | null = null; private src = ''; private msg = '';
  sampling = false; private hover: [number, number] | null = null; private picking: 'xs' | 'centre' | null = null; private xsA: [number, number] | null = null; private xsLine: [[number, number], [number, number]] | null = null;
  private xsEl: HTMLElement; private xsCv: HTMLCanvasElement; private dunit: DistUnit = distUnit(localStorage.getItem('xsDist')); private hunit: HtUnit = htUnit(localStorage.getItem('xsHt'));
  private active = false; private waiting = false; private refreshT = 0; private anchor: number | null = null; private frameLbl = h('span', { class: 'frame' }); private playBtn: HTMLButtonElement; private sampBtn: HTMLButtonElement; private xsBtn: HTMLButtonElement;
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
    this.fillSites(); this.layout();
    if (o.site || !this.frames.length || this.anchor !== null) this.reload(); else this.redraw();
    clearInterval(this.refreshT); this.refreshT = window.setInterval(() => void this.refresh(), 120000);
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
    const tdwr = !!this.siteObj()?.tdwr; for (const o of this.fieldSel.options) { o.disabled = tdwr && o.value !== 'REF' && o.value !== 'VEL'; o.title = o.disabled ? 'TDWRs have no dual-pol or spectrum width tilts on EDEX' : ''; }
    if (tdwr && this.cfg.field !== 'REF' && this.cfg.field !== 'VEL') { this.cfg.field = 'REF'; this.fieldSel.value = 'REF'; this.save(); }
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
    const c = this.centre(); void this.loadTerrain(c); void this.loadMaps(c);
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
    if (f.vol || f.busy) return; f.busy = true; this.ui();
    const c = this.centre(), [n, nz] = QUAL[this.cfg.quality];
    try {
      const { h: hd, buf, off } = await bin('r3d/volume' + q({ sites: this.ids().join(','), t: f.t, field: this.cfg.field, lat: c.lat.toFixed(3), lon: c.lon.toFixed(3), km: this.cfg.km, n, nz, ztop: this.cfg.ztop }));
      if (g !== this.gen) return; const vh = hd as VolHeader; f.vol = { h: vh, q: new Uint8Array(buf, off, vh.n * vh.n * vh.nz) }; f.err = null;
      if (this.frames[this.idx] === f) this.redraw();
    } catch (e) { f.err = (e as Error).message; } finally { f.busy = false; this.ui(); }
  }
  private async refresh() {
    if (!this.active || this.endTime() !== null || !this.frames.length) return; const g = this.gen;
    try {
      const r = await json<{ src: string; times: number[] }>('r3d/times' + q({ icao: this.cfg.site })); if (g !== this.gen) return; const last = this.frames[this.frames.length - 1].t;
      const fresh = r.times.filter(t => t > last); if (!fresh.length) return; const atEnd = this.idx === this.frames.length - 1;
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
    for (const t of this.cfg.maps) {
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
  resetView(draw = true) { const t = this.cfg.ztop / 1000 * this.cfg.exag; this.orbit = homeOrbit(this.cfg.km, t); if (draw) this.redraw(); }
  private redraw() { this.dirty = true; }
  private ui() {
    this.playBtn.textContent = this.looping ? '⏸ Stop' : '⟳ Loop'; this.playBtn.classList.toggle('on', this.looping); this.sampBtn.classList.toggle('on', this.sampling); this.xsBtn.classList.toggle('on', this.picking === 'xs' || !!this.xsLine);
    const f = this.frames[this.idx], n = this.frames.filter(x => x.vol).length, busy = this.frames.some(x => x.busy);
    this.frameLbl.textContent = f ? `${this.idx + 1}/${this.frames.length}  ${zlabel(f.t)}${busy ? `  (loading ${n}/${this.frames.length})` : ''}` : this.msg || 'No volumes';
    this.view.classList.toggle('picking', !!this.picking); this.redraw();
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
      sec('Slices',
        h('div', { class: 'r3drow' }, chk('Horizontal (CAPPI)', c.cappi.on, v => set(() => { c.cappi.on = v; })), cap),
        range(.5, zMax - .25, .25, c.cappi.km, x => { c.cappi.km = x; cap.textContent = hl(x); this.save(); this.redraw(); }),
        h('div', { class: 'r3drow' }, chk('West-east', c.ew.on, v => set(() => { c.ew.on = v; })), ew),
        range(-c.km / 2, c.km / 2, 1, c.ew.km, x => { c.ew.km = x; ew.textContent = `${fmtDist(Math.abs(x) * 1000, this.dunit)} ${x < 0 ? 'S' : 'N'}`; this.save(); this.redraw(); }),
        h('div', { class: 'r3drow' }, chk('South-north', c.ns.on, v => set(() => { c.ns.on = v; })), ns),
        range(-c.km / 2, c.km / 2, 1, c.ns.km, x => { c.ns.km = x; ns.textContent = `${fmtDist(Math.abs(x) * 1000, this.dunit)} ${x < 0 ? 'W' : 'E'}`; this.save(); this.redraw(); }),
        h('span', { class: 'hint' }, 'Cross Section in the toolbar draws a vertical slice between two points you click.')),
      sec('Maps', ...MAPS3.map(t => chk(MAP_STYLES[t][0], c.maps.includes(t), v => { c.maps = v ? [...c.maps, t] : c.maps.filter(x => x !== t); this.save(); void this.loadMaps(this.centre()); }))),
      sec('Units', field('Distance', select(DIST_UNITS, this.dunit, v => { this.dunit = distUnit(v); localStorage.setItem('xsDist', this.dunit); this.panel(); this.drawXs(); this.redraw(); })),
        field('Height', select(HT_UNITS, this.hunit, v => { this.hunit = htUnit(v); localStorage.setItem('xsHt', this.hunit); this.panel(); this.drawXs(); this.redraw(); }))),
      h('div', { class: 'hint', style: 'padding:6px 8px' }, 'Drag to orbit, right-drag or Shift-drag to pan, wheel or pinch to zoom, double-click to reset. Grids are interpolated between the radar\'s tilts; gaps above the top tilt and below the lowest beam stay empty.'));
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
    const dpr = Math.min(devicePixelRatio || 1, 1.5) * (this.fast ? .6 : 1), W = Math.round(w * dpr), H = Math.round(ht * dpr);
    if (this.gl.width !== W || this.gl.height !== H) { this.gl.width = W; this.gl.height = H; }
    const odpr = devicePixelRatio || 1, OW = Math.round(w * odpr), OH = Math.round(ht * odpr); if (this.ov.width !== OW || this.ov.height !== OH) { this.ov.width = OW; this.ov.height = OH; }
    const f = this.frames[this.idx], v = f?.vol ?? this.shown;
    if (v && v !== this.shown) { this.r.setVolume(v); this.shown = v; if (this.xsLine) this.drawXs(); }
    if (v) { const fi = FIELD_INFO[v.h.field]; this.r.setColormap(cmapBytes(cm(fi.cmap)), fi.min, fi.max); }
    const c = this.cfg, iso = this.isoLevels, mode = (c.render !== 'iso' ? 1 : 0) | (c.render !== 'vol' && iso.length ? 2 : 0);
    const p = v ? gridProj(v.h) : gridProj(this.centre());
    const marks = (v?.h.radars ?? []).map(r => { const [x, y] = p.fwd(r.lon, r.lat); return { x: x / 1000, y: y / 1000, zKm: r.h / 1000 }; }).filter(m => Math.abs(m.x) <= c.km / 2 && Math.abs(m.y) <= c.km / 2);
    this.vp = this.r.draw({ orbit: this.orbit, exag: c.exag, transfer: this.tf, mode, iso, isoA: iso.map((_, i) => iso.length === 1 ? .8 : [.28, .55, .9][i + 3 - iso.length]), light: c.light, slices: this.slices(), fast: this.fast, marks });
    this.overlay(v, w, ht, p);
  }
  private overlay(v: Vol | null, w: number, ht: number, p: ReturnType<typeof gridProj>) {
    const x = this.ov.getContext('2d')!, k = devicePixelRatio || 1, c = this.cfg, vp = this.vp!; x.setTransform(k, 0, 0, k, 0, 0); x.clearRect(0, 0, w, ht);
    x.font = '12px ' + getComputedStyle(document.body).getPropertyValue('--mono'); x.textBaseline = 'middle'; x.shadowColor = '#000'; x.shadowBlur = 3;
    const S = (q: [number, number, number]) => toScreen(vp, q, w, ht), H = c.km / 2, top = c.ztop / 1000 * c.exag;
    // Height labels on the near-left corner, north marker, radar names
    x.fillStyle = '#9aa3ad'; x.textAlign = 'right';
    // on the vertical edge furthest left on screen
    const edge = ([[-H, -H], [H, -H], [H, H], [-H, H]] as [number, number][]).map(e => ({ e, s: S([e[0], e[1], 0]) })).filter(q => q.s).sort((a, b) => a.s![0] - b.s![0])[0]?.e;
    if (edge) for (let km = 2; km * 1000 < c.ztop; km += 2) { const s = S([edge[0], edge[1], km * c.exag]); if (!s) continue; const right = s[0] > 70; x.textAlign = right ? 'right' : 'left'; x.fillText(fmtHt(km * 1000, this.hunit), s[0] + (right ? -6 : 6), s[1]); }
    const nn = S([0, H, 0]); if (nn) { x.fillStyle = '#e8e8e8'; x.textAlign = 'center'; x.fillText('N', nn[0], nn[1] - 10); }
    x.textAlign = 'left';
    for (const r of v?.h.radars ?? []) { const [a, b] = p.fwd(r.lon, r.lat); const s = S([a / 1000, b / 1000, (r.h / 1000 + 1.3) * c.exag]); if (s && Math.abs(a / 1000) <= H && Math.abs(b / 1000) <= H) { x.fillStyle = '#fff'; x.fillText(r.id.toUpperCase(), s[0] + 4, s[1]); } }
    if (this.xsLine) for (const [i, e] of this.xsLine.entries()) { const s = S([e[0], e[1], top]); if (s) { x.fillStyle = '#ffd24a'; x.fillText(i ? 'B' : 'A', s[0] + 4, s[1]); } }
    if (this.xsA && this.picking === 'xs') { const s = S([this.xsA[0], this.xsA[1], this.ground(...this.xsA) / 1000 * c.exag]); if (s) { x.fillStyle = '#ffd24a'; x.beginPath(); x.arc(s[0], s[1], 4, 0, 7); x.fill(); x.fillText('A', s[0] + 6, s[1]); } }
    // Legend
    x.textAlign = 'right'; const f = this.frames[this.idx], lines: [string, string][] = [];
    if (v) {
      const fi = FIELD_INFO[v.h.field], main = v.h.radars[0], src = (r: { src: string }) => r.src === 'l2' ? 'Level II' : 'EDEX tilts';
      lines.push([`${c.site.toUpperCase()} 3D ${fi.name} (${v.h.unit || '—'})  ${zlabel(f?.t ?? main?.t ?? 0)}${f && !f.vol ? '  (loading)' : ''}`, '#fff']);
      if (main) lines.push([`${src(main)}${main.vcp ? `, VCP ${main.vcp}` : ''}, tilts ${main.elevs[0]?.toFixed(1)}–${main.elevs[main.elevs.length - 1]?.toFixed(1)}°`, '#c8d0da']);
      if (v.h.radars.length > 1) lines.push([`Merged with ${v.h.radars.slice(1).map(r => `${r.id.toUpperCase()} ${hhmm(r.t)}${r.src === 'edex' ? ' (EDEX)' : ''}`).join(', ')}`, '#c8d0da']);
      const want = this.ids().length; if (v.h.radars.length < want) lines.push([`${want - v.h.radars.length} neighbouring radar${want - v.h.radars.length > 1 ? 's' : ''} had no volume near this time`, '#ffb066']);
    } else lines.push([this.msg || (f?.err ? `No volume: ${f.err}` : f ? 'Loading volume...' : 'No volumes'), this.msg.startsWith('3D Radar:') || f?.err ? '#ffb066' : '#fff']);
    if (f?.err && v) lines.push([`This frame: ${f.err}`, '#ffb066']);
    lines.forEach(([t, col], i) => { x.fillStyle = col; x.fillText(t, w - 8, 14 + i * 16); });
    if (v) this.colorBar(x, v.h, w, ht);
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
  private readout(x: CanvasRenderingContext2D, v: Vol, w: number, ht: number, p: ReturnType<typeof gridProj>) {
    const hit = this.pickAt(this.hover![0], this.hover![1]); if (!hit) return;
    const fi = FIELD_INFO[v.h.field], [lon, lat] = p.inv(hit.x * 1000, hit.y * 1000), g = this.ground(hit.x, hit.y), b = beamInfo(v.h, lon, lat, hit.zm);
    const val = hit.code >= 2 ? `${codeValue(v.h, hit.code).toFixed(fi.dec)} ${v.h.unit}` : hit.code === 1 ? 'No echo' : 'Not sampled';
    const rows = [`${val}${hit.what === 'ground' ? '  (at the ground)' : hit.what === 'slice' ? '  (slice)' : ''}`, `${fmtHt(hit.zm, this.hunit, true)} MSL, ${fmtHt(Math.max(0, hit.zm - g), this.hunit, true)} above ground`,
      `${Math.abs(lat).toFixed(3)}${lat < 0 ? 'S' : 'N'} ${Math.abs(lon).toFixed(3)}${lon < 0 ? 'W' : 'E'}`];
    if (b) rows.push(`${b.id.toUpperCase()} ${fmtDist(b.km * 1000, this.dunit)}, beam ${b.elev.toFixed(1)}°: ${b.below === null ? `below the lowest tilt (${b.above?.toFixed(1)}°)` : b.above === null ? `above the top tilt (${b.below.toFixed(1)}°)` : `between ${b.below.toFixed(1)}° and ${b.above.toFixed(1)}° tilts`}`);
    const [px, py] = this.hover!, lw = Math.max(...rows.map(r => x.measureText(r).width)) + 12, bx = Math.min(px + 16, w - lw - 4), by = Math.min(py + 16, ht - rows.length * 16 - 10);
    x.shadowBlur = 0; x.fillStyle = 'rgba(0,0,0,.8)'; x.fillRect(bx, by, lw, rows.length * 16 + 6); x.textAlign = 'left'; x.fillStyle = '#fff'; rows.forEach((r, i) => x.fillText(r, bx + 6, by + 11 + i * 16));
    const s = toScreen(this.vp!, [hit.x, hit.y, hit.zm / 1000 * this.cfg.exag], w, ht); if (s) { x.strokeStyle = '#fff'; x.beginPath(); x.arc(s[0], s[1], 4, 0, 7); x.stroke(); }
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
  private drawXs() {
    const l = this.xsLine, v = this.shown; if (!l || !v) return; this.xsEl.hidden = false;
    if (!this.xsEl.firstChild) {
      const ctl = h('div', { class: 'sndctl' }, h('b', {}, '3D cross section'), h('span', { class: 'hint xsinfo' }), h('button', { onclick: () => this.startXs() }, 'Close'));
      const plot = h('div', { class: 'sndplot' }, this.xsCv); this.xsEl.append(ctl, plot);
      this.xsCv.onpointermove = e => { const b = this.xsCv.getBoundingClientRect(); this.xsHover(e.clientX - b.left, e.clientY - b.top); }; this.xsCv.onpointerleave = () => this.drawXs();
    }
    const p = gridProj(v.h), [a, b] = l, len = Math.hypot(b[0] - a[0], b[1] - a[1]) * 1000;
    const [lo1, la1] = p.inv(a[0] * 1000, a[1] * 1000), [lo2, la2] = p.inv(b[0] * 1000, b[1] * 1000), az = distAz(lo1, la1, lo2, la2)[1];
    (this.xsEl.querySelector('.xsinfo') as HTMLElement).textContent = `A ${la1.toFixed(2)}, ${lo1.toFixed(2)} → B ${la2.toFixed(2)}, ${lo2.toFixed(2)}: ${fmtDist(len, this.dunit, true)} toward ${Math.round((az + 360) % 360)}°`;
    const cv = this.xsCv, par = cv.parentElement!, w = par.clientWidth, ht = par.clientHeight, k = devicePixelRatio || 1; if (!w || !ht) return;
    cv.width = Math.round(w * k); cv.height = Math.round(ht * k); cv.style.width = w + 'px'; cv.style.height = ht + 'px';
    const x = cv.getContext('2d')!; x.setTransform(k, 0, 0, k, 0, 0); x.fillStyle = '#000'; x.fillRect(0, 0, w, ht);
    const g = { x0: 56, x1: w - 12, y0: 8, y1: ht - 26 }, cols = Math.max(2, Math.round((g.x1 - g.x0) / 2)), data = section(v, a, b, cols), fi = FIELD_INFO[v.h.field], m = cmapRGBA(cm(fi.cmap)), nz = v.h.nz;
    const cw = (g.x1 - g.x0) / cols, rh = (g.y1 - g.y0) / nz;
    for (let kk = 0; kk < nz; kk++) for (let i = 0; i < cols; i++) {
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
    x.fillStyle = '#ffd24a'; x.textAlign = 'left'; x.fillText('A', g.x0 + 3, g.y0 + 8); x.textAlign = 'right'; x.fillText('B', g.x1 - 3, g.y0 + 8);
    (this.xsCv as any)._g = { g, len, a, b };
  }
  private xsHover(mx: number, my: number) {
    this.drawXs(); const st = (this.xsCv as any)._g, v = this.shown; if (!st || !v) return; const { g, len, a, b } = st;
    if (mx < g.x0 || mx > g.x1 || my < g.y0 || my > g.y1) return; const f = (mx - g.x0) / (g.x1 - g.x0), zm = (g.y1 - my) / (g.y1 - g.y0) * v.h.ztop;
    const px = a[0] + (b[0] - a[0]) * f, py = a[1] + (b[1] - a[1]) * f, c = section(v, [px, py], [px, py], 1)[Math.min(v.h.nz - 1, Math.floor(zm / v.h.ztop * v.h.nz))], fi = FIELD_INFO[v.h.field];
    const t = `${c >= 2 ? `${codeValue(v.h, c).toFixed(fi.dec)} ${v.h.unit}` : c === 1 ? 'No echo' : 'Not sampled'}  ${fmtHt(zm, this.hunit, true)} MSL  ${fmtDist(len * f, this.dunit, true)} from A`;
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
      const [ex, ey] = at(e); this.drag = { x: ex, y: ey, moved: false, pan: e.button === 2 || e.shiftKey };
    });
    ov.addEventListener('pointermove', e => {
      const d = this.drag, [ex, ey] = at(e); if (this.ptrs.has(e.pointerId)) this.ptrs.set(e.pointerId, [ex, ey]);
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
