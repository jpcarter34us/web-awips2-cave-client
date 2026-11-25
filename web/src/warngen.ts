import { cachedJson, type Feature } from './api.ts';
import { dest, distAz, type XY } from './proj.ts';
import { pip } from './geom.ts';
import { p2, type Scene } from './resources.ts';
import type { Display } from './display.ts';
import { h, win, select, field } from './ui.ts';

// Practice only: text is built locally and nothing here can transmit a product.
const TYPES: Record<string, { name: string; ps: string; wmo: string; mins: number[]; def: number; color: string }> = {
  SVR: { name: 'Severe Thunderstorm Warning', ps: 'SV.W', wmo: 'WUUS5', mins: [30, 45, 60], def: 45, color: '#ffff00' },
  TOR: { name: 'Tornado Warning', ps: 'TO.W', wmo: 'WFUS5', mins: [15, 30, 45], def: 30, color: '#ff0000' },
  FFW: { name: 'Flash Flood Warning', ps: 'FF.W', wmo: 'WGUS5', mins: [60, 120, 180, 240, 360], def: 180, color: '#00ff00' },
  SQW: { name: 'Snow Squall Warning', ps: 'SQ.W', wmo: 'WWUS5', mins: [30, 45, 60], def: 45, color: '#c71585' },
};
const DIRS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
export const compass = (az: number) => DIRS[Math.round(((az % 360) + 360) % 360 / 45) % 8];
export interface Track { lon: number; lat: number; t: number }
/** Storm motion [toward deg, kt] from two positions, or null when they share a time. */
export function motion(a: Track, b: Track): XY | null {
  const [s, e] = a.t <= b.t ? [a, b] : [b, a], dt = (e.t - s.t) / 3600e3; if (dt <= 0) return null;
  const [d, az] = distAz(s.lon, s.lat, e.lon, e.lat); return [az, d / 1852 / dt];
}
export function trackPolygon(p: Track, toward: number, kt: number, mins: number): number[][] {
  const L = Math.max(8000, kt * 1852 * mins / 60), back = 9000, w0 = 8000, w1 = w0 + L * .26, s = dest(p.lon, p.lat, toward + 180, back), e = dest(p.lon, p.lat, toward, L + 4000);
  return [dest(...s, toward - 90, w0), dest(...e, toward - 90, w1), dest(...e, toward + 90, w1), dest(...s, toward + 90, w0)];
}
export function overlaps(f: Feature, poly: number[][]): boolean {
  const rings = f.r; if (poly.some(p => rings.some(r => pip(p[0], p[1], r)))) return true;
  if (rings.some(r => r.some(p => pip(p[0], p[1], poly)))) return true;
  const x = (a: number[], b: number[], c: number[], d: number[]) => { const o = (p: number[], q: number[], r: number[]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]); return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0; };
  return poly.some((a, i) => { const b = poly[(i + 1) % poly.length]; return rings.some(r => r.some((c, k) => k + 1 < r.length && x(a, b, c, r[k + 1]))); });
}
const tz: Record<string, [string, string]> = { E: ['America/New_York', 'E'], C: ['America/Chicago', 'C'], M: ['America/Denver', 'M'], m: ['America/Phoenix', 'M'], P: ['America/Los_Angeles', 'P'], A: ['America/Anchorage', 'AK'], H: ['Pacific/Honolulu', 'H'] };
const local = (ms: number, z: string, opt: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: z, ...opt }).format(ms);
const clock = (ms: number, z: string) => local(ms, z, { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).toUpperCase().replace(':', '');
export function openWarnGen(d: Display) {
  const { win: w, fresh } = win('warngen', 'WarnGen (PRACTICE)', 470, 640, () => { d.tool = null; d.el.classList.remove('tooling'); d.redraw(); }); if (!fresh) return; w.el.style.left = Math.max(8, innerWidth - w.el.offsetWidth - 10) + 'px'; w.el.style.top = '66px';
  let type = 'SVR', mins = 45, poly: number[][] = [], wind = '60 mph', hail = '1.00 inch', moved = false, warn = '';
  const [cl, cb] = d.llAt(d.el.clientWidth / 2, d.el.clientHeight / 2); const t0 = Date.now(), now = () => d.frames[d.idx]?.valid ?? t0;
  const tracks = new Map<number, Track>(); let cur: Track = { lon: cl, lat: cb, t: now() }; tracks.set(cur.t, cur); let mot: XY = [60, 30];
  const rebuild = () => { poly = trackPolygon(here(), mot[0], mot[1], mins); d.redraw(); status(); };
  const here = (): Track => { const t = now(), x = tracks.get(t); if (x) return x; const dt = (t - cur.t) / 3600e3, [lo, la] = dest(cur.lon, cur.lat, dt >= 0 ? mot[0] : mot[0] + 180, Math.abs(dt) * mot[1] * 1852); return { lon: lo, lat: la, t }; };
  let lastT = now(), grab: null | { k: 'storm' } | { k: 'vtx'; i: number } | { k: 'poly'; ll: XY } = null;
  d.el.classList.add('tooling');
  d.tool = {
    draw(s: Scene) {
      if (!moved && now() !== lastT) { lastT = now(); poly = trackPolygon(here(), mot[0], mot[1], mins); }
      const c = s.ctx, col = TYPES[type].color, P = poly.map(p => s.toPx(p[0], p[1])); c.lineWidth = 3; c.strokeStyle = '#000'; const outline = () => { c.beginPath(); P.forEach((p, i) => i ? c.lineTo(...p) : c.moveTo(...p)); c.closePath(); c.stroke(); };
      c.lineWidth = 5; outline(); c.lineWidth = 2.5; c.strokeStyle = col; outline(); c.fillStyle = col; for (const p of P) { c.beginPath(); c.arc(p[0], p[1], 5, 0, 7); c.fill(); c.lineWidth = 1; c.strokeStyle = '#000'; c.stroke(); }
      const o = here(), a = s.toPx(o.lon, o.lat); c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.setLineDash([5, 4]); c.beginPath(); c.moveTo(...a); const e = dest(o.lon, o.lat, mot[0], mot[1] * 1852 * mins / 60); c.lineTo(...s.toPx(...e)); c.stroke(); c.setLineDash([]);
      for (let m = 15; m <= mins; m += 15) { const q = s.toPx(...dest(o.lon, o.lat, mot[0], mot[1] * 1852 * m / 60)); c.beginPath(); c.arc(q[0], q[1], 2.5, 0, 7); c.fillStyle = '#fff'; c.fill(); }
      c.beginPath(); c.arc(a[0], a[1], 8, 0, 7); c.moveTo(a[0] - 12, a[1]); c.lineTo(a[0] + 12, a[1]); c.moveTo(a[0], a[1] - 12); c.lineTo(a[0], a[1] + 12); c.stroke();
      c.fillStyle = '#fff'; c.font = '600 12px system-ui'; c.textAlign = 'left'; c.textBaseline = 'alphabetic'; if (tracks.size < 2) c.fillText('Drag me to the storm, step back a frame, drag again', a[0] + 16, a[1] - 8);
    },
    down(e, ll, px) {
      const r = d.el, toPx = (p: number[]): XY => { const q = d.proj.fwd(p[0], p[1]); const W = d.panels === 1 ? r.clientWidth : r.clientWidth / 2, H = d.panels === 4 ? r.clientHeight / 2 : r.clientHeight; const pi = d.panelAt(...px); return [(pi % 2) * W + W / 2 + (q[0] - d.cx) / d.mpp, Math.floor(pi / 2) * H + H / 2 - (q[1] - d.cy) / d.mpp]; };
      const near = (p: number[], t: number) => { const q = toPx(p); return Math.hypot(q[0] - px[0], q[1] - px[1]) < t; }, o = here();
      if (near([o.lon, o.lat], 14)) { grab = { k: 'storm' }; return true; }
      const i = poly.findIndex(p => near(p, 10)); if (i >= 0) { if (e.altKey && poly.length > 3) { poly.splice(i, 1); moved = true; status(); return true; } grab = { k: 'vtx', i }; return true; }
      if (pip(ll[0], ll[1], poly)) { grab = { k: 'poly', ll }; return true; } return false;
    },
    move(_e, ll) {
      if (!grab || !Number.isFinite(ll[0])) return;
      if (grab.k === 'storm') { const t: Track = { lon: ll[0], lat: ll[1], t: now() }; tracks.set(t.t, t); cur = t; const o = [...tracks.values()].filter(x => x.t !== t.t).sort((a, b) => Math.abs(b.t - t.t) - Math.abs(a.t - t.t))[0], m = o && motion(o, t); if (m) mot = [m[0], Math.min(120, m[1])]; if (!moved) poly = trackPolygon(here(), mot[0], mot[1], mins); }
      else if (grab.k === 'vtx') { poly[grab.i] = [...ll]; moved = true; }
      else { const dx = ll[0] - grab.ll[0], dy = ll[1] - grab.ll[1]; poly = poly.map(p => [p[0] + dx, p[1] + dy]); grab.ll = ll; moved = true; }
      status(); d.redraw();
    },
    up() { grab = null; },
  };
  const info = h('div', { class: 'wginfo' }), ta = h('textarea', { class: 'wgtext', spellcheck: false, 'aria-label': 'Practice product text' }), opts = h('div', { class: 'wgopts' });
  const status = () => { info.textContent = `Motion: from ${compass(mot[0] + 180)} (${Math.round((mot[0] + 180) % 360)}°) at ${mot[1].toFixed(0)} kt.  Track points: ${tracks.size}.  ${warn}`; };
  const form = () => {
    const T = TYPES[type];
    opts.replaceChildren(field('Product', select(Object.entries(TYPES).map(([k, v]) => [k, v.name] as [string, string]), type, v => { type = v; mins = TYPES[v].def; moved = false; form(); rebuild(); })),
      field('Duration', select(T.mins.map(m => [String(m), `${m} min`] as [string, string]), String(mins), v => { mins = +v; if (!moved) rebuild(); d.redraw(); })),
      ...(type === 'SVR' || type === 'TOR' ? [field('Hail', select(['None', '1.00 inch', '1.25 inches', '1.50 inches', '1.75 inches', '2.00 inches', '2.75 inches'], hail, v => { hail = v; }))] : []),
      ...(type === 'SVR' ? [field('Wind', select(['None', '60 mph', '70 mph', '80 mph', '90 mph'], wind, v => { wind = v; }))] : []));
  };
  async function create() {
    ta.value = 'Finding counties and cities...'; let counties: Feature[], cities: Feature[];
    try { [counties, cities] = await Promise.all([cachedJson<Feature[]>('maps/county'), cachedJson<Feature[]>('maps/city')]); } catch (e) { ta.value = `Could not load map data: ${(e as Error).message}`; return; }
    const hit = counties.filter(f => overlaps(f, poly)); if (!hit.length) { warn = 'Polygon covers no counties.'; status(); ta.value = ''; return; } warn = '';
    const o = here(), T = TYPES[type], office = (hit.map(f => f.p.cwa).filter(Boolean).sort((a, b) => hit.filter(f => f.p.cwa === b).length - hit.filter(f => f.p.cwa === a).length)[0] ?? 'XXX').slice(0, 3), mine = hit.filter(f => (f.p.cwa ?? '').slice(0, 3) === office), use = mine.length ? mine : hit;
    const iss = Math.floor(Date.now() / 60000) * 60000, exp = Math.ceil((iss + mins * 60000) / 300000) * 300000, z = tz[(use[0].p.time_zone ?? 'C')[0]] ?? tz.C, ZN = z[0];
    const Z = (ms: number) => { const x = new Date(ms); return `${p2(x.getUTCFullYear() % 100)}${p2(x.getUTCMonth() + 1)}${p2(x.getUTCDate())}T${p2(x.getUTCHours())}${p2(x.getUTCMinutes())}Z`; }, dhm = (ms: number) => { const x = new Date(ms); return `${p2(x.getUTCDate())}${p2(x.getUTCHours())}${p2(x.getUTCMinutes())}`; };
    const ugc = [...new Set(use.map(f => `${f.p.state}C${(f.p.fips ?? '').slice(-3)}`))].sort(), big = cities.filter(c => +(c.p.population || 0) > 200), mph = Math.round(mot[1] * 1.15078 / 5) * 5;
    const near = [...big].map(c => ({ c, r: distAz(c.r[0][0][0], c.r[0][0][1], o.lon, o.lat) })).sort((a, b) => a.r[0] - b.r[0])[0], mi = near ? Math.round(near.r[0] / 1609.34) : 0;
    const inside = big.filter(c => pip(c.r[0][0][0], c.r[0][0][1], poly)), imp = inside.map(c => { const [x, az] = distAz(o.lon, o.lat, ...c.r[0][0] as XY), a = (az - mot[0]) * Math.PI / 180; return { c, along: x * Math.cos(a), off: Math.abs(x * Math.sin(a)) }; });
    const path = imp.filter(x => x.along > 0 && x.off < 9000 && mot[1] > 3).map(x => ({ ...x, eta: iss + x.along / (mot[1] * 1852) * 3600e3 })).filter(x => x.eta < exp).sort((a, b) => +(b.c.p.population) - +(a.c.p.population)).slice(0, 8).sort((a, b) => a.eta - b.eta);
    const other = inside.filter(c => !path.some(x => x.c === c)).sort((a, b) => +b.p.population - +a.p.population).slice(0, 10).map(c => c.p.name), haz = [type === 'TOR' ? 'Tornado' : '', type === 'SVR' && wind !== 'None' ? `${wind} wind gusts` : '', (type === 'SVR' || type === 'TOR') && hail !== 'None' ? `${hail.replace(/ inch.*/, '')} inch hail` : '', type === 'FFW' ? 'Flash flooding from heavy rain' : '', type === 'SQW' ? 'Heavy snow and blowing snow' : ''].filter(Boolean).join(' and ');
    const wrap = (s: string, n = 66) => s.split(' ').reduce<string[]>((a, x) => { if ((a[a.length - 1] + ' ' + x).length > n) a.push(x); else a[a.length - 1] = (a[a.length - 1] + ' ' + x).trim(); return a; }, ['']).join('\n');
    const latlon = poly.map(p => `${Math.round(Math.abs(p[1]) * 100)} ${Math.round(Math.abs(p[0]) * 100)}`), BAN = 'THIS IS A PRACTICE PRODUCT. DO NOT TAKE ACTION.';
    const what = { SVR: 'a severe thunderstorm was located', TOR: 'a severe thunderstorm capable of producing a tornado was located', FFW: 'heavy rain was falling', SQW: 'a dangerous snow squall was located' }[type];
    ta.value = ['TEST...' + BAN.slice(0, -1) + '...TEST', '', `${T.wmo}X K${office} ${dhm(iss)}`, `${type}${office}`, wrap(`${ugc.join('-')}-${dhm(exp)}-`), `/T.NEW.K${office}.${T.ps}.0000.${Z(iss)}-${Z(exp)}/`, '', 'BULLETIN - EAS ACTIVATION NOT REQUESTED', `TEST...${T.name}...TEST`, `Practice forecaster, ${office} area (not an official NWS product)`,
      `${clock(iss, ZN)} ${local(iss, ZN, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).replace(/,/g, '')}`, '', BAN, '', `* TEST ${T.name} for...`, ...use.map(f => `  ${f.p.countyname} ${f.p.state === 'LA' ? 'Parish' : f.p.state === 'AK' ? 'Borough' : 'County'} in ${f.p.state}...`), '', `* Until ${clock(exp, ZN)}.`, '',
      wrap(`* At ${clock(iss, ZN)}, ${what} ${mi < 1 ? 'over' : `${mi} miles ${compass(near.r[1])} of`} ${near?.c.p.name ?? 'the area'}${type === 'FFW' ? '.' : mph < 5 ? ', nearly stationary.' : `, moving ${compass(mot[0])} at ${mph} mph.`}`), '', `  HAZARD...${haz || 'See discussion'}.`, '', '  SOURCE...Radar indicated (practice).', '',
      ...(path.length ? ['* This storm will be near...', ...path.map(x => `  ${x.c.p.name} around ${clock(Math.round(x.eta / 300000) * 300000, ZN)}.`), ''] : []), ...(other.length ? [wrap(`* Other locations in this practice polygon include ${other.join(', ')}.`), ''] : []), BAN, '', '&&', '', `LAT...LON ${wrap(latlon.join(' '), 56).replace(/\n/g, '\n      ')}`,
      ...(type === 'FFW' ? [] : [`TIME...MOT...LOC ${p2(new Date(iss).getUTCHours())}${p2(new Date(iss).getUTCMinutes())}Z ${String(Math.round((mot[0] + 180) % 360)).padStart(3, '0')}DEG ${Math.round(mot[1])}KT ${Math.round(o.lat * 100)} ${Math.round(Math.abs(o.lon) * 100)}`]), '', '$$', '', 'TEST...PRACTICE...TEST'].join('\n'); status();
  }
  w.body.replaceChildren(h('div', { class: 'wgbanner' }, 'PRACTICE MODE. Nothing created here is transmitted.'), opts, h('div', { class: 'btns' }, h('button', { onclick: () => { moved = false; rebuild(); } }, 'Reset polygon'), h('button', { onclick: () => { tracks.clear(); const [lo, la] = d.llAt(d.el.clientWidth / 2, d.el.clientHeight / 2); cur = { lon: lo, lat: la, t: now() }; tracks.set(cur.t, cur); mot = [60, 30]; moved = false; rebuild(); } }, 'Restart track'), h('button', { class: 'primary', onclick: () => void create() }, 'Create text')), info,
    h('div', { class: 'hint' }, 'Drag the storm marker, polygon or vertices. Alt-click a vertex removes it.'), ta, h('div', { class: 'btns' }, h('button', { onclick: () => void navigator.clipboard?.writeText(ta.value) }, 'Copy text')));
  form(); rebuild();
}
