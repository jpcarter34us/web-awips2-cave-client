// Radar storm tracks (Level 3 STI, product 58): past positions, current cell and forecast path.
// Hover a storm for its motion; click it to outline its path and list the places it will reach.
import { cachedJson, json, q, type Feature, type Time } from './api.ts';
import { Resource, p2, type Entry, type Scene } from './resources.ts';
import type { XY } from './proj.ts';
import { compass, fromRadar, heading, pastTrack, stormPath, townsAhead, type Hit, type PathPt, type Sti, type Storm, type Town } from './stormcalc.ts';

/** Corridor half widths (nm) at the storm and at the end of the path. */
export const WIDTHS: [string, number, number][] = [['Narrow (2-5 nm)', 2, 5], ['Normal (3-8 nm)', 3, 8], ['Wide (5-12 nm)', 5, 12]];
let towns: Promise<Town[]> | null = null;
/** WarnGen's place list (cities down to small townships), loaded once. */
export function loadTowns(): Promise<Town[]> {
  return towns ??= cachedJson<Feature[]>('maps/city').then(fs => fs.flatMap(f => {
    const n = f.p.name ?? '', lev = +(f.p.warngenlev ?? 3); if (!n || /^(exit|i-?\d|mm\s)/i.test(n) || !(lev >= 1)) return [];
    const [lon, lat] = f.r[0][0]; return [{ name: n, st: f.p.st ?? '', lon, lat, lev }];
  }));
}
const zt = (ms: number) => { const d = new Date(ms); return `${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}Z`; };

