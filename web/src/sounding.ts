import { cachedJson, json, q } from './api.ts';
import { analyze, moistStep, atZ, dewFromW, type Lev, type Parcel } from './thermo.ts';
import { barb, zlabel } from './resources.ts';
import { h, win, select, field } from './ui.ts';

interface Snd { title: string; ref: number; fcst: number; lat: number; lon: number; levels: Lev[]; fcsts?: number[] }
export const SND_MODELS = ['RAP13', 'HRRR', 'GFS20', 'AIGFS', 'RRFS-NA'];
const PT = 100, PB = 1050, TMIN = -40, TMAX = 50;
export function openSounding(o: { station?: string; model?: string; lat?: number; lon?: number; ref?: number; fcst?: number }, pick: (cb: (lon: number, lat: number) => void) => void) {
  const { win: w, fresh } = win('nsharp', 'NSHARP', 1080, 660, () => { ro?.disconnect(); });
  let ro: ResizeObserver | undefined;
  const st = { ...o }; let data: Snd | null = null, busy = false, err = '', seq = 0;
  const cv = h('canvas', { class: 'skewt' }), tbl = h('div', { class: 'sndparams' }), ctl = h('div', { class: 'sndctl' }), msg = h('div', { class: 'sndmsg' });
  w.body.replaceChildren(ctl, h('div', { class: 'sndmain' }, h('div', { class: 'sndplot' }, cv, msg), tbl));
  ro = new ResizeObserver(() => draw()); ro.observe(cv.parentElement!); void fresh;
  async function load() {
    const me = ++seq; busy = true; err = ''; draw();
    try {
      let d: Snd;
      if (st.station) { const t = await json<number[]>('raob/times' + q({ station: st.station })); if (!st.ref || !t.includes(st.ref)) st.ref = t[t.length - 1]; if (!st.ref) throw new Error('no soundings for this station'); times = t.slice(-12).reverse(); d = await json('raob/data' + q({ station: st.station, ref: st.ref })); }
      else d = await json('modelsounding' + q({ model: st.model!, lat: st.lat!, lon: st.lon!, ref: st.ref ?? 0, fcst: st.fcst ?? 0 }));
      if (me !== seq) return; data = d;
    } catch (e) { if (me !== seq) return; err = (e as Error).message; data = null; }
    busy = false; void controls(); draw();
  }
  let times: number[] = [];
  async function controls() {
    const stations = await cachedJson<{ id: string; name: string }[]>('raob/stations').catch(() => []);
    const src = select([['obs', 'Observed (RAOB)'], ...SND_MODELS.map(m => [m, m] as [string, string])], st.station ? 'obs' : st.model!, v => {
      st.ref = undefined; st.fcst = 0; if (v === 'obs') { st.station = stations.find(s => s.name === 'KOUN')?.id ?? stations[0]?.id; } else { st.station = undefined; st.model = v; st.lat ??= data?.lat ?? 35.2; st.lon ??= data?.lon ?? -97.4; } void load();
    });
    ctl.replaceChildren(field('Source', src),
      ...(st.station ? [field('Station', select([...stations].sort((a, b) => a.name.localeCompare(b.name)).map(s => [s.id, s.name] as [string, string]), st.station, v => { st.station = v; st.ref = undefined; void load(); })), field('Time', select(times.map(t => [String(t), zlabel(t)] as [string, string]), String(st.ref), v => { st.ref = +v; void load(); }))]
        : [field('Forecast hour', select((data?.fcsts ?? [st.fcst ?? 0]).map(f => [String(f), `F${String(f / 3600).padStart(3, '0')}`] as [string, string]), String(st.fcst ?? 0), v => { st.fcst = +v; st.ref = data?.ref; void load(); })), h('button', { onclick: () => { msg.textContent = 'Click a point on the map'; pick((lo, la) => { st.lat = la; st.lon = lo; void load(); }); } }, 'Pick point on map')]));
  }
  function draw() {
    const W = cv.parentElement!.clientWidth, H = cv.parentElement!.clientHeight, d = devicePixelRatio || 1; if (W < 50) return; cv.width = W * d; cv.height = H * d; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    const c = cv.getContext('2d')!; c.scale(d, d); c.fillStyle = '#000'; c.fillRect(0, 0, W, H); msg.textContent = busy ? 'Loading sounding from EDEX...' : err ? `Could not load: ${err}` : '';
    if (!data) { tbl.replaceChildren(); return; }
    const L = data.levels, A = analyze(L), hodo = Math.min(230, W * .34), x0 = 42, x1 = W - 34, y0 = 24, y1 = H - 24;
    const Y = (p: number) => y0 + (y1 - y0) * Math.log(p / PT) / Math.log(PB / PT), skew = (x1 - x0) * .62, X = (t: number, p: number) => x0 + (x1 - x0) * (t - TMIN) / (TMAX - TMIN) + skew * (1 - (Y(p) - y0) / (y1 - y0)) - skew * .12;
    c.save(); c.beginPath(); c.rect(x0, y0, x1 - x0, y1 - y0); c.clip(); c.lineWidth = 1;
    const path = (pts: [number, number][], col: string, wd = 1, dash: number[] = []) => { c.beginPath(); pts.forEach(([t, p], i) => i ? c.lineTo(X(t, p), Y(p)) : c.moveTo(X(t, p), Y(p))); c.strokeStyle = col; c.lineWidth = wd; c.setLineDash(dash); c.stroke(); c.setLineDash([]); };
    for (let t = -120; t <= 50; t += 10) path([[t, PB], [t, PT]], t === 0 ? '#3f7fff' : '#2c3a4a', t === 0 ? 1.4 : 1);
    for (let th = -30; th <= 170; th += 10) { const a: [number, number][] = []; for (let p = PB; p >= PT; p -= 25) a.push([(th + 273.15) * Math.pow(p / 1000, .2854) - 273.15, p]); path(a, '#3d2a1c'); }
    for (let t0 = -10; t0 <= 36; t0 += 4) { const a: [number, number][] = []; let t = t0; for (let p = 1000; p >= 200; p -= 25) { a.push([t, p]); t = moistStep(t, p, p - 25); } path(a, '#173f27'); }
    for (const w of [1, 2, 4, 7, 10, 16, 24]) path([[dewFromW(w / 1000, 1000), 1000], [dewFromW(w / 1000, 600), 600]], '#2d5a34', 1, [2, 4]);
    c.restore(); c.font = '11px system-ui'; c.textBaseline = 'middle';
    for (const p of [1000, 925, 850, 700, 500, 400, 300, 250, 200, 150, 100]) { c.strokeStyle = '#3a3a3a'; c.beginPath(); c.moveTo(x0, Y(p)); c.lineTo(x1, Y(p)); c.stroke(); c.fillStyle = '#ccc'; c.textAlign = 'right'; c.fillText(String(p), x0 - 5, Y(p)); }
    c.textAlign = 'center'; for (let t = -30; t <= 50; t += 10) { const x = X(t, PB); if (x > x0 && x < x1) c.fillText(String(t), x, y1 + 11); }
    c.save(); c.beginPath(); c.rect(x0, y0, x1 - x0, y1 - y0); c.clip();
    const PP: Parcel = A.mu.cape > A.ml.cape * 1.2 ? A.mu : A.ml;
    if (PP.cape > 0) { c.beginPath(); let on = false; for (const [p, t] of PP.trace) if (PP.lfc && PP.el && p <= PP.lfc && p >= PP.el) { on ? c.lineTo(X(t, p), Y(p)) : c.moveTo(X(t, p), Y(p)); on = true; } for (const l of [...L].reverse()) if (PP.lfc && PP.el && l.p <= PP.lfc && l.p >= PP.el) c.lineTo(X(l.t, l.p), Y(l.p)); c.closePath(); c.fillStyle = 'rgba(255,60,60,.22)'; c.fill(); }
    path(PP.trace.map(([p, t]) => [t, p]), '#e8e8e8', 1.3, [5, 4]);
    path(L.filter(l => l.td !== null).map(l => [l.td!, l.p]), '#00e000', 2.4); path(L.map(l => [l.t, l.p]), '#ff2b2b', 2.4); c.restore();
    for (const [n, p] of [['LCL', PP.lcl.p], ['LFC', PP.lfc], ['EL', PP.el]] as const) if (p) { c.strokeStyle = c.fillStyle = '#00e5e5'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(x1 - 62, Y(p)); c.lineTo(x1 - 38, Y(p)); c.stroke(); c.textAlign = 'right'; c.fillText(n, x1 - 66, Y(p)); }
    c.strokeStyle = '#fff'; c.lineWidth = 1.1; let ly = 1e9; for (const l of L) if (l.u !== null && l.v !== null && l.p >= PT && ly - Y(l.p) > 13) { ly = Y(l.p); barb(c, x1 + 12, ly, Math.atan2(-l.u, -l.v), Math.hypot(l.u, l.v), 22); }
    c.fillStyle = '#fff'; c.textAlign = 'left'; c.font = '600 13px system-ui'; c.fillText(`${data.title}  ${zlabel(data.ref)}${data.fcst ? `  F${String(data.fcst / 3600).padStart(3, '0')} valid ${zlabel(data.ref + data.fcst * 1000)}` : st.station ? '' : '  F000'}`, x0, 12);
    drawHodo(c, L, A, x1 - hodo - 42, y0 + 4, hodo); table(A, L);
  }
  function drawHodo(c: CanvasRenderingContext2D, L: Lev[], A: ReturnType<typeof analyze>, x: number, y: number, S: number) {
    c.fillStyle = 'rgba(0,0,0,.88)'; c.fillRect(x, y, S, S); c.strokeStyle = '#777'; c.lineWidth = 1; c.strokeRect(x, y, S, S); c.save(); c.beginPath(); c.rect(x, y, S, S); c.clip();
    const pts: [number, number, number][] = []; for (let z = 0; z <= 10000; z += 100) { const u = z ? atZ(L, 'u', L[0].z + z) : L[0].u, v = z ? atZ(L, 'v', L[0].z + z) : L[0].v; if (u !== null && v !== null) pts.push([u, v, z]); }
    const mx = Math.max(40, ...pts.map(p => Math.hypot(p[0], p[1]))) * 1.1, cx = x + S / 2, cy = y + S / 2, k = S / 2 / mx; c.font = '9px system-ui'; c.textAlign = 'left';
    for (let r = 20; r < mx * 1.5; r += 20) { c.strokeStyle = '#333'; c.beginPath(); c.arc(cx, cy, r * k, 0, 7); c.stroke(); c.fillStyle = '#888'; c.fillText(String(r), cx + r * k + 2, cy - 5); }
    c.strokeStyle = '#444'; c.beginPath(); c.moveTo(x, cy); c.lineTo(x + S, cy); c.moveTo(cx, y); c.lineTo(cx, y + S); c.stroke(); c.lineWidth = 2.2;
    for (const [a, b, col] of [[0, 3000, '#ff2b2b'], [3000, 6000, '#00e000'], [6000, 9000, '#ffe000'], [9000, 10000, '#00d0ff']] as const) { c.strokeStyle = col; c.beginPath(); pts.filter(p => p[2] >= a && p[2] <= b).forEach((p, i) => i ? c.lineTo(cx + p[0] * k, cy - p[1] * k) : c.moveTo(cx + p[0] * k, cy - p[1] * k)); c.stroke(); }
    for (const [n, m] of [['RM', A.rm], ['LM', A.lm]] as const) if (m) { c.strokeStyle = c.fillStyle = '#fff'; c.lineWidth = 1.2; c.beginPath(); c.arc(cx + m[0] * k, cy - m[1] * k, 3.5, 0, 7); c.stroke(); c.fillText(n, cx + m[0] * k + 6, cy - m[1] * k); }
    c.restore();
  }
  function table(A: ReturnType<typeof analyze>, L: Lev[]) {
    const f = (v: number | null | undefined, n = 0, u = '') => v === null || v === undefined || !Number.isFinite(v) ? '--' : v.toFixed(n) + u, mo = (m: [number, number] | null) => m ? `${String(Math.round((Math.atan2(-m[0], -m[1]) * 180 / Math.PI + 360) % 360)).padStart(3, '0')}/${Math.hypot(...m).toFixed(0)} kt` : '--';
    const row = (...x: string[]) => h('tr', {}, ...x.map((t, i) => h(i ? 'td' : 'th', {}, t)));
    tbl.replaceChildren(
      h('table', {}, row('Parcel', 'CAPE', 'CINH', 'LCL m', 'LI'), ...([['SB', A.sb], ['ML', A.ml], ['MU', A.mu]] as const).map(([n, p]) => row(n, f(p.cape), f(p.cin), f(p.lclM), f(p.li)))),
      h('table', {}, row('Shear and helicity', ''), row('0-1 km shear', f(A.shr1, 0, ' kt')), row('0-6 km shear', f(A.shr6, 0, ' kt')), row('0-1 km SRH', f(A.srh1, 0, ' m²/s²')), row('0-3 km SRH', f(A.srh3, 0, ' m²/s²')), row('Bunkers right', mo(A.rm)), row('Bunkers left', mo(A.lm))),
      h('table', {}, row('Thermodynamics', ''), row('PW', f(A.pw / 25.4, 2, ' in')), row('0-3 km lapse', f(A.lr03, 1, ' °C/km')), row('700-500 lapse', f(A.lr75, 1, ' °C/km')), row('Freezing level', f(A.fzl, 0, ' m AGL')), row('K index', f(A.k)), row('Total totals', f(A.tt))),
      h('table', {}, row('Composites', ''), row('Supercell (SCP)', f(A.scp, 1)), row('Sig tornado (STP)', f(A.stp, 1)), row('Surface', `${f(L[0].p, 0)} mb`), row('Surface T / Td', `${f(L[0].t * 1.8 + 32)} / ${L[0].td === null ? '--' : f(L[0].td * 1.8 + 32)} °F`)));
  }
  void load();
}
