// SPC outlooks and mesoscale discussions, WPC surface fronts. These come from NOAA's public
// services through the gateway (EDEX does not carry them) and always show their current state.
import { json, q, type Time } from './api.ts';
import * as geom from './geom.ts';
import { Resource, zlabel, type Scene } from './resources.ts';
import type { XY } from './proj.ts';

abstract class Overlay extends Resource {
  kind = 'graphic' as const; timeless = true;
  async fetchTimes(): Promise<Time[]> { return [[Math.floor(Date.now() / 120000) * 120000, 0]]; }
  stale() { return false; }
  /** Draw lon/lat rings as one canvas path. */
  protected ringPath(s: Scene, rings: number[][][]) {
    const c = s.ctx; c.beginPath();
    for (const r of rings) r.forEach(([lo, la], i) => { const [x, y] = s.toPx(lo, la); i ? c.lineTo(x, y) : c.moveTo(x, y); });
  }
}
interface OFeat { label: string; label2: string; stroke: string; fill: string; rings: number[][][] }
interface Outlook { issue: number; valid: number; expire: number; forecaster: string; features: OFeat[] }
export const SPC_KINDS: Record<string, string> = { cat: 'Categorical', torn: 'Tornado', wind: 'Wind', hail: 'Hail', prob: 'Probabilistic', sigtorn: 'Significant Tornado', sigwind: 'Significant Wind', sighail: 'Significant Hail', sigprob: 'Significant Severe' };
export class SpcOutlook extends Overlay {
  name: string; private last?: Outlook;
  constructor(public day: number, public otype: string) { super(); this.color = '#ffffff'; this.name = `SPC Day ${day} ${SPC_KINDS[otype] ?? otype} Outlook`; this.width = 2; }
  async load() { return this.last = await json<Outlook>('spc/outlook' + q({ day: this.day, kind: this.otype })); }
  payload(e: Parameters<Resource['payload']>[0]) { return super.payload(e) ?? this.last; }
  drawOverlay(s: Scene, o: Outlook) {
    const c = s.ctx;
    for (const f of o.features) {
      this.ringPath(s, f.rings);
      if (f.label === 'SIGN') { c.setLineDash([6, 4]); c.strokeStyle = '#000'; c.lineWidth = this.width + 1; c.stroke(); c.strokeStyle = '#fff'; c.lineWidth = this.width * .6; c.stroke(); c.setLineDash([]); continue; }
      c.globalAlpha = .28 * this.alpha; c.fillStyle = f.fill; c.fill('evenodd'); c.globalAlpha = this.alpha; c.strokeStyle = f.stroke; c.lineWidth = this.width; this.canvasDash(c); c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
    }
  }
  sample(o: Outlook, lon: number, lat: number) {
    const hit = o.features.filter(f => f.label !== 'SIGN' && f.rings.some(r => geom.pip(lon, lat, r))).pop();
    const sig = o.features.some(f => f.label === 'SIGN' && f.rings.some(r => geom.pip(lon, lat, r)));
    return hit ? `SPC D${this.day}: ${hit.label2 || hit.label}${sig ? ' (significant)' : ''}` : '';
  }
  legend() { const o = this.last; return o ? `${this.name} ${zlabel(o.valid).slice(4, 10)}-${zlabel(o.expire).slice(4, 10)}${o.features.length ? '' : ' (no areas)'}` : this.name; }
}
interface Md { name: string; info: string; link: string; rings: number[][][] }
export class SpcMd extends Overlay {
  name = 'SPC Mesoscale Discussions'; private last?: Md[];
  constructor() { super(); this.color = '#ff7f00'; this.width = 2.2; }
  async load() { return this.last = (await json<{ items: Md[] }>('spc/md')).items; }
  payload(e: Parameters<Resource['payload']>[0]) { return super.payload(e) ?? this.last; }
  drawOverlay(s: Scene, ms: Md[]) {
    const c = s.ctx; c.font = `600 ${12 * this.mag}px system-ui`; c.textAlign = 'left'; c.textBaseline = 'bottom';
    for (const m of ms) {
      this.ringPath(s, m.rings); c.strokeStyle = this.color; c.lineWidth = this.width; c.globalAlpha = this.alpha; this.canvasDash(c); c.stroke(); c.setLineDash([]);
      const top = m.rings[0].reduce((a, b) => b[1] > a[1] ? b : a), [x, y] = s.toPx(top[0], top[1]);
      c.lineWidth = 3; c.strokeStyle = '#000'; c.strokeText(m.name, x + 4, y - 3); c.fillStyle = this.color; c.fillText(m.name, x + 4, y - 3); c.globalAlpha = 1;
    }
  }
  sample(ms: Md[], lon: number, lat: number) { return ms.filter(m => m.rings.some(r => geom.pip(lon, lat, r))).map(m => m.info || m.name).join('; '); }
  legend() { return `${this.name}${this.last ? ` (${this.last.length} active)` : ''}`; }
}
interface Center { p: number; lon: number; lat: number }
interface Fronts { valid: number; highs: Center[]; lows: Center[]; fronts: { type: string; pts: number[][] }[] }
const FCOL: Record<string, string> = { COLD: '#3b6cff', WARM: '#ff3030', OCFNT: '#c040ff', TROF: '#ffa030', DRYLINE: '#c89060', SQLN: '#ff60ff' };
export class WpcFronts extends Overlay {
  name = 'WPC Surface Analysis'; private last?: Fronts;
  constructor() { super(); this.color = '#ffffff'; this.width = 2.2; }
  async load() { return this.last = await json<Fronts>('wpc/fronts'); }
  payload(e: Parameters<Resource['payload']>[0]) { return super.payload(e) ?? this.last; }
  drawOverlay(s: Scene, f: Fronts) {
    const c = s.ctx, m = this.mag; c.globalAlpha = this.alpha; c.lineJoin = 'round';
    for (const fr of f.fronts) {
      const P = fr.pts.map(([lo, la]) => s.toPx(lo, la)); if (P.some(p => !Number.isFinite(p[0]))) continue;
      if (fr.type === 'STNRY') { this.stationary(c, P, m); continue; }
      c.strokeStyle = FCOL[fr.type] ?? '#fff'; c.lineWidth = this.width * (fr.type === 'TROF' ? .8 : 1); c.setLineDash(fr.type === 'TROF' ? [8, 6] : []);
      c.beginPath(); P.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y)); c.stroke(); c.setLineDash([]);
      if (fr.type === 'COLD') this.symbols(c, P, m, () => 'tri', () => FCOL.COLD);
      else if (fr.type === 'WARM') this.symbols(c, P, m, () => 'semi', () => FCOL.WARM);
      else if (fr.type === 'OCFNT') this.symbols(c, P, m, i => i % 2 ? 'semi' : 'tri', () => FCOL.OCFNT);
      else if (fr.type === 'DRYLINE') this.symbols(c, P, m, () => 'open', () => FCOL.DRYLINE);
    }
    c.font = `700 ${22 * m}px system-ui`; c.textAlign = 'center'; c.textBaseline = 'middle';
    const ctr = (l: Center[], t: string, col: string) => { for (const x of l) { const [px, py] = s.toPx(x.lon, x.lat); if (!(px > s.x0 && py > s.y0 && px < s.x0 + s.w && py < s.y0 + s.h)) continue; c.font = `700 ${22 * m}px system-ui`; c.lineWidth = 3; c.strokeStyle = '#000'; c.strokeText(t, px, py); c.fillStyle = col; c.fillText(t, px, py); c.font = `600 ${11 * m}px system-ui`; c.strokeText(String(x.p), px, py + 17 * m); c.fillText(String(x.p), px, py + 17 * m); } };
    ctr(f.highs, 'H', '#3b8cff'); ctr(f.lows, 'L', '#ff3030'); c.globalAlpha = 1;
  }
  /** Front symbols every ~45 px on the left of the direction of the points (WPC's convention). */
  private symbols(c: CanvasRenderingContext2D, P: XY[], m: number, shape: (i: number) => 'tri' | 'semi' | 'open', col: (i: number) => string, side = 1) {
    const gap = 46 * m, size = 7 * m; let run = gap / 2, k = 0;
    for (let i = 1; i < P.length; i++) {
      const [ax, ay] = P[i - 1], [bx, by] = P[i], L = Math.hypot(bx - ax, by - ay); if (!L || L > 2000) continue;
      const ux = (bx - ax) / L, uy = (by - ay) / L, nx = uy * side, ny = -ux * side; // left of travel on screen (y down)
      for (let d = gap - run; d < L; d += gap, k++) {
        const x = ax + ux * d, y = ay + uy * d, sh = shape(k); c.fillStyle = c.strokeStyle = col(k); c.lineWidth = 1.6; c.beginPath();
        if (sh === 'tri') { c.moveTo(x - ux * size, y - uy * size); c.lineTo(x + nx * size * 1.3, y + ny * size * 1.3); c.lineTo(x + ux * size, y + uy * size); c.closePath(); c.fill(); }
        else { const a = Math.atan2(uy, ux); c.arc(x, y, size, a, a + Math.PI, side > 0); sh === 'open' ? c.stroke() : c.fill(); }
      }
      run = (run + L) % gap;
    }
  }
  private stationary(c: CanvasRenderingContext2D, P: XY[], m: number) {
    // Alternating red (warm, semicircles on the right) and blue (cold, triangles on the left) pieces.
    const gap = 46 * m; let run = 0, piece = 0;
    for (let i = 1; i < P.length; i++) {
      const [ax, ay] = P[i - 1], [bx, by] = P[i], L = Math.hypot(bx - ax, by - ay); if (!L || L > 2000) continue;
      for (let d = 0; d < L;) { const step = Math.min(gap - run, L - d), x0 = ax + (bx - ax) * d / L, y0 = ay + (by - ay) * d / L, x1 = ax + (bx - ax) * (d + step) / L, y1 = ay + (by - ay) * (d + step) / L;
        c.strokeStyle = piece % 2 ? FCOL.WARM : FCOL.COLD; c.lineWidth = this.width; c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
        d += step; run += step; if (run >= gap - 1e-6) { run = 0; piece++; } }
    }
    this.symbols(c, P, m, () => 'tri', () => FCOL.COLD);
    this.symbols(c, P, m, () => 'semi', () => FCOL.WARM, -1);
  }
  sample(f: Fronts, lon: number, lat: number) {
    const near = (l: Center[]) => l.find(x => Math.hypot((x.lon - lon) * Math.cos(lat * Math.PI / 180), x.lat - lat) < 1.2);
    const hi = near(f.highs), lo = near(f.lows); return hi ? `High ${hi.p} mb` : lo ? `Low ${lo.p} mb` : '';
  }
  legend() { return `${this.name}${this.last?.valid ? ` valid ${zlabel(this.last.valid)}` : ''}`; }
}
