import { cachedJson, json, net, q, type Warn } from './api.ts';
import { Display, SCALES, localScale, type Scale } from './display.ts';
import { GridBarbs, GridContour, GridImage, LOAD_MODES, MAP_STYLES, MapRes, Metar, RadarRes, RangeRings, Resource, Satellite, Warnings, zlabel, type GridSpec, type LoadMode } from './resources.ts';
import { COLORS, PHEN, RADAR, cmapNames, loadColormaps } from './style.ts';
import { closeMenus, field, h, menu, range, select, win, type Item } from './ui.ts';
import { SND_MODELS, openSounding } from './sounding.ts';
import { openWarnGen } from './warngen.ts';

// ------------------------------------------------------------ product specs (also what procedures save)
type Spec = { t: 'img'; g: GridSpec } | { t: 'con'; g: GridSpec } | { t: 'barb'; g: GridSpec } | { t: 'sat'; sector: string; param: string; label: string } | { t: 'radar'; icao: string; code: number; tilt: number } | { t: 'metar' } | { t: 'warn'; f: 'short' | 'all' } | { t: 'map'; table: string };
const specs = new WeakMap<Resource, Spec>();
function make(s: Spec): Resource {
  const r = s.t === 'img' ? new GridImage(s.g) : s.t === 'con' ? new GridContour(s.g) : s.t === 'barb' ? new GridBarbs(s.g) : s.t === 'sat' ? new Satellite(s.sector, s.param, s.label)
    : s.t === 'radar' ? new RadarRes(s.icao, s.code, s.tilt) : s.t === 'metar' ? new Metar() : s.t === 'warn' ? new Warnings(s.f) : new MapRes(s.table);
  specs.set(r, s); return r;
}
interface Site { id: string; name: string; lat: number; lon: number }
let main: Display, sides: Display[] = [], sites: Site[] = [], models: string[] = [], radar = localStorage.getItem('radar') || 'ktlx', pickCb: ((lo: number, la: number) => void) | null = null;
const load = (...s: Spec[]) => { for (const x of s) void main.add(make(x)); };
const app = document.getElementById('app')!, bar = h('div', { class: 'menubar', role: 'menubar' }), tool = h('div', { class: 'toolbar' }), work = h('div', { class: 'work' }), sideEl = h('div', { class: 'sides' }), mainSlot = h('div', { class: 'slot' }), stat = h('div', { class: 'status' });
work.append(sideEl, mainSlot); app.append(bar, tool, work, stat);
const sConn = h('span'), sMsg = h('span', { class: 'grow' }), sLoad = h('span', { class: 'mono' }), sLL = h('span', { class: 'mono' }), sClock = h('span', { class: 'mono' }); stat.append(sConn, sMsg, sLoad, sLL, sClock);
let toastT = 0; function toast(t: string) { sMsg.textContent = t; document.querySelector('.toast')?.remove(); const e = h('div', { class: 'toast', role: 'status' }, t); document.body.append(e); clearTimeout(toastT); toastT = window.setTimeout(() => e.remove(), 6000); }

