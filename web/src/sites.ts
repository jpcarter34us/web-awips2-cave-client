// Clickable station layers: RAOB launch sites (click for the sounding) and WSR-88D radars
// (click for base reflectivity). They sit with the map overlays and draw in screen space.
import type { Time } from './api.ts';
import { Resource, type Scene } from './resources.ts';
import { dest, distAz, type XY } from './proj.ts';
import { ageText, locText, myLoc } from './geoloc.ts';

export interface SiteLite { id: string; name: string; lon: number; lat: number }
export type SiteKind = 'raob' | 'nexrad';
export const SITE_LAYERS: Record<SiteKind, [string, string]> = {
  raob: ['RAOB Sites', '#7fd4ff'], nexrad: ['WSR-88D Sites', '#ffb347'],
};

export class SiteLayer extends Resource {
  kind = 'map' as const; name: string; sites: SiteLite[] = [];
  constructor(public k: SiteKind, private get: () => Promise<SiteLite[]>) {
    super(); [this.name, this.color] = SITE_LAYERS[k]; this.entries = [{ ref: 0, fcst: 0, valid: 0 }];
  }
  async fetchTimes(): Promise<Time[]> { return [[0, 0]]; }
  async load() { return this.sites = await this.get(); }
  legend() { return `${this.name} (click a site for ${this.k === 'raob' ? 'its sounding' : 'base reflectivity'})`; }
  drawOverlay(s: Scene, list: SiteLite[]) {
    const c = s.ctx, m = this.mag, r = 4 * m, marks: XY[] = [], labels: [number, number, number][] = [];
    c.save(); c.globalAlpha = this.alpha; c.font = `600 ${10 * m}px system-ui`; c.textBaseline = 'middle'; c.textAlign = 'left'; c.lineWidth = 1.5;
    for (const st of list) {
      const [x, y] = s.toPx(st.lon, st.lat); if (!(x > s.x0 - 5 && y > s.y0 - 5 && x < s.x0 + s.w + 5 && y < s.y0 + s.h + 5)) continue;
      // Zoomed out, sites closer than a marker's width are thinned; zoom in to reach them all.
      if (marks.some(p => Math.hypot(p[0] - x, p[1] - y) < (2 * r + 3) / this.density)) continue; marks.push([x, y]);
      c.fillStyle = this.color; c.strokeStyle = '#000'; c.beginPath();
      if (this.k === 'nexrad') { c.moveTo(x, y - r - 1); c.lineTo(x + r + 1, y); c.lineTo(x, y + r + 1); c.lineTo(x - r - 1, y); c.closePath(); }
      if (this.k === 'nexrad') { c.fill(); c.stroke(); }
      // RAOBs are rings, so one launched beside a radar still shows around the radar's marker.
      else { c.arc(x, y, r + 3, 0, 7); c.lineWidth = 4; c.stroke(); c.strokeStyle = this.color; c.lineWidth = 2; c.stroke(); c.lineWidth = 1.5; }
      // Radar labels go right of the marker, RAOB labels left, so co-located pairs both read.
      const t = this.label(st), tw = c.measureText(t).width + r + 6, lx = this.k === 'nexrad' ? x : x - tw;
      if (labels.some(p => lx < p[0] + p[2] && p[0] < lx + tw && Math.abs(p[1] - y) < 12 * m)) continue; labels.push([lx, y, tw]);
      const tx = this.k === 'nexrad' ? x + r + 3 : x - tw + 1; c.strokeStyle = 'rgba(0,0,0,.85)'; c.lineWidth = 3; c.strokeText(t, tx, y); c.fillStyle = this.color; c.fillText(t, tx, y); c.lineWidth = 1.5;
    }
    c.restore();
  }
  label(st: SiteLite) { return this.k === 'nexrad' ? st.id.toUpperCase() : st.name || st.id; }
  /** The site drawn under a screen point, if any. */
  hit(toPx: (lon: number, lat: number) => XY, px: XY): SiteLite | null {
    let best: SiteLite | null = null, bd = 11 * this.mag;
    for (const st of this.sites) { const q = toPx(st.lon, st.lat), d = Math.hypot(q[0] - px[0], q[1] - px[1]); if (d < bd) { bd = d; best = st; } }
    return best;
  }
}

/** The device's location (Use my location as home): a dot with its accuracy ring. */
export class LocationMark extends Resource {
  kind = 'map' as const; name = 'My Location';
  constructor() { super(); this.color = '#3b9dff'; this.entries = [{ ref: 0, fcst: 0, valid: 0 }]; }
  async fetchTimes(): Promise<Time[]> { return [[0, 0]]; }
  async load() { return 1; }
  stale() { return false; }
  legend() { const l = myLoc(); return l ? `My Location ${locText(l)}, ${ageText(l.t)}` : 'My Location (finding...)'; }
  drawOverlay(s: Scene) {
    const l = myLoc(); if (!l) return; const [x, y] = s.toPx(l.lon, l.lat); if (!Number.isFinite(x)) return;
    const c = s.ctx, m = this.mag; c.save(); c.globalAlpha = this.alpha;
    if (l.acc > 0) { const e = s.toPx(...dest(l.lon, l.lat, 90, l.acc)), r = Math.hypot(e[0] - x, e[1] - y); if (r > 7 * m && r < 4000) { c.beginPath(); c.arc(x, y, r, 0, 7); c.fillStyle = 'rgba(59,157,255,.15)'; c.fill(); c.strokeStyle = 'rgba(59,157,255,.6)'; c.lineWidth = 1; c.stroke(); } }
    c.beginPath(); c.arc(x, y, 6 * m, 0, 7); c.fillStyle = this.color; c.fill(); c.lineWidth = 2.5; c.strokeStyle = '#fff'; c.stroke(); c.restore();
  }
  sample(_p: unknown, lon: number, lat: number) { const l = myLoc(); if (!l) return ''; const [d] = distAz(lon, lat, l.lon, l.lat); return d < Math.max(l.acc, 1500) ? `My location ${locText(l)}` : ''; }
}
