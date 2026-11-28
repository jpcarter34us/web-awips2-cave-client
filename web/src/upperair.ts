// Upper air station plots: RAOB mandatory-level data from EDEX (bufrua), drawn like CAVE's
// upper air plot: temperature upper left, dewpoint depression lower left, coded height upper
// right and the wind barb from the station circle.
import { json, q, type Time } from './api.ts';
import { Resource, barb, type Entry, type Scene } from './resources.ts';
import { northAngle, type XY } from './proj.ts';
import { codeHeight } from './plotcalc.ts';

export const UA_LEVELS = [1000, 925, 850, 700, 500, 400, 300, 250, 200, 150, 100];
/** [height m, T °C, Td °C, wind dir, wind kt] */
type Lv = [number | null, number | null, number | null, number | null, number | null];
interface UaStation { id: string; name: string; t: number; lon: number; lat: number; lv: Record<string, Lv> }
interface UaPlot { t: number; stations: UaStation[] }

export class UpperAirPlot extends Resource {
  kind = 'graphic' as const; name: string;
  constructor(public level: number) { super(); this.name = `${level}mb RAOB Plot`; }
  /** 00Z and 12Z of the last five days, once most launches are in (about 75 minutes after). */
  async fetchTimes(): Promise<Time[]> {
    const step = 43200000, last = Math.floor((Date.now() - 75 * 60000) / step) * step, o: Time[] = [];
    for (let t = last - 9 * step; t <= last; t += step) o.push([t, 0]);
    return o;
  }
  async load(e: Entry) { return json<UaPlot>('raob/plot' + q({ t: e.ref })); }
  /** Synoptic data never goes stale within its five-day window. */
  stale() { return false; }
  drawOverlay(s: Scene, d: UaPlot) {
    const c = s.ctx, m = this.mag, gap = 70 * m / this.density, pts: XY[] = [], key = String(this.level);
    c.font = `${11 * m}px "JetBrains Mono", Menlo, monospace`; c.textBaseline = 'middle'; c.lineWidth = 1.1;
    for (const st of d.stations) {
      const l = st.lv[key]; if (!l) continue;
      const [x, y] = s.toPx(st.lon, st.lat);
      if (!(x > s.x0 && y > s.y0 && x < s.x0 + s.w && y < s.y0 + s.h) || pts.some(p => Math.hypot(p[0] - x, p[1] - y) < gap)) continue;
      pts.push([x, y]);
      const [h, T, Td, wd, kt] = l; c.strokeStyle = c.fillStyle = this.color;
      c.beginPath(); c.arc(x, y, 3.5 * m, 0, 7); c.stroke();
      if (wd !== null && kt !== null) barb(c, x, y, wd * Math.PI / 180 + northAngle(s.proj, st.lon, st.lat), kt, 26 * m, st.lat < 0);
      c.textAlign = 'right';
      if (T !== null) c.fillText(T.toFixed(0), x - 7 * m, y - 9 * m);
      if (T !== null && Td !== null) { const dd = T - Td; c.fillText(dd >= 30 ? 'X' : dd.toFixed(0), x - 7 * m, y + 9 * m); }
      c.textAlign = 'left';
      if (h !== null) c.fillText(codeHeight(this.level, h), x + 7 * m, y - 9 * m);
    }
  }
  sample(d: UaPlot, lon: number, lat: number) {
    let b: UaStation | null = null, bd = .6;
    for (const st of d.stations) { const k = Math.hypot((st.lon - lon) * Math.cos(lat * Math.PI / 180), st.lat - lat); if (k < bd && st.lv[this.level]) { bd = k; b = st; } }
    if (!b) return '';
    const [h, T, Td, wd, kt] = b.lv[this.level], f = (v: number | null, u: string) => v === null ? '--' : `${v}${u}`;
    return `${b.name || b.id} (${b.id}) ${this.level}mb: ${f(h, ' m')}, T ${f(T, '°C')}, Td ${f(Td, '°C')}, wind ${wd === null ? '--' : String(Math.round(wd)).padStart(3, '0') + '°'}/${f(kt, ' kt')}`;
  }
}