// ------------------------------------------------------------ menus
const G = (model: string, label: string, params: string[], levels: string[]): GridSpec => ({ model, label, params, levels });
const mbs = ['1000', '925', '850', '700', '500', '300', '250', '200'];
function modelMenu(m: string): Item[] {
  const lv = (p: string) => `${p}.0MB`;
  const c = (l: string, ps: string[], ls: string[]): Spec => ({ t: 'con', g: G(m, l, ps, ls) }), i = (l: string, ps: string[], ls: string[]): Spec => ({ t: 'img', g: G(m, l, ps, ls) }), b = (l: string, ls: string[]): Spec => ({ t: 'barb', g: G(m, l, ['Wind'], ls) });
  const it = (label: string, ...s: Spec[]): Item => ({ label, run: () => load(...s) }), ht = (p: string) => c(`${p}mb Height`, ['GH'], [lv(p)]), wd = (p: string) => b(`${p}mb Wind (kt)`, [lv(p)]);
  const S = ['0.0SFC'], F2 = ['2.0FHAG'], F10 = ['10.0FHAG'];
  return [
    { label: 'Composites', sub: [
      it('500mb Height and Vorticity', i('500mb Vorticity', ['AV'], [lv('500')]), ht('500'), wd('500')), it('250mb Height and Isotachs', i('250mb Wind Speed', ['wSp'], [lv('250')]), ht('250'), wd('250')),
      it('850mb Height, Temp and Wind', i('850mb Temp', ['T'], [lv('850')]), ht('850'), wd('850')), it('700mb Height, RH and Wind', i('700mb RH', ['RH'], [lv('700')]), ht('700'), wd('700')),
      it('MSLP, 2m Temp and Wind', i('2m Temp', ['T'], F2), c('MSL Pressure', ['PMSL', 'EMSP', 'MMSP'], ['0.0MSL']), b('10m Wind (kt)', F10))] },
    null,
    { label: 'Upper Air', sub: mbs.map(p => ({ label: `${p} mb`, sub: [it('Height', ht(p)), it('Temperature', c(`${p}mb Temp`, ['T'], [lv(p)])), it('Temperature Image', i(`${p}mb Temp`, ['T'], [lv(p)])), it('Wind Barbs', wd(p)), it('Wind Speed Image', i(`${p}mb Wind Speed`, ['wSp'], [lv(p)])), it('RH Image', i(`${p}mb RH`, ['RH'], [lv(p)])), it('Dewpoint', c(`${p}mb Dewpoint`, ['DpT'], [lv(p)])), it('Vorticity Image', i(`${p}mb Vorticity`, ['AV'], [lv(p)]))] })) },
    { label: 'Surface', sub: [it('MSL Pressure', c('MSL Pressure', ['PMSL', 'EMSP', 'MMSP'], ['0.0MSL'])), it('2m Temperature', i('2m Temp', ['T'], F2)), it('2m Temperature Contours', c('2m Temp', ['T'], F2)), it('2m Dewpoint', i('2m Dewpoint', ['DpT'], F2)), it('2m RH', i('2m RH', ['RH'], F2)), it('10m Wind', b('10m Wind (kt)', ['10.0FHAG', '0.0FHAG'])), it('Wind Gust', i('Wind Gust', ['WGS'], ['0.0SFC', '10.0FHAG'])), it('Visibility', i('Visibility', ['Vis'], S))] },
    { label: 'Precip and Moisture', sub: [it('1hr Precip', i('1hr Precip', ['TP1hr'], S)), it('3hr Precip', i('3hr Precip', ['TP3hr'], S)), it('6hr Precip', i('6hr Precip', ['TP6hr'], S)), it('Run Total Precip', i('Run Total Precip', ['TPrun'], S)), it('Precipitable Water', i('Precipitable Water', ['PW'], ['0.0EA']))] },
    { label: 'Convection', sub: [it('Composite Reflectivity', i('Composite Refl', ['CXR', 'REFC'], ['0.0EA'])), it('Surface CAPE', i('Surface CAPE', ['CAPE'], S)), it('Surface CIN', i('Surface CIN', ['CIn'], S))] },
    null, { label: 'Sounding at point...', run: () => { toast('Click a point on the map for the sounding'); pickPoint((lo, la) => openSounding({ model: m, lat: la, lon: lo }, pickPoint)); }, off: !SND_MODELS.includes(m) },
  ];
}
const MODELS: [string, string][] = [['GFS20', 'GFS (20 km)'], ['GFS1p0', 'GFS Global (1°)'], ['AIGFS', 'AIGFS'], ['RAP13', 'RAP (13 km)'], ['HRRR', 'HRRR'], ['RRFS-NA', 'RRFS North America'], ['RTMA', 'RTMA']];
const mrms = (model: string, param: string, label: string): Item => ({ label, run: () => load({ t: 'img', g: G(model, label, [param], []) }) });
function radarMenu(id: string): Item[] {
  const p = (code: number, tilt = .5): Item => ({ label: `${RADAR[code].name}`, run: () => load({ t: 'radar', icao: id, code, tilt: RADAR[code].tilts ? tilt : 0 }) });
  const tilt = (t: number): Item => ({ label: `${t}`, sub: [p(153, t), p(154, t), p(56, t), p(159, t), p(161, t), p(163, t), p(165, t)] });
  return [{ label: 'Z + V (0.5)', run: () => { main.setPanels(2); main.loadPanel = 0; load({ t: 'radar', icao: id, code: 153, tilt: .5 }); main.loadPanel = 1; load({ t: 'radar', icao: id, code: 154, tilt: .5 }); main.loadPanel = -1; } },
    { label: 'Four Panel: Z, V, ZDR, CC (0.5)', run: () => { main.setPanels(4); [153, 154, 159, 161].forEach((c, i) => { main.loadPanel = i; load({ t: 'radar', icao: id, code: c, tilt: .5 }); }); main.loadPanel = -1; } }, null,
    p(153), p(154), p(56), p(159), p(161), p(163), p(165), null, { label: 'Other elevations', sub: [.9, 1.5, 1.8, 2.4, 3.4].map(tilt) }, { label: 'Derived', sub: [p(37), p(134), p(135), p(177)] }, null,
    { label: 'Range Rings', run: () => { const s = sites.find(x => x.id === id); if (s) void main.add(new RangeRings(s.lon, s.lat)); } }, { label: `Center on ${id.toUpperCase()}`, run: () => goRadar(id) }];
}
function goRadar(id: string) { radar = id; localStorage.setItem('radar', id); const s = sites.find(x => x.id === id); if (s) main.setScale(localScale(`WFO (${id.toUpperCase()})`, s.lon, s.lat)); buildBars(); }
const SATCH: [string, string][] = [['CH-13-10.35um', 'IR Window (10.35µ)'], ['CH-02-0.64um', 'Red Visible (0.64µ)'], ['CH-01-0.47um', 'Blue Visible (0.47µ)'], ['CH-03-0.87um', 'Veggie (0.87µ)'], ['CH-07-3.90um', 'Shortwave IR (3.9µ)'], ['CH-08-6.19um', 'Upper Water Vapor (6.19µ)'], ['CH-09-6.95um', 'Mid Water Vapor (6.95µ)'], ['CH-10-7.34um', 'Low Water Vapor (7.34µ)'], ['CH-15-12.30um', 'Dirty IR (12.3µ)'], ['CTH', 'Cloud Top Height'], ['TPW', 'Total Precipitable Water']];
const satSec = (sec: string, name: string): Item => ({ label: name, sub: SATCH.filter(([p]) => p !== 'CH-02-0.64um' || sec.includes('MESO')).map(([p, l]) => ({ label: l, run: () => load({ t: 'sat', sector: sec, param: p, label: `${name} ${l}` }) })) });
const REGION: Record<string, string> = { p: 'Pacific and Alaska', r: 'Overseas', t: 'Caribbean' };
function stationMenu(): Item[] { const by = new Map<string, Site[]>(); for (const s of sites) { const k = s.id[0] === 'k' ? `K${s.id[1].toUpperCase()}` : REGION[s.id[0]] ?? 'Other'; (by.get(k) ?? by.set(k, []).get(k)!).push(s); } return [...by].map(([k, l]) => ({ label: k, sub: l.map(s => ({ label: `${s.id.toUpperCase()}  ${s.name}`, sub: () => [...radarMenu(s.id), null, { label: 'Make local radar', run: () => goRadar(s.id) }] })) })); }
function menus(): [string, () => Item[]][] {
  const scale = (s: Scale): Item => ({ label: s.name, on: () => main.scale.name === s.name, run: () => main.setScale(s) });
  return [
    ['CAVE', () => [{ label: 'Perspective', sub: [{ label: 'D2D', on: () => true }, { label: 'GFE (not implemented)', off: true }, { label: 'NCP (not implemented)', off: true }] }, { label: 'Product Browser...', run: volumeBrowser }, { label: 'Side panes', on: () => !work.classList.contains('nosides'), run: () => { work.classList.toggle('nosides'); } }, null, { label: 'Keyboard and mouse...', run: help }, { label: 'About...', run: about }]],
    ['File', () => [{ label: 'New Map (clear)', run: () => { main.clear(); main.setPanels(1); } }, { label: 'Procedures...', run: procedures }, null, { label: 'Export Image (PNG)', run: exportPng }]],
    ['View', () => [{ label: 'Zoom In', run: () => main.zoom(.7), key: '+' }, { label: 'Zoom Out', run: () => main.zoom(1.4), key: '-' }, { label: 'Reset View', run: () => main.setScale(main.scale), key: 'R' }, null, { label: 'Single Panel Layout', on: () => main.panels === 1, run: () => main.setPanels(1) }, { label: 'Two Panel Layout', on: () => main.panels === 2, run: () => main.setPanels(2) }, { label: 'Four Panel Layout', on: () => main.panels === 4, run: () => main.setPanels(4) }, null, { label: 'Scales', sub: [...SCALES.map(scale), null, { label: `Local radar (${radar.toUpperCase()})`, run: () => goRadar(radar) }] }]],
    ['Options', () => [{ label: 'Sampling', on: () => main.sampling, run: () => { main.sampling = !main.sampling; main.redraw(); ui(); }, key: 'S' }, { label: 'Image Properties...', run: imageProps, key: 'Ctrl+I' }, { label: 'Loop Properties...', run: loopProps, key: 'Ctrl+L' }, null, { label: 'Load Mode', sub: LOAD_MODES.map(m => ({ label: m, on: () => main.mode === m, run: () => { void main.setMode(m); ui(); } })) }, { label: 'Refresh data now', run: () => void main.refreshAll(), key: 'F' }]],
    ['Tools', () => [{ label: 'WarnGen (practice)', run: () => openWarnGen(main) }, { label: 'NSHARP Soundings', run: () => nsharp() }, { label: 'Volume Browser', run: volumeBrowser }, { label: 'Warnings List...', run: () => void warnList() }, { label: 'Range Rings at center', run: () => { const [a, b] = main.llAt(main.el.clientWidth / 2, main.el.clientHeight / 2); void main.add(new RangeRings(a, b)); } }]],
    ['Models', () => [{ label: 'Volume Browser...', run: volumeBrowser }, null, ...MODELS.filter(m => models.includes(m[0])).map(([id, l]) => ({ label: l, sub: () => modelMenu(id) }))]],
    ['Surface', () => [{ label: 'METAR Station Plot', run: () => load({ t: 'metar' }) }, { label: 'Active Warnings', run: () => load({ t: 'warn', f: 'short' }) }, { label: 'All Watches, Warnings, Advisories', run: () => load({ t: 'warn', f: 'all' }) }, null, { label: 'RTMA Temperature', run: () => load({ t: 'img', g: G('RTMA', '2m Temp', ['T'], ['2.0FHAG']) }) }, { label: 'RTMA Wind', run: () => load({ t: 'barb', g: G('RTMA', '10m Wind (kt)', ['Wind'], ['10.0FHAG']) }) }]],
    ['Upper Air', () => [{ label: 'RAOB at KOUN', run: () => nsharp() }, { label: 'Nearest RAOB to map center', run: () => void nearestRaob() }, null, ...SND_MODELS.map(m => ({ label: `${m} sounding at point...`, run: () => { toast('Click a point on the map for the sounding'); pickPoint((lo, la) => openSounding({ model: m, lat: la, lon: lo }, pickPoint)); } }))]],
    ['Satellite', () => [satSec('ECONUS', 'GOES-East CONUS'), satSec('WCONUS', 'GOES-West CONUS'), satSec('EMESO-1', 'GOES-East Meso 1'), satSec('EMESO-2', 'GOES-East Meso 2'), satSec('WMESO-1', 'GOES-West Meso 1'), satSec('WMESO-2', 'GOES-West Meso 2'), satSec('EFD', 'GOES-East Full Disk'), satSec('WFD', 'GOES-West Full Disk')]],
    [radar, () => [{ label: `${radar.toUpperCase()} ${sites.find(s => s.id === radar)?.name ?? ''}`, off: true }, null, ...radarMenu(radar)]],
    ['Radar', () => [...stationMenu(), null, { label: 'CONUS Composite (MRMS)', run: () => load({ t: 'img', g: G('MRMS_1000', 'Composite Reflectivity', ['MergedReflectivityQCComposite', 'MergedReflectivityComposite'], []) }) }]],
    ['MRMS', () => [{ label: 'Reflectivity', sub: [mrms('MRMS_1000', 'MergedReflectivityQCComposite', 'Composite Reflectivity (QC)'), mrms('MRMS_1000', 'MergedReflectivityComposite', 'Composite Reflectivity'), mrms('MRMS_1000', 'MergedBaseReflectivityQC', 'Base Reflectivity (QC)'), mrms('MRMS_1000', 'ReflectivityAtLowestAltitude', 'Lowest Altitude Reflectivity'), mrms('MRMS_1000', 'SeamlessHSR', 'Seamless HSR')] }, { label: 'Severe', sub: [mrms('MRMS_1000', 'MESH', 'MESH'), mrms('MRMS_1000', 'MESHTrack60min', 'MESH Track 60 min'), mrms('MRMS_1000', 'MRMSVIL', 'VIL'), mrms('MRMS_1000', 'EchoTop18', '18 dBZ Echo Top'), mrms('MRMS_1000', 'EchoTop50', '50 dBZ Echo Top')] }, { label: 'Precipitation', sub: [mrms('MRMS_1000', 'PrecipRate', 'Precip Rate'), mrms('MRMS_1000', 'MultiSensorP2QPE01H', '1hr QPE (multi-sensor)'), mrms('MRMS_1000', 'MultiSensorP2QPE06H', '6hr QPE (multi-sensor)'), mrms('MRMS_1000', 'MultiSensorP2QPE24H', '24hr QPE (multi-sensor)'), mrms('MRMS_1000', 'RadarOnlyQPE01H', '1hr QPE (radar only)')] }]],
    ['Maps', () => Object.entries(MAP_STYLES).map(([t, m]) => { const have = () => main.res.find(r => r instanceof MapRes && r.table === t); return { label: m[0], on: () => !!have(), run: () => { const r = have(); if (r) main.remove(r); else load({ t: 'map', table: t }); } }; })],
  ];
}
function buildBars() {
  const ms = menus();
  bar.replaceChildren(...ms.map(([n, f]) => { const b = h('button', { class: 'mb', role: 'menuitem' }, n); const op = () => { closeMenus(); b.classList.add('open'); const r = b.getBoundingClientRect(); menu(f(), r.left, r.bottom); }; b.onclick = op; b.onpointerenter = () => { if (bar.querySelector('.open') && !b.classList.contains('open')) op(); }; return b; }));
}
// ------------------------------------------------------------ toolbar and status
const fl = h('span', { class: 'frame' }), play = h('button', { title: 'Loop (Page Up)', onclick: () => { main.looping = !main.looping; ui(); } }), samp = h('button', { onclick: () => { main.sampling = !main.sampling; main.redraw(); ui(); } }, 'Sample'), scaleSel = h('select', { title: 'Scale', 'aria-label': 'Scale' }), modeSel = select(LOAD_MODES, 'Valid time seq', v => { void main.setMode(v as LoadMode); }), frameSel = select(['1', '4', '8', '12', '16', '24', '32', '48', '64'], '12', v => void main.setFrames(+v));
modeSel.title = 'Load mode for new products'; frameSel.title = 'Number of frames';
scaleSel.onchange = () => { const s = SCALES.find(x => x.name === scaleSel.value); if (s) main.setScale(s); else goRadar(radar); };
const pbtn = [1, 2, 4].map(n => h('button', { title: `${n} panel layout`, onclick: () => main.setPanels(n) }, n === 1 ? '□' : n === 2 ? '◫' : '⊞'));
tool.append(scaleSel, h('button', { onclick: () => main.clear() }, 'Clear'), h('span', { class: 'sep' }), modeSel, frameSel, h('span', { class: 'sep' }),
  ...([['⏮', 'First frame', () => stop(() => main.setFrame(0))], ['◀', 'Previous frame (Left)', () => stop(() => main.setFrame(main.idx - 1))]] as const).map(([t, l, f]) => h('button', { title: l, 'aria-label': l, onclick: f }, t)), play,
  ...([['▶', 'Next frame (Right)', () => stop(() => main.setFrame(main.idx + 1))], ['⏭', 'Last frame', () => stop(() => main.setFrame(main.frames.length - 1))]] as const).map(([t, l, f]) => h('button', { title: l, 'aria-label': l, onclick: f }, t)), fl, h('span', { class: 'sep' }), ...pbtn, h('span', { class: 'sep' }), samp, h('button', { onclick: () => imageProps() }, 'Image'), h('span', { class: 'sep' }), h('button', { onclick: () => openWarnGen(main) }, 'WarnGen'), h('button', { onclick: () => nsharp() }, 'NSHARP'), h('button', { onclick: () => volumeBrowser() }, 'Browser'));
