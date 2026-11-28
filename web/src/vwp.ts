// VAD Wind Profile (product 48): time-height wind barbs from the radar's VAD analysis.
import { json, q } from './api.ts';
import { barb, p2 } from './resources.ts';
import { h, win } from './ui.ts';

interface VLev { h: number; dir: number; spd: number; rms: number | null; elev: number | null; srng: number | null }
interface Vwp { icao: string; times: { t: number; levels: VLev[] }[] }
// RMS colours follow the product's own thresholds (kt).
const RMS: [number, string][] = [[4, '#00e000'], [8, '#ffff00'], [12, '#ff3030'], [16, '#00e0ff'], [1e9, '#ff40ff']];
const rmsCol = (r: number | null) => r === null ? '#ffffff' : RMS.find(([x]) => r < x)![1];
const hhmm = (t: number) => { const d = new Date(t); return `${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}`; };

export function openVwp(icao: string) {
  const { win: w, fresh } = win('vwp-' + icao, `${icao.toUpperCase()} VAD Wind Profile`, 720, 560, () => { clearInterval(timer); ro.disconnect(); });
  if (!fresh) return;
  const cv = h('canvas', { style: 'position:absolute;inset:0' }), box = h('div', { style: 'position:relative;flex:1;min-height:0' }, cv), msg = h('div', { class: 'hint' }, 'Loading VAD winds from EDEX...');
  w.body.replaceChildren(box, msg);
  let data: Vwp | null = null, mouse: [number, number] | null = null;
  const ro = new ResizeObserver(() => draw()); ro.observe(box);
  cv.onpointermove = e => { const b = cv.getBoundingClientRect(); mouse = [e.clientX - b.left, e.clientY - b.top]; draw(); };
  cv.onpointerleave = () => { mouse = null; draw(); };
  async function load() {
    try { data = await json<Vwp>('radar/vwp' + q({ icao })); msg.textContent = data.times.length ? 'Barb colour is the RMS error of the VAD fit. Hover a barb for its values. Updates every 2 minutes.' : 'No VAD winds from this radar in the last 2 hours.'; }
    catch (e) { msg.textContent = `Could not load: ${(e as Error).message}`; }
    draw();
  }
  function draw() {
    const W = box.clientWidth, H = box.clientHeight, dpr = devicePixelRatio || 1; if (W < 50) return;
    cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px'; const c = cv.getContext('2d')!; c.scale(dpr, dpr); c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
    if (!data?.times.length) return;
    const cols = data.times.slice(-11), top = Math.min(55, Math.max(10, Math.ceil(Math.max(...cols.flatMap(t => t.levels.map(l => l.h))) / 1000) + 2));
    const x0 = 56, x1 = W - 16, y0 = 14, y1 = H - 52, X = (i: number) => x0 + (x1 - x0) * (i + .5) / cols.length, Y = (kft: number) => y1 - (y1 - y0) * kft / top;
    c.font = '11px system-ui'; c.textBaseline = 'middle'; c.textAlign = 'right'; c.strokeStyle = '#333'; c.lineWidth = 1;
    const step = top > 30 ? 5 : top > 14 ? 2 : 1;
    for (let k = 0; k <= top; k += step) { c.beginPath(); c.moveTo(x0, Y(k)); c.lineTo(x1, Y(k)); c.stroke(); c.fillStyle = '#ccc'; c.fillText(String(k), x0 - 6, Y(k)); }
    c.save(); c.translate(14, (y0 + y1) / 2); c.rotate(-Math.PI / 2); c.textAlign = 'center'; c.fillText('Altitude (kft MSL)', 0, 0); c.restore();
    c.textAlign = 'center'; cols.forEach((t, i) => { c.fillStyle = '#ccc'; c.fillText(hhmm(t.t), X(i), y1 + 14); });
    let hit: { t: number; l: VLev; x: number; y: number } | null = null;
    cols.forEach((t, i) => t.levels.forEach(l => {
      const x = X(i), y = Y(l.h / 1000); c.strokeStyle = rmsCol(l.rms); c.lineWidth = 1.4; barb(c, x, y, l.dir * Math.PI / 180, l.spd, 24);
      if (mouse && Math.hypot(mouse[0] - x, mouse[1] - y) < 12 && (!hit || Math.hypot(mouse[0] - x, mouse[1] - y) < Math.hypot(mouse[0] - hit.x, mouse[1] - hit.y))) hit = { t: t.t, l, x, y };
    }));
    // Legend
    let lx = x0; c.textAlign = 'left'; c.fillStyle = '#ccc'; c.fillText('RMS (kt):', lx, H - 14); lx += 62;
    RMS.forEach(([v, col], i) => { c.fillStyle = col; c.fillRect(lx, H - 19, 12, 10); c.fillStyle = '#ccc'; const t = i === RMS.length - 1 ? '16+' : `${i * 4}-${v}`; c.fillText(t, lx + 16, H - 14); lx += 22 + c.measureText(t).width; });
    if (hit) {
      const { t, l, x, y } = hit as { t: number; l: VLev; x: number; y: number };
      c.strokeStyle = '#fff'; c.lineWidth = 1; c.beginPath(); c.arc(x, y, 6, 0, 7); c.stroke();
      const lines = [`${hhmm(t)}Z  ${(l.h / 1000).toFixed(1)} kft MSL`, `${String(Math.round(l.dir)).padStart(3, '0')}° ${Math.round(l.spd)} kt`, `RMS ${l.rms ?? '--'} kt`, ...(l.elev !== null ? [`${l.elev}° tilt, ${l.srng ?? '--'} nm`] : [])];
      c.font = '12px "JetBrains Mono", Menlo, monospace'; const bw = Math.max(...lines.map(s => c.measureText(s).width)) + 12, bx = x + bw + 16 > x1 ? x - bw - 12 : x + 12, by = Math.min(y, y1 - lines.length * 16 - 6);
      c.fillStyle = 'rgba(0,0,0,.85)'; c.fillRect(bx, by, bw, lines.length * 16 + 6); c.strokeStyle = '#666'; c.strokeRect(bx, by, bw, lines.length * 16 + 6);
      c.fillStyle = '#fff'; c.textAlign = 'left'; lines.forEach((s, i) => c.fillText(s, bx + 6, by + 11 + i * 16));
    }
  }
  const timer = window.setInterval(() => void load(), 120000);
  void load();
}
