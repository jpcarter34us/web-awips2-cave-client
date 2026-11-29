import { cachedJson, json, q } from './api.ts';
import { analyze, moistStep, atZ, dewFromW, type Lev, type Parcel } from './thermo.ts';
import { barb, zlabel } from './resources.ts';
import { h, win, select, field, prefs, onPrefs } from './ui.ts';
import { VIEW_DEFAULT, checkView, coversView, stdKm, zoomView, type SkewGeo, type View } from './plotcalc.ts';
import { niceInterval } from './geom.ts';
import { Pinch, Taps } from './gesture.ts';

interface Snd { title: string; ref: number; fcst: number; lat: number; lon: number; levels: Lev[]; fcsts?: number[] }
export const SND_MODELS = ['RAP13', 'HRRR', 'GFS20', 'AIGFS', 'RRFS-NA'];
let view: View = (() => { try { return checkView(JSON.parse(localStorage.getItem('skewtView') ?? '{}')); } catch { return { ...VIEW_DEFAULT }; } })();
// The open NSHARP window follows the main loop's frame time when "Follow loop" is on.
let active: { sync(valid: number): void } | null = null, lastValid = 0;
export function soundingFollow(valid: number | undefined) { if (valid && valid !== lastValid) { lastValid = valid; active?.sync(valid); } }
const memo = new Map<string, Promise<Snd>>();
const getSnd = (path: string) => { let p = memo.get(path); if (!p) { p = json<Snd>(path); memo.set(path, p); p.catch(() => memo.delete(path)); if (memo.size > 200) memo.delete(memo.keys().next().value!); } return p; };
/** Linear in ln p; levels run from the surface upwards. */
function atP(L: Lev[], key: 't' | 'td' | 'u' | 'v' | 'z', p: number): number | null {
  for (let i = 1; i < L.length; i++) {
    const a = L[i - 1], b = L[i]; if (!(p <= a.p && p >= b.p)) continue; const va = a[key], vb = b[key]; if (va === null || vb === null) return null;
    const f = Math.log(a.p / p) / Math.log(a.p / b.p); return va + (vb - va) * f;
  }
  return null;
}
export function openSounding(o: { station?: string; model?: string; lat?: number; lon?: number; ref?: number; fcst?: number; follow?: boolean }, pick: (cb: (lon: number, lat: number) => void) => void) {
  const { win: w, fresh } = win('nsharp', 'NSHARP', 1080, 660, () => { ro?.disconnect(); unpref(); if (active === me) active = null; });
  let ro: ResizeObserver | undefined;
  const st = { ...o, follow: o.follow ?? true }; let data: Snd | null = null, busy = false, err = '', seq = 0, synced = false;
  let showView = false, hodoOn = localStorage.getItem('skewtHodo') !== '0';
  // Zoom: a temporary view over the chart view; null when not zoomed.
  let zv: View | null = null, drag: null | { mode: 'box' | 'pan'; x: number; y: number; t: number; p: number; mx: number; my: number } = null;
  const cur = () => zv ?? view;
  const setZoom = (z: View | null) => { const was = !!zv; zv = z && !coversView(z, view) ? z : null; draw(); if (was !== !!zv) void controls(); };
  const unpref = onPrefs(() => { if (!prefs.plotZoom) setZoom(null); void controls(); });
  const cv = h('canvas', { class: 'skewt' }), ov = h('canvas', { class: 'skewt', style: 'cursor:crosshair' }), tbl = h('div', { class: 'sndparams' }), ctl = h('div', { class: 'sndctl' }), msg = h('div', { class: 'sndmsg' });
  w.body.replaceChildren(ctl, h('div', { class: 'sndmain' }, h('div', { class: 'sndplot' }, cv, ov, msg), tbl));
  ro = new ResizeObserver(() => draw()); ro.observe(cv.parentElement!); void fresh;
  // Arrow keys step the sounding while this window has focus; stepping by hand stops following the loop.
  w.el.tabIndex = 0; ov.addEventListener('pointerdown', () => w.el.focus({ preventScroll: true }));
  w.el.onkeydown = e => {
    if (/INPUT|SELECT|TEXTAREA/.test((e.target as HTMLElement).tagName) || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation(); st.follow = false; step(e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : e.key === 'Home' ? -1e3 : 1e3);
  };
  function step(d: number) {
    if (st.station) { const asc = [...times].sort((a, b) => a - b), i = Math.max(0, Math.min(asc.length - 1, asc.indexOf(st.ref!) + d)); if (asc[i] && asc[i] !== st.ref) { st.ref = asc[i]; void load(); } else void controls(); return; }
    const fs = data?.fcsts ?? [], i = Math.max(0, Math.min(fs.length - 1, fs.indexOf(st.fcst ?? 0) + d)); if (fs.length && fs[i] !== st.fcst) { st.fcst = fs[i]; st.ref = data?.ref; void load(); } else void controls();
  }
  const me = { sync(valid: number) {
    if (!st.follow || !data) return;
    if (st.station) { const asc = [...times].sort((a, b) => a - b), t = [...asc].reverse().find(x => x <= valid + 3 * 3600e3) ?? asc[0]; if (t && t !== st.ref) { st.ref = t; void load(); } return; }
    const fs = data.fcsts ?? []; if (!fs.length) return; const f = fs.reduce((a, b) => Math.abs(data!.ref + b * 1000 - valid) < Math.abs(data!.ref + a * 1000 - valid) ? b : a);
    if (f !== st.fcst) { st.fcst = f; st.ref = data.ref; void load(); }
  } };
  active = me;
  async function load() {
    const me2 = ++seq; busy = !data; err = ''; draw();
    try {
      let d: Snd;
      if (st.station) { const t = await json<number[]>('raob/times' + q({ station: st.station })); if (!st.ref || !t.includes(st.ref)) st.ref = t[t.length - 1]; if (!st.ref) throw new Error('no soundings for this station'); times = t.slice(-12).reverse(); d = await getSnd('raob/data' + q({ station: st.station, ref: st.ref })); }
      else d = await getSnd('modelsounding' + q({ model: st.model!, lat: st.lat!, lon: st.lon!, ref: st.ref ?? 0, fcst: st.fcst ?? 0 }));
      if (me2 !== seq) return; data = d; st.fcst = d.fcst; if (!st.station) st.ref = d.ref;
    } catch (e) { if (me2 !== seq) return; err = (e as Error).message; data = null; }
    busy = false; void controls(); draw();
    if (!synced && data && lastValid) { synced = true; me.sync(lastValid); } // line up with the loop once the run is known
  }
  let times: number[] = [];
  async function controls() {
    const stations = await cachedJson<{ id: string; name: string }[]>('raob/stations').catch(() => []);
    const src = select([['obs', 'Observed (RAOB)'], ...SND_MODELS.map(m => [m, m] as [string, string])], st.station ? 'obs' : st.model!, v => {
      st.ref = undefined; st.fcst = 0; if (v === 'obs') { st.station = stations.find(s => s.name === 'KOUN')?.id ?? stations[0]?.id; } else { st.station = undefined; st.model = v; st.lat ??= data?.lat ?? 35.2; st.lon ??= data?.lon ?? -97.4; } void load();
    });
    const fol = h('input', { type: 'checkbox', checked: st.follow, onchange: () => { st.follow = fol.checked; if (st.follow && lastValid) me.sync(lastValid); } });
    const ho = h('input', { type: 'checkbox', checked: hodoOn, onchange: () => { hodoOn = ho.checked; localStorage.setItem('skewtHodo', hodoOn ? '1' : '0'); draw(); } });
    ctl.replaceChildren(field('Source', src), h('label', { class: 'field', title: 'Match the main display frame time. Left/Right arrows step the sounding when this window has focus.' }, fol, 'Follow loop'),
      ...(st.station ? [field('Station', select([...stations].sort((a, b) => a.name.localeCompare(b.name)).map(s => [s.id, s.name] as [string, string]), st.station, v => { st.station = v; st.ref = undefined; void load(); })), field('Time', select(times.map(t => [String(t), zlabel(t)] as [string, string]), String(st.ref), v => { st.ref = +v; void load(); }))]
        : [field('Forecast hour', select((data?.fcsts ?? [st.fcst ?? 0]).map(f => [String(f), `F${String(f / 3600).padStart(3, '0')}`] as [string, string]), String(st.fcst ?? 0), v => { st.fcst = +v; st.ref = data?.ref; void load(); })), h('button', { onclick: () => { msg.textContent = 'Click a point on the map'; pick((lo, la) => { st.lat = la; st.lon = lo; void load(); }); } }, 'Pick point on map')]),
      h('label', { class: 'field', title: 'Show the hodograph over the Skew-T' }, ho, 'Hodograph'),
      h('button', { class: showView ? 'on' : '', title: 'Chart view: temperature range and pressure (height) range', onclick: () => { showView = !showView; void controls(); } }, 'Chart...'),
      ...(prefs.plotZoom ? [h('button', { class: prefs.dragBox ? 'on' : '', title: 'Box zoom: drag a box on the chart to zoom to it. Off: dragging pans. Shift-drag does the other one; the wheel always zooms.', onclick: () => { prefs.dragBox = !prefs.dragBox; } }, '⬚ Box zoom')] : []),
      ...(zv ? [h('button', { title: 'Back to the full chart (or double-click the chart)', onclick: () => setZoom(null) }, 'Reset zoom')] : []),
      ...(showView ? [viewPanel()] : []));
  }
  /** Temperature and height range of the chart; kept for later soundings. */
  function viewPanel() {
    const set = (k: keyof View, v: number) => { view = checkView({ ...view, [k]: v }); zv = null; localStorage.setItem('skewtView', JSON.stringify(view)); draw(); void controls(); };
    const num = (k: 'tmin' | 'tmax', title: string) => h('input', { type: 'number', step: '5', value: String(view[k]), style: 'width:4.5em', title, onchange: (e: Event) => { const v = +(e.target as HTMLInputElement).value; if (Number.isFinite(v)) set(k, v); } });
    const tops = [50, 70, 100, 150, 200, 250, 300, 400, 500, 600, 700, 850].filter(p => p <= view.pb - 150), bots = [1100, 1050, 1000, 950, 900, 850, 800, 700, 600, 500].filter(p => p >= view.pt + 150);
    const lab = (p: number) => `${p} mb (~${stdKm(p) < 0 ? 0 : stdKm(p).toFixed(1)} km / ${(stdKm(p) * 3.28084).toFixed(0)} kft)`;
    return h('div', { class: 'sndview' },
      field('Min T °C', num('tmin', 'Temperature at the left of the bottom edge')), field('Max T °C', num('tmax', 'Temperature at the right of the bottom edge')),
      field('Top', select(tops.map(p => [String(p), lab(p)] as [string, string]), String(view.pt), v => set('pt', +v))),
      field('Bottom', select(bots.map(p => [String(p), `${p} mb`] as [string, string]), String(view.pb), v => set('pb', +v))),
      h('button', { title: `Back to ${VIEW_DEFAULT.tmin} to ${VIEW_DEFAULT.tmax}°C, ${VIEW_DEFAULT.pb} to ${VIEW_DEFAULT.pt} mb`, onclick: () => { view = { ...VIEW_DEFAULT }; zv = null; localStorage.removeItem('skewtView'); draw(); void controls(); } }, 'Default view'));
  }
  function draw() {
    const W = cv.parentElement!.clientWidth, H = cv.parentElement!.clientHeight, d = devicePixelRatio || 1; if (W < 50) return; cv.width = W * d; cv.height = H * d; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    const c = cv.getContext('2d')!; c.scale(d, d); c.fillStyle = '#000'; c.fillRect(0, 0, W, H); msg.textContent = busy ? 'Loading sounding from EDEX...' : err ? `Could not load: ${err}` : '';
    if (!data) { tbl.replaceChildren(); return; }
    const { pt: PT, pb: PB, tmin: TMIN, tmax: TMAX } = cur(), L = data.levels, A = analyze(L), hodo = Math.min(230, W * .34), x0 = 42, x1 = W - 34, y0 = 24, y1 = H - 24;
    const Y = (p: number) => y0 + (y1 - y0) * Math.log(p / PT) / Math.log(PB / PT), skew = (x1 - x0) * .62, X = (t: number, p: number) => x0 + (x1 - x0) * (t - TMIN) / (TMAX - TMIN) + skew * (1 - (Y(p) - y0) / (y1 - y0));
    geo = { x0, x1, y0, y1, skew, X, Y, P: (y: number) => PT * Math.exp((y - y0) / (y1 - y0) * Math.log(PB / PT)), T: (x: number, p: number) => TMIN + (x - x0 - skew * (1 - (Y(p) - y0) / (y1 - y0))) / (x1 - x0) * (TMAX - TMIN) };
    c.save(); c.beginPath(); c.rect(x0, y0, x1 - x0, y1 - y0); c.clip(); c.lineWidth = 1;
    const path = (pts: [number, number][], col: string, wd = 1, dash: number[] = []) => { c.beginPath(); pts.forEach(([t, p], i) => i ? c.lineTo(X(t, p), Y(p)) : c.moveTo(X(t, p), Y(p))); c.strokeStyle = col; c.lineWidth = wd; c.setLineDash(dash); c.stroke(); c.setLineDash([]); };
    // Line spacing tightens as the chart is zoomed in.
    const span = TMAX - TMIN, ti = span > 60 ? 10 : span > 25 ? 5 : span > 10 ? 2 : 1, dth = span > 60 ? 10 : span > 25 ? 5 : 2, dp = Math.max(1, Math.min(25, (PB - PT) / 40)), dm = PB - PT < 300 ? 5 : 25;
    for (let t = Math.floor((TMIN - 160) / ti) * ti; t <= TMAX; t += ti) path([[t, PB], [t, PT]], t === 0 ? '#3f7fff' : '#2c3a4a', t === 0 ? 1.4 : 1);
    for (let th = -60; th <= 250; th += dth) { const a: [number, number][] = []; for (let p = PB; p >= PT - dp; p -= dp) a.push([(th + 273.15) * Math.pow(p / 1000, .2854) - 273.15, p]); path(a, '#3d2a1c'); }
    for (let t0 = -10; t0 <= 36; t0 += span > 25 ? 4 : 2) { const a: [number, number][] = []; let t = t0; for (let p = 1000; p >= 200; p -= dm) { a.push([t, p]); t = moistStep(t, p, p - dm); } path(a, '#173f27'); }
    for (const w of [1, 2, 4, 7, 10, 16, 24]) path([[dewFromW(w / 1000, 1000), 1000], [dewFromW(w / 1000, 600), 600]], '#2d5a34', 1, [2, 4]);
    c.restore(); c.font = '11px system-ui'; c.textBaseline = 'middle';
    const isob = PB - PT > 400 ? [1050, 1000, 925, 850, 700, 600, 500, 400, 300, 250, 200, 150, 100, 70, 50, 30, 20, 10].filter(q => (q !== 600 || PB - PT < 700) && (q !== 1050 || PB > 1050))
      : (() => { const k = niceInterval(PB - PT, 10), a: number[] = []; for (let q = Math.ceil(PT / k) * k; q <= PB; q += k) a.push(q); return a; })();
    for (const p of isob.filter(q => q >= PT && q <= PB)) { c.strokeStyle = '#3a3a3a'; c.beginPath(); c.moveTo(x0, Y(p)); c.lineTo(x1, Y(p)); c.stroke(); c.fillStyle = '#ccc'; c.textAlign = 'right'; c.fillText(String(p), x0 - 5, Y(p)); }
    const tl = span > 120 ? 20 : ti; c.textAlign = 'center'; for (let t = Math.ceil(TMIN / tl) * tl; t <= TMAX; t += tl) { const x = X(t, PB); if (x >= x0 - 1 && x <= x1 + 1) c.fillText(String(t), x, y1 + 11); }
    c.save(); c.beginPath(); c.rect(x0, y0, x1 - x0, y1 - y0); c.clip();
    const PP: Parcel = A.mu.cape > A.ml.cape * 1.2 ? A.mu : A.ml;
    if (PP.cape > 0) { c.beginPath(); let on = false; for (const [p, t] of PP.trace) if (PP.lfc && PP.el && p <= PP.lfc && p >= PP.el) { on ? c.lineTo(X(t, p), Y(p)) : c.moveTo(X(t, p), Y(p)); on = true; } for (const l of [...L].reverse()) if (PP.lfc && PP.el && l.p <= PP.lfc && l.p >= PP.el) c.lineTo(X(l.t, l.p), Y(l.p)); c.closePath(); c.fillStyle = 'rgba(255,60,60,.22)'; c.fill(); }
    path(PP.trace.map(([p, t]) => [t, p]), '#e8e8e8', 1.3, [5, 4]);
    path(L.filter(l => l.td !== null).map(l => [l.td!, l.p]), '#00e000', 2.4); path(L.map(l => [l.t, l.p]), '#ff2b2b', 2.4); c.restore();
    for (const [n, p] of [['LCL', PP.lcl.p], ['LFC', PP.lfc], ['EL', PP.el]] as const) if (p && p >= PT && p <= PB) { c.strokeStyle = c.fillStyle = '#00e5e5'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(x1 - 62, Y(p)); c.lineTo(x1 - 38, Y(p)); c.stroke(); c.textAlign = 'right'; c.fillText(n, x1 - 66, Y(p)); }
    c.strokeStyle = '#fff'; c.lineWidth = 1.1; let ly = 1e9; for (const l of L) if (l.u !== null && l.v !== null && l.p >= PT && l.p <= PB && ly - Y(l.p) > 13) { ly = Y(l.p); barb(c, x1 + 12, ly, Math.atan2(-l.u, -l.v), Math.hypot(l.u, l.v), 22); }
    c.fillStyle = '#fff'; c.textAlign = 'left'; c.font = '600 13px system-ui'; c.fillText(`${data.title}  ${zlabel(data.ref)}${data.fcst ? `  F${String(data.fcst / 3600).padStart(3, '0')} valid ${zlabel(data.ref + data.fcst * 1000)}` : st.station ? '' : '  F000'}`, x0, 12);
    if (zv) { c.font = '11px system-ui'; c.textAlign = 'left'; const t = `Zoomed ${PB.toFixed(0)}-${PT.toFixed(0)} mb, ${TMIN.toFixed(0)} to ${TMAX.toFixed(0)}°C  (double-click to reset)`; c.fillStyle = 'rgba(0,0,0,.75)'; c.fillRect(x0 + 1, y1 - 19, c.measureText(t).width + 8, 17); c.fillStyle = '#ffd24a'; c.fillText(t, x0 + 5, y1 - 10); }
    if (hodoOn) drawHodo(c, L, A, x1 - hodo - 42, y0 + 4, hodo); table(A, L); hover();
  }
  let geo: SkewGeo & { X: (t: number, p: number) => number; Y: (p: number) => number; P: (y: number) => number; T: (x: number, p: number) => number } | null = null, mouse: [number, number] | null = null;
  const at = (e: MouseEvent): [number, number] => { const b = ov.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  const inside = ([x, y]: [number, number]) => !!geo && x >= geo.x0 && x <= geo.x1 && y >= geo.y0 && y <= geo.y1;
  // Wheel zooms about the cursor; dragging pans, or draws a zoom box with the Box zoom tool (shift swaps them); double-click resets.
  ov.addEventListener('wheel', e => {
    if (!prefs.plotZoom || !geo || !data) return; const m = at(e); if (!inside(m)) return; e.preventDefault();
    const p = geo.P(m[1]), t = geo.T(m[0], p); setZoom(zoomView(cur(), geo, t, p, m[0], m[1], Math.exp(-Math.max(-300, Math.min(300, e.deltaY)) * .0025)));
  }, { passive: false });
  // Touch: tap for the readout, two fingers pinch-zoom and pan, double tap resets the zoom.
  const tp = new Pinch(), taps = new Taps({ double: () => true, onTap: () => { }, onDouble: () => { if (zv) setZoom(null); } });
  const isTouch = (e: PointerEvent) => e.pointerType === 'touch' && prefs.touch;
  ov.onpointercancel = e => { tp.up(e.pointerId); taps.cancel(); drag = null; };
  ov.onpointerdown = e => {
    if (isTouch(e)) {
      const m0 = at(e); mouse = m0; tp.down(e.pointerId, m0); ov.setPointerCapture(e.pointerId);
      if (tp.n >= 2) { drag = null; taps.cancel(); hover(); return; } taps.down(m0, e.timeStamp); hover();
    }
    if (!prefs.plotZoom || !geo || !data || e.button !== 0) return; const m = at(e); if (!inside(m)) return; ov.setPointerCapture(e.pointerId);
    const p = geo.P(m[1]); drag = { mode: prefs.dragBox !== e.shiftKey ? 'box' : 'pan', x: m[0], y: m[1], t: geo.T(m[0], p), p, mx: m[0], my: m[1] };
  };
  ov.onpointerup = e => {
    if (tp.pts.has(e.pointerId)) { const two = tp.n >= 2; tp.up(e.pointerId); if (two) { drag = null; return; } taps.up(at(e), e.timeStamp); }
    const d = drag; drag = null; if (!d || !geo) { hover(); return; }
    if (d.mode === 'box' && Math.abs(d.mx - d.x) > 8 && Math.abs(d.my - d.y) > 8) {
      const g = geo, pt = g.P(Math.min(d.y, d.my)), pb = g.P(Math.max(d.y, d.my)), tmin = g.T(Math.min(d.x, d.mx), pb), tmax = g.T(Math.max(d.x, d.mx), pb);
      // Respect the smallest spans by zooming with zoomView about the box centre.
      const box: View = { pt, pb, tmin, tmax }, ok = Math.log(pb / pt) >= Math.log(1.04) && tmax - tmin >= 4;
      setZoom(ok ? box : zoomView(cur(), g, (tmin + tmax) / 2, Math.sqrt(pt * pb), (d.x + d.mx) / 2, (d.y + d.my) / 2, 1e6));
    } else hover();
  };
  ov.ondblclick = () => { if (zv) setZoom(null); };
  ov.onpointermove = e => {
    if (tp.pts.has(e.pointerId)) {
      if (tp.n >= 2) {
        const g = tp.move(e.pointerId, at(e)); if (!g || !geo || !prefs.plotZoom) return;
        // Keep the point that was under the fingers under them as they spread and move.
        const o: [number, number] = [g.mid[0] - g.dx, g.mid[1] - g.dy], p = geo.P(o[1]); setZoom(zoomView(cur(), geo, geo.T(o[0], p), p, g.mid[0], g.mid[1], g.f)); return;
      }
      tp.move(e.pointerId, at(e)); taps.move(at(e));
    }
    mouse = at(e); const d = drag;
    if (d && geo) { d.mx = mouse[0]; d.my = mouse[1]; if (d.mode === 'pan') { setZoom(zoomView(cur(), geo, d.t, d.p, d.mx, d.my, 1)); return; } }
    hover();
  };
  ov.onpointerleave = e => { if (isTouch(e)) return; mouse = null; hover(); };
  /** Sampling readout: T, Td, RH, wind and height at the cursor's pressure. */
  function hover() {
    const W = ov.parentElement!.clientWidth, H = ov.parentElement!.clientHeight, dpr = devicePixelRatio || 1; ov.width = W * dpr; ov.height = H * dpr; ov.style.width = W + 'px'; ov.style.height = H + 'px';
    ov.style.cursor = drag?.mode === 'pan' ? 'grabbing' : prefs.plotZoom && !prefs.dragBox ? 'grab' : 'crosshair';
    const c = ov.getContext('2d')!; c.scale(dpr, dpr); if (!mouse || !data || !geo) return; const [mx, my] = mouse, g = geo, L = data.levels;
    if (drag?.mode === 'box') { c.fillStyle = 'rgba(255,210,74,.12)'; c.strokeStyle = '#ffd24a'; c.lineWidth = 1; c.setLineDash([4, 3]); c.fillRect(drag.x, drag.y, drag.mx - drag.x, drag.my - drag.y); c.strokeRect(drag.x + .5, drag.y + .5, drag.mx - drag.x, drag.my - drag.y); c.setLineDash([]); }
    if (mx < g.x0 || mx > g.x1 || my < g.y0 || my > g.y1) return;
    const p = g.P(my), sfc = L[0].p; c.strokeStyle = 'rgba(255,255,255,.55)'; c.lineWidth = 1; c.setLineDash([4, 3]); c.beginPath(); c.moveTo(g.x0, my); c.lineTo(g.x1, my); c.stroke(); c.setLineDash([]);
    const lines: [string, string][] = [[`${p.toFixed(0)} mb`, '#fff']], cur = g.T(mx, p); let wind: [number, number] | null = null;
    if (p > sfc) lines.push(['below ground', '#aaa']);
    else {
      const t = atP(L, 't', p), td = atP(L, 'td', p), u = atP(L, 'u', p), v = atP(L, 'v', p), z = atP(L, 'z', p), F = (x: number) => (x * 1.8 + 32).toFixed(0);
      if (z !== null) lines.push([`${Math.round(z - L[0].z)} m AGL  (${((z - L[0].z) * 3.28084 / 1000).toFixed(1)} kft)`, '#ccc']);
      if (t !== null) lines.push([`T  ${t.toFixed(1)}°C  ${F(t)}°F`, '#ff5050']);
      if (td !== null) lines.push([`Td ${td.toFixed(1)}°C  ${F(td)}°F`, '#40e040']);
      if (t !== null && td !== null) { const es = (x: number) => 6.112 * Math.exp(17.67 * x / (x + 243.5)); lines.push([`RH ${Math.min(100, 100 * es(td) / es(t)).toFixed(0)}%`, '#ccc']); }
      if (u !== null && v !== null) { wind = [Math.atan2(-u, -v), Math.hypot(u, v)]; lines.push([`Wind ${String(Math.round(((wind[0] * 180 / Math.PI) + 360) % 360)).padStart(3, '0')}° ${wind[1].toFixed(0)} kt`, '#fff']); }
      for (const [val, col] of [[t, '#ff5050'], [td, '#40e040']] as const) if (val !== null) { c.fillStyle = col; c.strokeStyle = '#000'; c.beginPath(); c.arc(g.X(val, p), my, 4.5, 0, 7); c.fill(); c.stroke(); }
    }
    lines.push([`Cursor ${cur.toFixed(1)}°C`, '#9ab']);
    c.font = '12px "JetBrains Mono", Menlo, monospace'; c.textBaseline = 'middle'; c.textAlign = 'left';
    const bw = Math.max(...lines.map(l => c.measureText(l[0]).width)) + (wind ? 46 : 14), bh = lines.length * 16 + 8, bx = Math.max(2, Math.min(W - bw - 2, mx + bw + 18 > g.x1 ? mx - bw - 14 : mx + 14)), by = Math.max(g.y0, Math.min(my + 10, g.y1 - bh));
    c.fillStyle = 'rgba(0,0,0,.86)'; c.fillRect(bx, by, bw, bh); c.strokeStyle = '#666'; c.strokeRect(bx + .5, by + .5, bw, bh);
    lines.forEach(([s, col], i) => { c.fillStyle = col; c.fillText(s, bx + 7, by + 12 + i * 16); });
    if (wind) { c.strokeStyle = '#fff'; c.lineWidth = 1.3; barb(c, bx + bw - 18, by + bh / 2 + 6, wind[0], wind[1], 22); }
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