function stop(f: () => void) { main.looping = false; f(); ui(); }
let uiQ = false; function ui() { if (!uiQ) { uiQ = true; requestAnimationFrame(() => { uiQ = false; drawUi(); }); } }
function drawUi() {
  play.textContent = main.looping ? '⏸ Stop' : '⟳ Loop'; play.classList.toggle('on', main.looping); samp.classList.toggle('on', main.sampling); pbtn.forEach((b, i) => b.classList.toggle('on', main.panels === [1, 2, 4][i]));
  const f = main.frames[main.idx]; fl.textContent = f ? `${main.idx + 1}/${main.frames.length}  ${zlabel(f.valid)}` : 'No products loaded';
  const names = [...SCALES.map(s => s.name), `WFO (${radar.toUpperCase()})`]; if (scaleSel.options.length !== names.length || scaleSel.options[names.length - 1].value !== names[names.length - 1]) scaleSel.replaceChildren(...names.map(n => h('option', { value: n }, n))); scaleSel.value = main.scale.name; modeSel.value = main.mode; frameSel.value = String(main.nFrames);
  const [a, b] = main.progress(); sLoad.textContent = b && a < b ? `Loading ${a}/${b} frames` : net.busy ? `Loading (${net.busy})` : '';
}
setInterval(() => { const d = new Date(); sClock.textContent = `${d.toISOString().slice(11, 19)}Z ${zlabel(+d).slice(-9)}`; ui(); }, 1000);
async function ping() { try { const s = await json<{ ok: boolean; host: string; error?: string }>('status'); sConn.replaceChildren(h('i', { class: `dot ${s.ok ? 'ok' : 'bad'}` }), s.ok ? s.host : `EDEX unreachable: ${s.host}`); sConn.title = s.error ?? ''; return s.ok; } catch { sConn.replaceChildren(h('i', { class: 'dot bad' }), 'Gateway not running'); return false; } }
// ------------------------------------------------------------ panes
function wire(d: Display) {
  d.onChange = () => { if (d === main) ui(); }; d.onStatus = t => { if (d === main) toast(t); }; d.onHover = ll => { if (d === main) sLL.textContent = ll && Number.isFinite(ll[0]) ? `${Math.abs(ll[1]).toFixed(3)}${ll[1] < 0 ? 'S' : 'N'} ${Math.abs(ll[0]).toFixed(3)}${ll[0] < 0 ? 'W' : 'E'}` : ''; };
  d.onLegendMenu = (r, x, y) => menu(resMenu(d, r), x, y); d.onMapMenu = (x, y, p, ll) => menu(mapMenu(d, p, ll), x, y); d.onPoint = (lo, la) => { if (pickCb) { const f = pickCb; pickCb = null; main.el.classList.remove('picking'); f(lo, la); } };
}
function pickPoint(cb: (lo: number, la: number) => void) { pickCb = cb; }
function swap(d: Display) { if (main.tool) { toast('Close WarnGen before swapping panes'); return; } const i = sides.indexOf(d), slot = d.el.parentElement!; main.interactive = false; main.looping = false; slot.append(main.el); mainSlot.append(d.el); sides[i] = main; main = d; main.interactive = true; ui(); main.redraw(); }
function mapMenu(d: Display, p: number, ll: [number, number]): Item[] {
  return [{ label: 'Sample', on: () => d.sampling, run: () => { d.sampling = !d.sampling; d.redraw(); ui(); } }, { label: 'Show Map Legends', on: () => d.legendMode === 'maps', run: () => { d.legendMode = d.legendMode === 'maps' ? 'products' : 'maps'; d.redraw(); } }, null,
    { label: 'Single Panel Layout', on: () => d.panels === 1, run: () => d.setPanels(1) }, { label: 'Two Panel Layout', on: () => d.panels === 2, run: () => d.setPanels(2) }, { label: 'Four Panel Layout', on: () => d.panels === 4, run: () => d.setPanels(4) }, { label: 'Load to This Panel', off: d.panels === 1, on: () => d.loadPanel === p, run: () => { d.loadPanel = p; d.redraw(); } }, { label: 'Load to All Panels', off: d.panels === 1, on: () => d.loadPanel < 0, run: () => { d.loadPanel = -1; d.redraw(); } }, null,
    { label: 'Sounding here', sub: SND_MODELS.map(m => ({ label: m, run: () => openSounding({ model: m, lat: ll[1], lon: ll[0], ref: undefined }, pickPoint) })) }, { label: 'Warning text here', run: () => void warnAt(ll) }, { label: 'Center here', run: () => { [d.cx, d.cy] = d.proj.fwd(...ll); d.redraw(); } }, null, { label: 'Unload Graphics', run: () => d.clear('graphics') }, { label: 'Unload All Products', run: () => d.clear() }];
}
function resMenu(d: Display, r: Resource): Item[] {
  const done = () => { d.redraw(); ui(); };
  return [{ label: r.visible ? 'Hide' : 'Show', run: () => { r.visible = !r.visible; done(); } }, ...(r.kind === 'image' ? [{ label: 'Image Properties...', run: () => imageProps(r) }] : [{ label: 'Change Color', sub: [...COLORS, '#808080', '#a0522d'].map(c => ({ label: c, on: () => r.color === c, run: () => { r.color = c; done(); } })) }, { label: 'Density', sub: [.5, .75, 1, 1.5, 2, 3].map(x => ({ label: String(x), on: () => r.density === x, run: () => { r.density = x; done(); } })) }, { label: 'Magnification', sub: [.5, .75, 1, 1.25, 1.5, 2].map(x => ({ label: String(x), on: () => r.mag === x, run: () => { r.mag = x; done(); } })) }, { label: 'Line Width', sub: [.8, 1.2, 2, 3, 4].map(x => ({ label: String(x), on: () => r.width === x, run: () => { r.width = x; done(); } })) }]),
    ...(r instanceof GridContour ? [{ label: 'Contour Interval', sub: [0, 1, 2, 3, 4, 5, 6, 10, 12, 20, 50, 100].map(x => ({ label: x ? String(x) : 'Auto', on: () => r.step === x, run: () => { r.step = x; done(); } })) }] : []), null, { label: 'Move Up', run: () => d.move(r, 1) }, { label: 'Move Down', run: () => d.move(r, -1) }, null, { label: 'Unload', run: () => d.remove(r) }];
}
// ------------------------------------------------------------ dialogs
function imageProps(r?: Resource) {
  const imgs = main.res.filter(x => x.kind === 'image'); r ??= imgs[imgs.length - 1]; const { win: w } = win('imgprops', 'Image Properties', 430, 360); if (!r) { w.body.replaceChildren('Load an image product first.'); return; }
  const R = r, st = R.style, row = (l: string, c: HTMLElement, v = '') => h('div', { class: 'prow' }, h('span', {}, l), c, h('span', {}, v)), num = (v: number, on: (v: number) => void) => { const i = h('input', { type: 'number', step: 'any', value: String(v), onchange: () => { if (i.value !== '' && Number.isFinite(+i.value)) on(+i.value); } }); return i; }, up = () => { R.userStyle = true; main.redraw(); };
  w.body.replaceChildren(h('b', {}, R.name), row('Image', select(imgs.map(x => [String(x.id), x.name] as [string, string]), String(R.id), v => imageProps(imgs.find(x => x.id === +v)))), row('Alpha', range(0, 1, .02, R.alpha, v => { R.alpha = v; main.redraw(); })), row('Brightness', range(0, 2, .02, R.bright, v => { R.bright = v; main.redraw(); })),
    ...(st ? [row('Colormap', select(cmapNames(), st.cmap, v => { st.cmap = v; up(); })), row('Range min', num(st.min, v => { st.min = v; up(); }), st.unit), row('Range max', num(st.max, v => { st.max = v; up(); }), st.unit), row('Hide below', num(Math.max(-9999, st.clipLo), v => { st.clipLo = v; up(); }), st.unit), row('Interpolate', h('input', { type: 'checkbox', checked: st.smooth, disabled: R instanceof RadarRes, onchange: (e: Event) => { st.smooth = (e.target as HTMLInputElement).checked; up(); } }))] : [h('span', {}, 'Style appears once the first frame loads.')]));
}
function loopProps() {
  const { win: w } = win('loop', 'Loop Properties', 380, 220), row = (l: string, c: HTMLElement) => h('div', { class: 'prow' }, h('span', {}, l), c, h('span'));
  w.body.replaceChildren(row('Forward speed', range(0, 10, 1, main.fwd, v => { main.fwd = v; })), row('First dwell (s)', range(0, 2.5, .1, main.firstDwell, v => { main.firstDwell = v; })), row('Last dwell (s)', range(0, 2.5, .1, main.lastDwell, v => { main.lastDwell = v; })), h('div', { class: 'btns' }, h('button', { class: 'primary', onclick: () => { main.looping = !main.looping; ui(); } }, 'Start or stop loop')));
}
const COMMON = ['GH', 'T', 'DpT', 'RH', 'Wind', 'wSp', 'AV', 'EPT', 'PVV', 'PMSL', 'EMSP', 'MMSP', 'CAPE', 'CIn', 'PW', 'CXR', 'TP', 'TP1hr', 'TP3hr', 'TP6hr', 'SnD', 'Vis', 'WGS'];
const PNAME: Record<string, string> = { GH: 'Height', T: 'Temperature', DpT: 'Dewpoint', RH: 'Relative Humidity', Wind: 'Wind', wSp: 'Wind Speed', AV: 'Absolute Vorticity', EPT: 'Theta-E', PVV: 'Omega', PMSL: 'MSL Pressure', EMSP: 'MSL Pressure (ETA)', MMSP: 'MSL Pressure (MAPS)', CAPE: 'CAPE', CIn: 'CIN', PW: 'Precipitable Water', CXR: 'Composite Reflectivity', TP: 'Total Precip', TP1hr: '1hr Precip', TP3hr: '3hr Precip', TP6hr: '6hr Precip', SnD: 'Snow Depth', Vis: 'Visibility', WGS: 'Wind Gust' };
const lvKey = (l: string) => { const u = l.replace(/^[\d._]+/, ''), n = parseFloat(l); return `${l.includes('_') ? 1 : 0}${['MB', 'SFC', 'FHAG', 'MSL', 'EA', 'BL'].indexOf(u) + 1 || 9}${u}${String(100000 - (u === 'MB' ? n : -n)).padStart(9, '0')}`; };
function volumeBrowser() {
  const { win: w, fresh } = win('vb', 'Volume Browser', 760, 480); if (!fresh) return; let m = models.includes('GFS20') ? 'GFS20' : models[0], p = 'GH', l = '500.0MB', kind: 'con' | 'img' | 'barb' = 'con', f = '', ps: string[] = [], ls: string[] = [];
  const A = h('div', { class: 'list' }), B = h('div', { class: 'list' }), C = h('div', { class: 'list' }), find = h('input', { type: 'text', placeholder: 'Filter fields', 'aria-label': 'Filter fields', oninput: () => { f = find.value.toLowerCase(); fields(); } }), msg = h('span', { class: 'hint' }); const b = (t: string, on: boolean, run: () => void, v = t) => h('button', { class: on ? 'on' : '', title: v, onclick: run }, t);
  const go = async (fn: () => Promise<void>) => { msg.textContent = 'Asking EDEX...'; try { await fn(); msg.textContent = ''; } catch (e) { msg.textContent = (e as Error).message; } };
  const src = () => A.replaceChildren(h('div', { class: 'grp' }, 'Common'), ...MODELS.filter(x => models.includes(x[0])).map(([id, n]) => b(n, id === m, () => { m = id; src(); void loadP(); })), h('div', { class: 'grp' }, 'All sources'), ...models.map(id => b(id, id === m, () => { m = id; src(); void loadP(); })));
  const fields = () => { const ok = (x: string) => !f || (x + ' ' + (PNAME[x] ?? '')).toLowerCase().includes(f), item = (x: string) => b(PNAME[x] ? `${PNAME[x]} (${x})` : x, x === p, () => { p = x; kind = x === 'Wind' ? 'barb' : kind === 'barb' ? 'con' : kind; fields(); kinds(); void loadL(); }); B.replaceChildren(h('div', { class: 'grp' }, 'Common'), ...COMMON.filter(x => ps.includes(x) && ok(x)).map(item), h('div', { class: 'grp' }, `All fields (${ps.length})`), ...ps.filter(x => !COMMON.includes(x) && ok(x)).map(item)); };
  const planes = () => C.replaceChildren(...ls.map(x => b(x.replace(/\.0(?=[A-Z_])/g, ''), x === l, () => { l = x; planes(); }, x)));
  const loadP = () => go(async () => { const want = m; ps = []; fields(); const r = await cachedJson<string[]>('grid/params' + q({ model: want })); if (want !== m) return; ps = r; if (!ps.includes(p)) p = ps.find(x => COMMON.includes(x)) ?? ps[0]; fields(); await loadL(); });
  const loadL = () => go(async () => { const k = m + p; ls = []; planes(); const r = await cachedJson<string[]>('grid/levels' + q({ model: m, param: p === 'Wind' ? 'uW' : p })); if (k !== m + p) return; ls = [...r].sort((a, c) => lvKey(a) < lvKey(c) ? -1 : 1); if (!ls.includes(l)) l = ls[0]; planes(); });
  const kd = h('div', { class: 'btns' }), kinds = () => kd.replaceChildren(...(['con', 'img', 'barb'] as const).map(k => { const x = h('button', { class: k === kind ? 'primary' : '', disabled: (k === 'barb') !== (p === 'Wind'), onclick: () => { kind = k; kinds(); } }, { con: 'Contour', img: 'Image', barb: 'Wind Barbs' }[k]); return x; }), h('button', { class: 'primary', style: 'margin-left:auto', onclick: () => { if (p && l) load({ t: kind as 'img', g: G(m, `${l.replace(/\.0(?=[A-Z_])/g, '')} ${PNAME[p] ?? p}${kind === 'barb' ? ' (kt)' : ''}`, [p], [l]) }); } }, 'Load'));
  w.body.replaceChildren(h('div', { class: 'cols' }, h('div', { class: 'col' }, h('b', {}, 'Sources'), A), h('div', { class: 'col' }, h('b', {}, 'Fields'), find, B), h('div', { class: 'col' }, h('b', {}, 'Planes'), C)), kd, msg); src(); kinds(); void loadP();
}
async function nearestRaob() { try { const s = await cachedJson<Site[]>('raob/stations'), [lo, la] = main.llAt(main.el.clientWidth / 2, main.el.clientHeight / 2); const b = [...s].sort((a, c) => Math.hypot((a.lon - lo) * .75, a.lat - la) - Math.hypot((c.lon - lo) * .75, c.lat - la))[0]; if (b) openSounding({ station: b.id }, pickPoint); else toast('No RAOB stations available'); } catch (e) { toast((e as Error).message); } }
function nsharp() { openSounding({ station: '72357' }, pickPoint); }
async function showText(w: Warn) { const { win: x } = win('wtext', 'Product text', 620, 520), pre = h('pre', { class: 'ptext' }, 'Loading...'); x.body.replaceChildren(h('b', {}, `${w.office} ${(PHEN[w.phensig] ?? [w.phensig])[0]} #${w.etn}`), pre); try { pre.textContent = (await cachedJson<{ text: string }>('warnings/text' + q({ ref: w.ref, office: w.office, etn: w.etn, phensig: w.phensig }))).text; } catch (e) { pre.textContent = (e as Error).message; } }
async function warnAt(ll: [number, number]) { const W = new Warnings('all'); try { const ws = W.at(await W.load(), ...ll); if (!ws.length) toast('No active hazards at this point'); else warnTable(ws, 'Hazards at point'); } catch (e) { toast((e as Error).message); } }
async function warnList() { try { const r = await json<{ items: Warn[]; complete: boolean }>('warnings'); warnTable(r.items, `Active hazards (${r.items.length}${r.complete ? '' : ', still loading'})`); } catch (e) { toast((e as Error).message); } }
function warnTable(ws: Warn[], t: string) {
  const { win: w } = win('wlist', t, 560, 440); w.title(t); const pr = (x: Warn) => { const i = ['TO.W', 'EW.W', 'SV.W', 'FF.W', 'MA.W', 'SQ.W'].indexOf(x.phensig); return i < 0 ? (x.phensig.endsWith('W') ? 20 : x.phensig.endsWith('A') ? 30 : 40) : i; };
  w.body.replaceChildren(h('div', { class: 'list' }, ...[...ws].sort((a, b) => pr(a) - pr(b) || a.office.localeCompare(b.office)).map(x => { const b = h('button', { onclick: () => { void showText(x); const p = x.rings[0]; if (p) { [main.cx, main.cy] = main.proj.fwd(p.reduce((s, c) => s + c[0], 0) / p.length, p.reduce((s, c) => s + c[1], 0) / p.length); main.redraw(); } } }, `${x.office}  ${(PHEN[x.phensig] ?? [x.phensig])[0]}  until ${zlabel(x.end)}`); b.style.color = (PHEN[x.phensig] ?? ['', '#ccc'])[1]; return b; })));
}
interface Proc { name: string; scale: string; view: [number, number, number]; panels: number; items: { s: Spec; panel: number; color: string; density: number; mag: number; alpha: number; mode: LoadMode }[]; local?: [number, number] }
const getProcs = (): Proc[] => { try { return JSON.parse(localStorage.getItem('procedures') ?? '[]'); } catch { return []; } }, putProcs = (p: Proc[]) => localStorage.setItem('procedures', JSON.stringify(p));
function procedures() {
  const { win: w } = win('proc', 'Procedures', 420, 380), ps = getProcs(), name = h('input', { type: 'text', placeholder: 'Procedure name', 'aria-label': 'Procedure name' });
  w.body.replaceChildren(h('div', { class: 'list' }, ...(ps.length ? ps.map(p => h('div', { style: 'display:flex' }, h('button', { onclick: () => void runProc(p) }, `${p.name}  (${p.items.length} products)`), h('button', { style: 'width:auto', 'aria-label': `Delete ${p.name}`, onclick: () => { putProcs(getProcs().filter(x => x.name !== p.name)); procedures(); } }, '✕'))) : [h('div', { class: 'grp' }, 'No saved procedures. Load products, then save them here.')])), h('div', { class: 'btns' }, name, h('button', { class: 'primary', onclick: () => {
    const n = name.value.trim(); if (!n) { name.focus(); return; } const items = main.res.filter(r => specs.has(r)).map(r => ({ s: r instanceof RadarRes ? { t: 'radar' as const, icao: r.icao, code: r.code, tilt: r.tilt } : specs.get(r)!, panel: r.panel, color: r.color, density: r.density, mag: r.mag, alpha: r.alpha, mode: r.mode }));
    putProcs([...getProcs().filter(x => x.name !== n), { name: n, scale: main.scale.name, local: [main.scale.lon, main.scale.lat], view: [main.cx, main.cy, main.mpp], panels: main.panels, items }]); procedures();
  } }, 'Save current display')), h('div', { class: 'hint' }, 'Stored in this browser.'));
}
async function runProc(p: Proc) {
  main.clear(); for (const r of [...main.res]) main.remove(r); main.setPanels(p.panels); main.setScale(SCALES.find(s => s.name === p.scale) ?? localScale(p.scale, p.local![0], p.local![1])); [main.cx, main.cy, main.mpp] = p.view;
  await Promise.all(p.items.map(async i => { const r = make(i.s), keep = main.mode; main.mode = i.mode; const a = main.add(r); main.mode = keep; Object.assign(r, { panel: i.panel, color: i.color, density: i.density, mag: i.mag, alpha: i.alpha }); main.redraw(); await a; }));
}
function exportPng() {
  const [a, b] = [...main.el.querySelectorAll<HTMLCanvasElement>(':scope > canvas')], c = h('canvas', { width: a.width, height: a.height }), g = c.getContext('2d')!; g.drawImage(a, 0, 0); g.drawImage(b, 0, 0); const k = a.width / main.el.clientWidth; g.scale(k, k); g.font = '12px Menlo, monospace'; g.textAlign = 'right'; g.textBaseline = 'middle'; g.lineWidth = 3; g.strokeStyle = '#000'; const box = main.el.getBoundingClientRect();
  main.el.querySelectorAll<HTMLElement>('.lrow').forEach(e => { const r = e.getBoundingClientRect(); g.strokeText(e.textContent!, r.right - box.left, r.top - box.top + r.height / 2); g.fillStyle = getComputedStyle(e).color; g.fillText(e.textContent!, r.right - box.left, r.top - box.top + r.height / 2); });
  c.toBlob(x => { if (!x) return; const u = URL.createObjectURL(x); h('a', { href: u, download: `webcave_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}Z.png` }).click(); setTimeout(() => URL.revokeObjectURL(u), 2000); });
}
function help() {
  const { win: w } = win('help', 'Keyboard and mouse', 480, 420); w.body.replaceChildren(h('pre', { class: 'ptext' }, `MOUSE
Left drag          Pan
Wheel              Zoom at the cursor
Right click        Cycle legends: products, time, maps
Right hold         Map menu
Click legend       Show or hide a product
Right click legend Product menu
Click side pane    Swap it into the main pane

KEYBOARD
Left / Right       Step frames, stop loop
Page Up / Down     Loop faster / slower
Home / End         First / last frame
Up / Down          Radar elevation angle
Space              Start or stop loop
S                  Sampling
R                  Reset view
F                  Refresh data
1 / 2 / 4          Panel layout
+ / -              Zoom
Delete             Clear products
Ctrl+L / Ctrl+I    Loop / image properties`));
}
function about() { const { win: w } = win('about', 'About Web CAVE', 440, 260); w.body.replaceChildren(h('p', {}, 'A browser D2D display for AWIPS data served by EDEX through a read-only gateway.'), h('p', {}, 'Not operational and not affiliated with NOAA, the National Weather Service or NSF Unidata. Do not use it for decisions about life or property. Check weather.gov for official warnings.'), h('p', { class: 'hint' }, 'Colormaps come from NSF Unidata AWIPS (MIT License).')); }
// ------------------------------------------------------------ keys
addEventListener('keydown', e => {
  if (/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName)) return; const c = e.ctrlKey || e.metaKey, k = e.key;
  if (c && k.toLowerCase() === 'l') { e.preventDefault(); return loopProps(); } if (c && k.toLowerCase() === 'i') { e.preventDefault(); return imageProps(); } if (c || e.altKey) return;
  const act: Record<string, () => void> = { ArrowLeft: () => stop(() => main.setFrame(main.idx - 1)), ArrowRight: () => stop(() => main.setFrame(main.idx + 1)), Home: () => stop(() => main.setFrame(0)), End: () => stop(() => main.setFrame(main.frames.length - 1)), ArrowUp: () => void main.stepTilt(1), ArrowDown: () => void main.stepTilt(-1), ' ': () => { main.looping = !main.looping; ui(); },
    PageUp: () => { if (main.looping) main.fwd = Math.min(10, main.fwd + 1); main.looping = true; ui(); }, PageDown: () => { if (main.looping) main.fwd = Math.max(1, main.fwd - 1); main.looping = true; ui(); }, s: () => { main.sampling = !main.sampling; main.redraw(); ui(); }, r: () => main.setScale(main.scale), f: () => void main.refreshAll(), 1: () => main.setPanels(1), 2: () => main.setPanels(2), 4: () => main.setPanels(4), '+': () => main.zoom(.8), '=': () => main.zoom(.8), '-': () => main.zoom(1.25), Delete: () => main.clear() };
  const f = act[k] ?? act[k.toLowerCase()]; if (f && !document.querySelector('.menu')) { e.preventDefault(); f(); }
});
// ------------------------------------------------------------ start
async function start() {
  await loadColormaps(); main = new Display('main'); wire(main); mainSlot.append(main.el);
  for (let i = 0; i < 4; i++) { const d = new Display(`side${i}`); d.interactive = false; d.legendMode = 'products'; wire(d); const s = h('div', { class: 'slot side', title: 'Click to swap into the main pane' }); s.append(d.el); s.onclick = () => { const cur = sides[i]; swap(cur); }; sideEl.append(s); sides.push(d); }
  buildBars(); drawUi();
  const ok = await ping(); setInterval(() => void ping(), 30000); if (!ok) toast('EDEX or the gateway is not reachable. Products will not load until it is.');
  for (const d of [main, ...sides]) { void d.add(make({ t: 'map', table: 'world' })); void d.add(make({ t: 'map', table: 'states' })); }
  const get = async () => { try { [sites, models] = await Promise.all([json<Site[]>('radar/sites'), json<string[]>('grid/models')]); buildBars(); } catch { setTimeout(() => void get(), 5000); } }; void get();
  setInterval(() => { for (const d of [main, ...sides]) if (d.res.some(r => r.kind !== 'map')) void d.refreshAll(); }, 60000);
}
start().catch(e => { app.prepend(h('div', { class: 'toast' }, `Startup failed: ${(e as Error).message}`)); console.error(e); });
if (import.meta.env.DEV) Object.assign(window, { cave: { get main() { return main; }, load, sides, goRadar } });