export class StormTracks extends Resource {
  kind = 'graphic' as const; name: string; hoverSample = true; ownColor = true;
  private sti?: Sti; private scene?: Scene;
  /** Selected storm and the places in its path for the shown volume. */
  sel: string | null = null; selStorm?: Storm; volT = 0; hits: Hit[] = []; corr = 1; private hitKey = ''; townList: Town[] = [];
  onHits: (r: StormTracks) => void = () => { };
  constructor(public icao: string) { super(); this.name = `${icao.toUpperCase()} Storm Tracks (STI)`; this.color = '#ffffff'; this.width = 1.5; void loadTowns().then(t => { this.townList = t; this.hitKey = ''; }); }
  async fetchTimes(): Promise<Time[]> { this.sti = await json<Sti>('radar/sti' + q({ icao: this.icao })); return this.sti.vols.map(v => [v.t, 0]); }
  async load(_e: Entry) { return this.sti!; }
  private vol(d: Sti, e: Entry) { return d.vols.find(v => v.t === e.ref); }
  site(d: Sti): XY { return [d.lon ?? 0, d.lat ?? 0]; }
  path(d: Sti, s: Storm) { return stormPath(s, ...this.site(d)); }
  /** Places in the selected storm's path, recomputed when the volume, storm or width changes. */
  private update(d: Sti, e: Entry) {
    const k = `${e.ref}/${this.sel}/${this.corr}/${this.townList.length}`; if (k === this.hitKey) return; this.hitKey = k;
    const s = this.sel ? this.vol(d, e)?.storms.find(x => x.id === this.sel) : undefined, [, w0, w1] = WIDTHS[this.corr];
    this.selStorm = s; this.volT = e.ref; this.hits = s ? townsAhead(this.path(d, s), this.townList, w0, w1) : []; this.onHits(this);
  }
  drawOverlay(s: Scene, d: Sti, e: Entry) {
    this.scene = s; this.curE = e; const v = this.vol(d, e); if (!v) return; this.update(d, e);
    const c = s.ctx, m = this.mag, P = (ll: XY) => s.toPx(ll[0], ll[1]); c.save(); c.globalAlpha = this.alpha; c.lineCap = 'round';
    for (const st of v.storms) {
      const path = this.path(d, st), past = pastTrack(d.vols, v.t, st.id, ...this.site(d)), on = st.id === this.sel, col = on ? '#ffff00' : this.color;
      if (on) this.corridor(c, path, P);
      // Past positions: dots joined by a thin line.
      c.strokeStyle = col; c.fillStyle = col; c.lineWidth = this.width * .8; c.setLineDash([]);
      if (past.length) { c.beginPath(); [...past.map(p => p.ll), path[0].ll].forEach((ll, i) => { const p = P(ll); i ? c.lineTo(...p) : c.moveTo(...p); }); c.stroke(); for (const p of past) { const [x, y] = P(p.ll); c.beginPath(); c.arc(x, y, 2 * m, 0, 7); c.fill(); } }
      // Forecast: solid where the RPG forecast it, dashed where extrapolated; a cross every 15 minutes.
      c.lineWidth = this.width * (on ? 1.6 : 1);
      for (let i = 1; i < path.length; i++) { c.setLineDash(path[i].ex ? [5, 4] : []); c.beginPath(); c.moveTo(...P(path[i - 1].ll)); c.lineTo(...P(path[i].ll)); c.stroke(); }
      c.setLineDash([]); for (const p of path.slice(1)) { const [x, y] = P(p.ll), r = 4 * m; c.beginPath(); c.moveTo(x - r, y); c.lineTo(x + r, y); c.moveTo(x, y - r); c.lineTo(x, y + r); c.stroke(); }
      const [x, y] = P(path[0].ll); c.beginPath(); c.arc(x, y, (on ? 7 : 5.5) * m, 0, 7); c.lineWidth = 2.5; c.strokeStyle = '#000'; c.stroke(); c.lineWidth = 1.8; c.strokeStyle = col; c.stroke();
      c.font = `bold ${11 * m}px system-ui`; c.textAlign = 'left'; c.textBaseline = 'middle'; c.lineWidth = 3; c.strokeStyle = '#000'; c.strokeText(st.id, x + 8 * m, y - 8 * m); c.fillText(st.id, x + 8 * m, y - 8 * m);
    }
    if (this.sel) this.drawTowns(c, P, v.t);
    c.restore();
  }
  /** The path's corridor, widening along the track like a WarnGen polygon. */
  private corridor(c: CanvasRenderingContext2D, path: PathPt[], P: (ll: XY) => XY) {
    if (path.length < 2) return; const [, w0, w1] = WIDTHS[this.corr], L: XY[] = [], R: XY[] = [];
    const tot = path.slice(1).reduce((a, p, i) => a + Math.hypot((p.ll[0] - path[i].ll[0]) * Math.cos(p.ll[1] * Math.PI / 180), p.ll[1] - path[i].ll[1]), 0) || 1; let run = 0;
    path.forEach((p, i) => {
      const a = path[Math.max(0, i - 1)].ll, b = path[Math.min(path.length - 1, i + 1)].ll, k = Math.cos(p.ll[1] * Math.PI / 180);
      if (i) run += Math.hypot((p.ll[0] - path[i - 1].ll[0]) * k, p.ll[1] - path[i - 1].ll[1]);
      const dx = (b[0] - a[0]) * k, dy = b[1] - a[1], n = Math.hypot(dx, dy) || 1, w = (w0 + (w1 - w0) * run / tot) / 60;
      L.push([p.ll[0] - dy / n * w / k, p.ll[1] + dx / n * w]); R.push([p.ll[0] + dy / n * w / k, p.ll[1] - dx / n * w]);
    });
    c.beginPath(); [...L, ...R.reverse()].forEach((ll, i) => { const p = P(ll); i ? c.lineTo(...p) : c.moveTo(...p); }); c.closePath();
    c.fillStyle = 'rgba(255,255,0,.12)'; c.fill(); c.strokeStyle = 'rgba(255,255,0,.7)'; c.lineWidth = 1.2; c.setLineDash([6, 4]); c.stroke(); c.setLineDash([]);
  }
  private drawTowns(c: CanvasRenderingContext2D, P: (ll: XY) => XY, t0: number) {
    const placed: [number, number, number][] = [], m = this.mag;
    for (const h of [...this.hits].sort((a, b) => a.town.lev - b.town.lev || a.min - b.min)) {
      const [x, y] = P([h.town.lon, h.town.lat]), big = h.town.lev === 1; c.fillStyle = '#ffff00'; c.strokeStyle = '#000'; c.lineWidth = 1.5;
      c.beginPath(); c.arc(x, y, (big ? 4 : 3) * m, 0, 7); c.fill(); c.stroke();
      const t = `${h.town.name} ${zt(t0 + h.min * 60e3)}`; c.font = `${big ? 'bold ' : ''}${(big ? 12 : 10.5) * m}px system-ui`; const w = c.measureText(t).width;
      if (placed.some(p => x + 6 < p[0] + p[2] && p[0] < x + 6 + w && Math.abs(p[1] - y) < 13 * m)) continue; placed.push([x + 6, y, w]);
      c.textAlign = 'left'; c.textBaseline = 'middle'; c.lineWidth = 3; c.strokeStyle = '#000'; c.strokeText(t, x + 6 * m, y); c.fillStyle = '#fff6a0'; c.fillText(t, x + 6 * m, y);
    }
  }
  /** The storm drawn nearest a screen point (current cell or its path), within a few pixels. */
  stormAt(d: Sti | undefined, e: Entry | undefined, toPx: (lon: number, lat: number) => XY, px: XY): Storm | null {
    const v = d && e && this.vol(d, e); if (!v || !d) return null; let best: Storm | null = null, bd = 12;
    for (const st of v.storms) for (const [i, p] of this.path(d, st).entries()) { const q = toPx(p.ll[0], p.ll[1]), k = Math.hypot(q[0] - px[0], q[1] - px[1]) - (i ? 4 : 0); if (k < bd) { bd = k; best = st; } }
    return best;
  }
  sample(d: Sti, lon: number, lat: number) {
    const s = this.scene; if (!s) return '';
    const st = this.stormAt(d, this.curE, s.toPx, s.toPx(lon, lat)); if (!st) return '';
    const hd = heading(st), mv = hd === null || !st.spd ? 'new cell, no motion yet' : `moving ${compass(hd)} at ${Math.round(st.spd)} kt (from ${String(Math.round(st.dir!)).padStart(3, '0')}°)`;
    const err = st.err !== null ? `, forecast error ${st.err.toFixed(1)} nm` : '';
    return `Storm ${st.id}: ${Math.round(st.az)}°/${Math.round(st.rng)} nm from ${this.icao.toUpperCase()}, ${mv}${err}${this.sel === st.id ? '' : '. Click for places in its path'}`;
  }
  /** The frame last drawn, so hover readouts use the same volume. */
  curE?: Entry;
  legend(e?: Entry) {
    const v = e && this.sti?.vols.find(x => x.t === e.ref), n = v ? ` ${v.storms.length} storm${v.storms.length === 1 ? '' : 's'}` : '';
    return `${this.name}${n}${this.sel ? `, ${this.sel} selected` : ''}${e ? this.timeLabel(e) : ''}`;
  }
  /** Where a storm is now, for centring. */
  where(d: Sti, id: string, e: Entry): XY | null { const s = this.vol(d, e)?.storms.find(x => x.id === id); return s ? fromRadar(...this.site(d), s.az, s.rng) : null; }
}
