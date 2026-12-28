import { cachedJson, clearMemo, json, net, q, type Warn } from './api.ts';
import { Display, LAYOUTS, SCALES, localScale, type Scale } from './display.ts';
import { type WindStyle, WIND_STYLES, setWindDefault, windDefault, GridBarbs, GridContour, GridImage, HomeCwa, LOAD_MODES, MAP_STYLES, MapRes, Metar, RadarRes, PrecipType, RangeRings, Resource, SAT_RGB, SatRGB, Satellite, WARN_FILLS, Warnings, etnText, wwaOffice, setWarnFillDefault, warnFillDefault, wwaName, wwaRank, zlabel, type GridSpec, type LoadMode } from './resources.ts';
import { COLORS, PHEN, RADAR, cmapNames, cmapSet, loadColormaps, setCmapSet, swapCmap, type CmapSet } from './style.ts';
import { closeMenus, closeWin, closeWindows, device, field, h, menu, prefs, range, select, win, type DblTap, type Item, type MobileMode } from './ui.ts';
import { activityTick, activityWindow } from './activity.ts';
import { SND_MODELS, openSounding, soundingFollow } from './sounding.ts';
import { openWarnGen } from './warngen.ts';
import { CrossSection, RX_PRODS, XS_MODELS } from './xsect.ts';
import { openTextProducts } from './textpane.ts';
import { openEdexPicker } from './edexpick.ts';
import { StormTracks, WIDTHS } from './storms.ts';
import { compass, heading } from './stormcalc.ts';
import { LocationMark, SITE_LAYERS, SiteLayer, type SiteKind, type SiteLite } from './sites.ts';
import { ageText, forgetLoc, locate, locText, myLoc } from './geoloc.ts';
import { distAz } from './proj.ts';
import { SPC_KINDS, SpcMd, SpcOutlook, WpcFronts } from './outlooks.ts';
import { openVwp } from './vwp.ts';
import { UA_LEVELS, UpperAirPlot } from './upperair.ts';
import { LINE_STYLES, isLineStyle, type LineStyle } from './linestyle.ts';
import type { Radar3D } from './radar3d.ts';

// ------------------------------------------------------------ product specs (also what procedures save)
type Spec = ({ t: 'img'; g: GridSpec } | { t: 'con'; g: GridSpec } | { t: 'barb'; g: GridSpec } | { t: 'sat'; sector: string; param: string; label: string } | { t: 'radar'; icao: string; code: number; tilt: number } | { t: 'metar' } | { t: 'warn'; f: 'short' | 'all' | 'watch' } | { t: 'map'; table: string } | { t: 'spc'; day: number; kind: string } | { t: 'md' } | { t: 'fronts' } | { t: 'ua'; p: number } | { t: 'rgb'; sector: string; rgb: string; label: string } | { t: 'sites'; k: SiteKind } | { t: 'ptype'; g: GridSpec } | { t: 'sti'; icao: string }) & { mode?: LoadMode }; // mode: load mode this product always uses
const specs = new WeakMap<Resource, Spec>();
function make(s: Spec): Resource {
  const r = s.t === 'img' ? new GridImage(s.g) : s.t === 'con' ? new GridContour(s.g) : s.t === 'barb' ? new GridBarbs(s.g) : s.t === 'sat' ? new Satellite(s.sector, s.param, s.label)
    : s.t === 'radar' ? new RadarRes(s.icao, s.code, s.tilt) : s.t === 'metar' ? new Metar() : s.t === 'warn' ? new Warnings(s.f) : s.t === 'spc' ? new SpcOutlook(s.day, s.kind) : s.t === 'md' ? new SpcMd() : s.t === 'fronts' ? new WpcFronts() : s.t === 'ua' ? new UpperAirPlot(s.p) : s.t === 'rgb' ? new SatRGB(s.sector, s.rgb, s.label) : s.t === 'sites' ? siteLayer(s.k) : s.t === 'ptype' ? new PrecipType(s.g) : s.t === 'sti' ? new StormTracks(s.icao) : new MapRes(s.table);
  specs.set(r, s); return r;
}
interface Site { id: string; name: string; lat: number; lon: number; tdwr?: boolean }
let main: Display, sides: Display[] = [], sites: Site[] = [], models: string[] = [], radar = localStorage.getItem('radar') || 'ktlx', pickCb: ((lo: number, la: number) => void) | null = null;
const load = (...s: Spec[]) => { for (const x of s) void addTo(main, x); };
/** Add a product to a pane, honouring a load mode fixed by the spec (e.g. analyses). */
function addTo(d: Display, s: Spec) { const keep = d.mode; if (s.mode) d.mode = s.mode; const p = d.add(make(s)); d.mode = keep; return p; }
const app = document.getElementById('app')!, bar = h('div', { class: 'menubar', role: 'menubar' }), tool = h('div', { class: 'toolbar' }), work = h('div', { class: 'work' }), sideEl = h('div', { class: 'sides' }), mainSlot = h('div', { class: 'slot' }), mainCol = h('div', { class: 'mainCol' }, mainSlot), stat = h('div', { class: 'status' });
work.append(sideEl, mainCol); app.append(bar, tool, work, stat);
const sConn = h('span'), sMsg = h('span', { class: 'grow' }), sLoad = h('button', { class: 'mono sload', title: 'Show what is loading: each product\'s frames and every request to the gateway', onclick: () => activityWindow(() => panes().map((d, i) => ({ name: d === main ? 'Main' : `Side ${i}`, d }))) }), sLL = h('span', { class: 'mono' }), sClock = h('span', { class: 'mono' }); stat.append(sConn, sMsg, sLoad, sLL, sClock);
let toastT = 0; function toast(t: string) { sMsg.textContent = t; document.querySelector('.toast')?.remove(); const e = h('div', { class: 'toast', role: 'status' }, t); document.body.append(e); clearTimeout(toastT); toastT = window.setTimeout(() => e.remove(), 6000); }

// ------------------------------------------------------------ home office
interface Wfo { id: string; name: string; lon: number; lat: number; km: number }
interface HomePoint { name: string; lon: number; lat: number; km: number }
interface Home extends Wfo { radar: string; raob: string; startup: boolean; outline: boolean; hazards: boolean; point?: HomePoint }
let wfoList: Wfo[] = [], home: Home | null = (() => { try { return JSON.parse(localStorage.getItem('home') ?? 'null'); } catch { return null; } })();
/** Home view: a custom point if one is set, otherwise the office's area. */
const homeName = () => prefs.geoHome && myLoc() ? 'My location' : home ? home.point ? `Home (${home.point.name || 'point'})` : `WFO (${home.id})` : '';
/** With Use my location as home on, the browser's location (at the home point's width, or 520 km). */
const homeScale = () => { const l = prefs.geoHome ? myLoc() : null; return l ? localScale(homeName(), l.lon, l.lat, home?.point?.km ?? 520) : home && (home.point ? localScale(homeName(), home.point.lon, home.point.lat, home.point.km) : localScale(homeName(), home.lon, home.lat, home.km)); };
const nearest = <T extends { lon: number; lat: number }>(l: T[], lon: number, lat: number) => [...l].sort((a, b) => distAz(lon, lat, a.lon, a.lat)[0] - distAz(lon, lat, b.lon, b.lat)[0]);
function goHome() { if (prefs.geoHome && !myLoc()) { void refreshLocation(true); return; } const s = homeScale(); if (s) main.setScale(s); else preferences(); }
/** My Location marker on every pane while Use my location as home is on. */
function markLocation() { for (const d of [main, ...sides]) { const have = d.res.find(r => r instanceof LocationMark); if (prefs.geoHome && !have) void d.add(new LocationMark()); else if (!prefs.geoHome && have) d.remove(have); else d.redraw(); } }
let locating = false;
/** Ask the browser for the location again; go moves the main pane to the new home view. */
async function refreshLocation(go: boolean, quiet = false) {
  if (locating) return; locating = true; if (!quiet) toast('Finding your location...');
  try { const l = await locate(); markLocation(); ui(); if (go) goHome(); if (!quiet) toast(`My location: ${locText(l)}`); }
  catch (e) { toast((e as Error).message); }
  finally { locating = false; }
}
function setGeoHome(v: boolean) {
  prefs.geoHome = v; if (!v) forgetLoc(); markLocation(); ui();
  if (v) void refreshLocation(true); else toast('Home is back to your office or home point; the stored location was cleared');
}
function outlineHome() { for (const d of [main, ...sides]) { for (const r of d.res.filter(r => r instanceof HomeCwa)) d.remove(r); if (home?.outline) void d.add(new HomeCwa(home.id)); } markLocation(); }
/** Display preferences that apply at once (no Save needed). */
function generalPrefs() {
  const z = h('input', { type: 'checkbox', checked: prefs.plotZoom, onchange: () => { prefs.plotZoom = z.checked; } });
  const bx = h('input', { type: 'checkbox', checked: prefs.dragBox, onchange: () => { prefs.dragBox = bx.checked; } });
  const tg = h('input', { type: 'checkbox', checked: prefs.touch, onchange: () => { prefs.touch = tg.checked; } });
  const cs = h('input', { type: 'checkbox', checked: prefs.centreSample, onchange: () => { prefs.centreSample = cs.checked; ui(); } });
  const dr = h('input', { type: 'checkbox', checked: prefs.sideDrawer, onchange: () => { prefs.sideDrawer = dr.checked; drawerMode(); } });
  const ps = h('input', { type: 'checkbox', checked: prefs.phoneNoSides, onchange: () => { prefs.phoneNoSides = ps.checked; work.classList.toggle('nosides', mobileSides()); } });
  const touchBox = h('div', { style: 'display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--line);padding-top:8px' }, h('b', {}, 'Mobile and touch'),
    h('span', { class: 'hint' }, `This device: ${device.label}${device.touch ? ' (touch)' : ''}. Gestures are on by default on phones and tablets.`),
    field('Mobile layout', select([['auto', 'Automatic (phones and small windows)'], ['on', 'On'], ['off', 'Off']], prefs.mobile, v => setMobile(v as MobileMode))),
    h('label', { class: 'field', title: 'Pinch to zoom, two-finger drag, long press for the map or product menu, two-finger tap to zoom out. Also pinch in the Skew-T and cross sections.' }, tg, 'Touch gestures (pinch zoom, long press menus)'),
    field('Double tap on the map', select([['sample', 'Pin a sample readout'], ['zoom', 'Zoom in'], ['off', 'Nothing']], prefs.dblTap, v => { prefs.dblTap = v as DblTap; })),
    h('label', { class: 'field', title: 'With Sample on in mobile layout, a crosshair stays in the centre of the map and the readout shows what is under it; pan and zoom to move the map beneath it' }, cs, 'Sample at a fixed centre crosshair in mobile layout'),
    h('label', { class: 'field', title: 'Phones start with the side panes hidden; CAVE > Side panes shows them' }, ps, 'Hide side panes in mobile layout (phones, or when On)'),
    h('label', { class: 'field', title: 'In mobile layout a Panes tab on the left edge of the map slides the side panes out over the map, with a Hide button. Tapping a pane swaps it into the main pane and hides them again.' }, dr, 'Side panes slide out from a Panes button in mobile layout'));
  const ct = h('input', { type: 'checkbox', checked: prefs.irCloudTop, onchange: () => { prefs.irCloudTop = ct.checked; for (const d of panes()) d.redraw(); } });
  const disp = h('div', { style: 'display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--line);padding-top:8px' }, h('b', {}, 'Display'),
    h('label', { class: 'field', title: 'Mouse wheel zooms about the cursor and dragging pans. The Box zoom button (or shift-drag) draws a box to zoom to. Double-click resets.' }, z, 'Zoom in Skew-T and cross sections (wheel to zoom, drag to pan)'),
    h('label', { class: 'field', title: 'The same setting as the Box zoom button in the Skew-T and cross section bars' }, bx, 'Dragging draws a zoom box instead of panning'),
    h('label', { class: 'field', title: 'Sampling clean IR channels (10.3, 11.2, 12.3 um) also estimates cloud-top height: where the RAP (GFS outside it) temperature profile matches the brightness temperature' }, ct, 'Cloud-top height in IR satellite sample (from a model)'));
  const wn = h('input', { type: 'checkbox', checked: prefs.wwaNumber, onchange: () => { prefs.wwaNumber = wn.checked; for (const d of panes()) d.redraw(); } });
  const wt = h('input', { type: 'checkbox', checked: prefs.wwaDblText, onchange: () => { prefs.wwaDblText = wt.checked; } });
  const haz = h('div', { style: 'display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--line);padding-top:8px' }, h('b', {}, 'Watches, warnings and advisories'),
    h('label', { class: 'field', title: 'Adds the event tracking number to the sample readout and the warnings list, e.g. "OUN Tornado Warning #23 until ..."' }, wn, 'Show the watch / warning / advisory number in samples'),
    h('label', { class: 'field', title: 'With Sample on, double-click (double tap on touch screens) inside a hazard polygon to open its text product' }, wt, 'Double-click a hazard while sampling to open its text'));
  const gl = h('input', { type: 'checkbox', checked: prefs.geoHome, onchange: () => { setGeoHome(gl.checked); paintLoc(); } }), locInfo = h('span', { class: 'hint' });
  const paintLoc = () => { const l = myLoc(); locInfo.textContent = !prefs.geoHome ? 'Off: Home uses your office or home point.' : l ? `Location ${locText(l)}, found ${ageText(l.t)}.` : 'Location not found yet.'; };
  const locBox = h('div', { style: 'display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--line);padding-top:8px' }, h('b', {}, 'Location'),
    h('label', { class: 'field', title: 'Home (the ⌂ Home button, H and the scale list) centres on where this device is, from the browser, with a My Location marker on the map. The browser asks for permission the first time; it needs HTTPS or localhost.' }, gl, 'Use my location (from this browser) as home'),
    h('div', { class: 'btns' }, h('button', { onclick: () => void refreshLocation(true).then(paintLoc) }, 'Refresh my location'), locInfo));
  paintLoc();
  return h('div', { style: 'display:flex;flex-direction:column;gap:10px' }, disp, haz, locBox, touchBox);
}
async function preferences() {
  const { win: w } = win('prefs', 'Preferences', 480, 620); w.body.replaceChildren('Loading offices...', generalPrefs());
  let raobs: Site[] = []; try { if (!wfoList.length) wfoList = await json<Wfo[]>('wfos'); raobs = await cachedJson<Site[]>('raob/stations').catch(() => []); if (!sites.length) sites = await json<Site[]>('radar/sites'); } catch (e) { w.body.replaceChildren(`Could not load the office list: ${(e as Error).message}`, generalPrefs()); return; }
  let id = home?.id ?? '', rad = home?.radar ?? '', ra = home?.raob ?? '', startup = home?.startup ?? true, outline = home?.outline ?? true, hazards = home?.hazards ?? true, f = '', point: HomePoint | null = home?.point ? { ...home.point } : null;
  const list = h('div', { class: 'list' }), opts = h('div', { style: 'display:flex;flex-direction:column;gap:8px' }), find = h('input', { type: 'text', placeholder: 'Find by ID, city or state', 'aria-label': 'Find office', oninput: () => { f = find.value.toLowerCase(); draw(); } });
  const draw = () => list.replaceChildren(...wfoList.filter(x => !f || `${x.id} ${x.name}`.toLowerCase().includes(f)).map(x => h('button', { class: x.id === id ? 'on' : '', onclick: () => { id = x.id; rad = ''; ra = ''; draw(); rest(); } }, `${x.id}   ${x.name}`)));
  const chk = (l: string, v: boolean, on: (b: boolean) => void) => { const c = h('input', { type: 'checkbox', checked: v, onchange: () => on(c.checked) }); return h('label', { class: 'field' }, c, l); };
  const rest = () => { const x = wfoList.find(q => q.id === id); if (!x) { opts.replaceChildren(h('span', { class: 'hint' }, 'Choose your home office.')); save.disabled = true; return; } save.disabled = false; const rs = [...nearest(sites.filter(q => !q.tdwr), x.lon, x.lat).slice(0, 8), ...nearest(sites.filter(q => q.tdwr), x.lon, x.lat).slice(0, 4)], us = nearest(raobs, x.lon, x.lat).slice(0, 12);
    if (!rs.some(q => q.id === rad)) rad = rs[0]?.id ?? 'ktlx'; if (!us.some(q => q.id === ra)) ra = us[0]?.id ?? '';
    opts.replaceChildren(field('Home radar', select(rs.map(r => [r.id, `${r.id.toUpperCase()} ${r.name}`] as [string, string]), rad, v => { rad = v; })), us.length ? field('Home RAOB', select(us.map(r => [r.id, r.name] as [string, string]), ra, v => { ra = v; })) : h('span', { class: 'hint' }, 'RAOB list unavailable right now.'), chk('Start at my office', startup, v => { startup = v; }), chk('Outline my forecast area', outline, v => { outline = v; }), chk('Show only my office in the warnings list by default', hazards, v => { hazards = v; }), homePoint(x)); };
  /** Optional home point anywhere: typed, picked on the map, or the current view. */
  const homePoint = (x: Wfo) => {
    const box = h('div', { style: 'display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--line);padding-top:8px' });
    const paint = () => {
      const useP = h('input', { type: 'radio', name: 'hp', checked: !!point, onchange: () => { point ??= { name: '', lon: +x.lon.toFixed(3), lat: +x.lat.toFixed(3), km: 520 }; paint(); } });
      const useO = h('input', { type: 'radio', name: 'hp', checked: !point, onchange: () => { point = null; paint(); } });
      const num = (k: 'lat' | 'lon' | 'km', lab: string, step: string) => field(lab, h('input', { type: 'number', step, value: String(point![k]), style: 'width:7em', onchange: (e: Event) => { const v = +(e.target as HTMLInputElement).value; if (Number.isFinite(v)) point![k] = k === 'km' ? Math.max(20, Math.min(20000, v)) : k === 'lat' ? Math.max(-89, Math.min(89, v)) : ((v + 540) % 360) - 180; } }));
      box.replaceChildren(h('b', {}, 'Home view'), h('label', { class: 'field' }, useO, `Centre on ${x.id}`), h('label', { class: 'field' }, useP, 'Custom point'),
        ...(point ? [h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, field('Name', h('input', { type: 'text', value: point.name, placeholder: 'e.g. Tulsa', style: 'width:9em', oninput: (e: Event) => { point!.name = (e.target as HTMLInputElement).value; } })), num('lat', 'Lat', '0.01'), num('lon', 'Lon', '0.01'), num('km', 'Width km', '10')),
          h('div', { class: 'btns' }, h('button', { onclick: () => { toast('Click the map to set the home point'); w.el.style.visibility = 'hidden'; pickPoint((lo, la) => { w.el.style.visibility = ''; point = { ...point!, lon: +lo.toFixed(3), lat: +la.toFixed(3) }; paint(); }); } }, 'Pick on map'),
            h('button', { onclick: () => { const v = main.viewNow(); point = { ...point!, lon: +v.lon.toFixed(3), lat: +v.lat.toFixed(3), km: v.km }; paint(); } }, 'Use current view'))] : []));
    };
    paint(); return box;
  };
  const save = h('button', { class: 'primary', onclick: () => { const x = wfoList.find(q => q.id === id); if (!x) return; home = { ...x, radar: rad, raob: ra, startup, outline, hazards, ...(point ? { point } : {}) }; localStorage.setItem('home', JSON.stringify(home)); radar = rad; localStorage.setItem('radar', rad); outlineHome(); buildBars(); goHome(); ui(); w.close(); } }, 'Save and go there');
  w.body.replaceChildren(h('b', {}, 'Home forecast office'), find, list, opts, h('div', { class: 'btns' }, save, h('button', { disabled: !home, onclick: () => { home = null; localStorage.removeItem('home'); outlineHome(); buildBars(); ui(); w.close(); } }, 'Clear home office')), generalPrefs()); draw(); rest(); list.querySelector('.on')?.scrollIntoView({ block: 'center' });
}
// ------------------------------------------------------------ cross section
let xs: CrossSection | null = null;
function crossSection(model?: string, rsite?: string, prod?: string) {
  if (!xs) { xs = new CrossSection(() => { xs = null; ui(); }, el => mainCol.append(el), toast); xs.mount(); if (model) xs.setModel(model); xs.attach(main); if (rsite) xs.setRadar(rsite, prod); } else if (model) xs.setModel(model); else if (rsite) xs.setRadar(rsite, prod); else xs.close();
  ui();
}
// ------------------------------------------------------------ perspectives
/** Features the gateway's container turned on (RADAR3D=1 enables the 3D Radar perspective). */
let features = { radar3d: false }, perspective: 'd2d' | 'r3d' = 'd2d', r3d: Radar3D | null = null;
async function setPerspective(p: 'd2d' | 'r3d', o: { lon?: number; lat?: number } = {}) {
  if (p === 'r3d' && !features.radar3d) { toast('3D Radar is not enabled on this server (the container needs RADAR3D=1)'); return; }
  closeMenus();
  if (p === 'r3d') {
    if (!r3d) {
      try { const { Radar3D } = await import('./radar3d.ts'); r3d = new Radar3D({ sites: () => sites, toast, homeRadar: () => radar }); app.insertBefore(r3d.el, stat); }
      catch (e) { toast(`3D Radar could not start: ${(e as Error).message}`); return; }
    }
    main.looping = false;
    // The loop ends at D2D's frame when it is not showing the latest one.
    const f = main.frames[main.idx], last = main.frames[main.frames.length - 1], anchor = f && last && f !== last ? f.valid : null;
    perspective = 'r3d'; app.classList.add('p3d'); r3d.fillSites();
    if (o.lon != null && o.lat != null) r3d.focus(o.lon, o.lat);
    r3d.show({ anchor });
  } else { perspective = 'd2d'; app.classList.remove('p3d'); r3d?.hide(); for (const d of panes()) d.redraw(); }
  localStorage.setItem('perspective', perspective); buildBars(); ui();
}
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
    { label: 'Precip and Moisture', sub: [{ label: 'Precipitation Type', run: () => load(ptype(m)), off: !PT_MODELS.includes(m) }, { label: 'Precip Type and MSL Pressure', run: () => load(ptype(m), c('MSL Pressure', ['PMSL', 'EMSP', 'MMSP'], ['0.0MSL'])), off: !PT_MODELS.includes(m) }, null, it('1hr Precip', i('1hr Precip', ['TP1hr'], S)), it('3hr Precip', i('3hr Precip', ['TP3hr'], S)), it('6hr Precip', i('6hr Precip', ['TP6hr'], S)), it('Run Total Precip', i('Run Total Precip', ['TPrun'], S)), it('Precipitable Water', i('Precipitable Water', ['PW'], ['0.0EA']))] },
    { label: 'Convection', sub: [it('Composite Reflectivity', i('Composite Refl', ['CXR', 'REFC'], ['0.0EA'])), it('Surface CAPE', i('Surface CAPE', ['CAPE'], S)), it('Surface CIN', i('Surface CIN', ['CIn'], S))] },
    null, { label: 'Cross section', run: () => crossSection(m), off: !XS_MODELS.some(x => x[0] === m) }, { label: 'Sounding at point...', run: () => { toast('Click a point on the map for the sounding'); pickPoint((lo, la) => openSounding({ model: m, lat: la, lon: lo }, pickPoint)); }, off: !SND_MODELS.includes(m) },
  ];
}
/** Models whose EDEX feed has precipitation type (PTyp); others leave the item disabled. */
const PT_MODELS = ['HRRR', 'RAP13', 'NAM12', 'NAM40', 'GFS20', 'HiResW-ARW-GU', 'HiResW-FV3-GU'];
const ptype = (m: string): Spec => ({ t: 'ptype', g: G(m, 'Precip Type', [/^MRMS/.test(m) ? 'PrecipType' : 'PTyp'], /^MRMS/.test(m) ? [] : ['0.0SFC']) });
const MODELS: [string, string][] = [['GFS20', 'GFS (20 km)'], ['GFS1p0', 'GFS Global (1°)'], ['AIGFS', 'AIGFS'], ['RAP13', 'RAP (13 km)'], ['HRRR', 'HRRR'], ['NAM12', 'NAM (12 km)'], ['RRFS-NA', 'RRFS North America'], ['RTMA', 'RTMA']];
const mrms = (model: string, param: string, label: string): Item => ({ label, run: () => load({ t: 'img', g: G(model, label, [param], []) }) });
function radarMenu(id: string): Item[] {
  const p = (code: number, tilt = .5): Item => ({ label: `${RADAR[code].name}`, run: () => load({ t: 'radar', icao: id, code, tilt: RADAR[code].tilts ? tilt : 0 }) });
  const tilt = (t: number): Item => ({ label: `${t}`, sub: [p(153, t), p(154, t), p(56, t), p(159, t), p(161, t), p(163, t), p(165, t)] });
  return [{ label: 'Z + V (0.5)', run: () => { main.setPanels(2); main.loadPanel = 0; load({ t: 'radar', icao: id, code: 153, tilt: .5 }); main.loadPanel = 1; load({ t: 'radar', icao: id, code: 154, tilt: .5 }); main.loadPanel = -1; } },
    { label: 'Four Panel: Z, V, ZDR, CC (0.5)', run: () => { main.setPanels(4); [153, 154, 159, 161].forEach((c, i) => { main.loadPanel = i; load({ t: 'radar', icao: id, code: c, tilt: .5 }); }); main.loadPanel = -1; } },
    { label: 'Six Panel: Z, V, ZDR, CC, KDP, HC (0.5)', run: () => { main.setPanels(6); [153, 154, 159, 161, 163, 165].forEach((c, i) => { main.loadPanel = i; load({ t: 'radar', icao: id, code: c, tilt: .5 }); }); main.loadPanel = -1; } }, null,
    p(153), p(154), p(56), p(159), p(161), p(163), p(165), null, { label: 'Other elevations', sub: [.9, 1.5, 1.8, 2.4, 3.4].map(tilt) }, { label: 'Derived', sub: [p(37), p(134), p(135), p(177)] }, { label: 'VAD Wind Profile (VWP)', run: () => openVwp(id) }, { label: 'Storm Tracks (STI)', run: () => load({ t: 'sti', icao: id }) }, { label: 'Z + Storm Tracks', run: () => load({ t: 'radar', icao: id, code: 153, tilt: .5 }, { t: 'sti', icao: id }) }, { label: 'Radar Cross Section', sub: Object.entries(RX_PRODS).map(([k, p]) => ({ label: p.name, run: () => crossSection(undefined, id, k) })) }, null,
    { label: 'Range Rings', run: () => { const s = sites.find(x => x.id === id); if (s) void main.add(new RangeRings(s.lon, s.lat)); } }, { label: `Center on ${id.toUpperCase()}`, run: () => goRadar(id) }];
}
function tdwrMenu(id: string): Item[] {
  // TDWR elevations differ by site (0.3 to 1.0 degree lowest); products load at the lowest and Up/Down steps.
  const p = (code: number): Item => ({ label: RADAR[code].name, run: () => load({ t: 'radar', icao: id, code, tilt: 0 }) });
  return [{ label: 'Z + V (lowest tilt)', run: () => { main.setPanels(2); main.loadPanel = 0; load({ t: 'radar', icao: id, code: 180, tilt: 0 }); main.loadPanel = 1; load({ t: 'radar', icao: id, code: 182, tilt: 0 }); main.loadPanel = -1; } }, null,
    p(180), p(182), p(186), { label: 'Radar Cross Section', sub: [{ label: 'Reflectivity', run: () => crossSection(undefined, id, 'z') }, { label: 'Velocity', run: () => crossSection(undefined, id, 'v') }] }, { label: 'Composite Refl', run: () => load({ t: 'radar', icao: id, code: 37, tilt: 0 }) }, null, { label: 'Up / Down arrows step elevations', off: true }, null,
    { label: 'Range Rings', run: () => { const s = sites.find(x => x.id === id); if (s) void main.add(new RangeRings(s.lon, s.lat)); } }, { label: `Center on ${id.toUpperCase()}`, run: () => goRadar(id) }];
}
const siteMenu = (id: string) => sites.find(x => x.id === id)?.tdwr ? tdwrMenu(id) : radarMenu(id);
function goRadar(id: string) { radar = id; localStorage.setItem('radar', id); const s = sites.find(x => x.id === id); if (s) main.setScale(localScale(`Radar (${id.toUpperCase()})`, s.lon, s.lat)); buildBars(); }
/** All sixteen ABI channels. EDEX cannot return the 0.5 km red visible except on Meso sectors. */
const SATCH: [string, string][] = [['CH-01-0.47um', 'Ch 1 Blue Visible (0.47µ)'], ['CH-02-0.64um', 'Ch 2 Red Visible (0.64µ)'], ['CH-03-0.87um', 'Ch 3 Veggie (0.86µ)'], ['CH-04-1.38um', 'Ch 4 Cirrus (1.37µ)'], ['CH-05-1.61um', 'Ch 5 Snow/Ice (1.6µ)'], ['CH-06-2.25um', 'Ch 6 Cloud Particle Size (2.2µ)'], ['CH-07-3.90um', 'Ch 7 Shortwave IR (3.9µ)'], ['CH-08-6.19um', 'Ch 8 Upper Water Vapor (6.2µ)'],
  ['CH-09-6.95um', 'Ch 9 Mid Water Vapor (6.9µ)'], ['CH-10-7.34um', 'Ch 10 Low Water Vapor (7.3µ)'], ['CH-11-8.50um', 'Ch 11 Cloud-Top Phase (8.4µ)'], ['CH-12-9.61um', 'Ch 12 Ozone (9.6µ)'], ['CH-13-10.35um', 'Ch 13 Clean IR (10.3µ)'], ['CH-14-11.20um', 'Ch 14 IR (11.2µ)'], ['CH-15-12.30um', 'Ch 15 Dirty IR (12.3µ)'], ['CH-16-13.30um', 'Ch 16 CO2 IR (13.3µ)']];
const QUICK: [string, string][] = [['CH-13-10.35um', 'IR Window'], ['CH-02-0.64um', 'Visible'], ['CH-09-6.95um', 'Water Vapor (mid)']];
/** Derived (Level 2) products; each sector lists only those EDEX holds for it. */
const SATDER: [string, string][] = [['CTH', 'Cloud Top Height'], ['CTT', 'Cloud Top Temperature'], ['CTP', 'Cloud Top Pressure'], ['ACTP', 'Cloud Top Phase'], ['COD', 'Cloud Optical Depth'], ['CPSD', 'Cloud Particle Size'], ['CSM', 'Clear Sky Mask'], ['TPW', 'Total Precipitable Water'], ['CAPE', 'CAPE'], ['LI', 'Lifted Index'], ['KI', 'K Index'], ['SI', 'Showalter Index'], ['TT', 'Total Totals'],
  ['LST', 'Land Surface Temperature'], ['SST', 'Sea Surface Temperature'], ['IFR_Fog_Prob', 'IFR Probability'], ['LIFR_Fog_Prob', 'LIFR Probability'], ['MVFR_Fog_Prob', 'MVFR Probability'], ['Fog_Depth', 'Fog Depth'], ['goes_rrqpe', 'Rainfall Rate (QPE)'], ['FDC Temp', 'Fire Temperature'], ['FDC Power', 'Fire Radiative Power'], ['Fire_Mask', 'Fire Mask'], ['AOD', 'Aerosol Optical Depth'], ['Smoke', 'Smoke Detection'], ['Dust', 'Dust Detection']];
const satParams = new Map<string, string[]>();
const satHas = (sec: string, p: string) => { const l = satParams.get(sec); if (!l) { void cachedJson<string[]>('sat/params' + q({ sector: sec })).then(x => satParams.set(sec, x)).catch(() => { }); return true; } return l.includes(p); };
const RGB_FOR: Record<string, string[]> = { MESO: ['geocolor', 'daycloudphase', 'airmass', 'nightmicro', 'firetemp', 'dust'], CONUS: ['geocolor', 'airmass', 'nightmicro', 'firetemp', 'dust'] };
function satSec(sec: string, name: string): Item {
  const ch = (p: string, l: string) => load({ t: 'sat', sector: sec, param: p, label: `${name} ${l}` }), kind = /MESO/.test(sec) ? 'MESO' : /CONUS/.test(sec) ? 'CONUS' : '';
  const goes = /^[EW](CONUS|MESO|FD)/.test(sec), red = sec.includes('MESO') || !goes;
  const rgbs = (RGB_FOR[kind] ?? []).map((k): Item => ({ label: SAT_RGB[k], run: () => load({ t: 'rgb', sector: sec, rgb: k, label: `${name} ${SAT_RGB[k].replace(/ \(.*/, '')}` }) }));
  if (!goes) return { label: name, sub: () => (satParams.get(sec) ?? (satHas(sec, ''), SATCH.map(x => x[0]))).map((p): Item => ({ label: SATCH.find(x => x[0] === p)?.[1] ?? p, run: () => ch(p, SATCH.find(x => x[0] === p)?.[1] ?? p) })) };
  return { label: name, sub: () => [...QUICK.filter(([p]) => red || p !== 'CH-02-0.64um').map(([p, l]) => ({ label: l, run: () => ch(p, l) })),
    ...(rgbs.length ? [null, ...rgbs, ...(kind === 'CONUS' ? [{ label: 'GeoColor red is approximated here (EDEX lacks CONUS 0.64µ)', off: true } as Item] : [])] : []), null,
    { label: 'All ABI Channels', sub: SATCH.filter(([p]) => red || p !== 'CH-02-0.64um').map(([p, l]) => ({ label: l, run: () => ch(p, l) })) },
    { label: 'Derived Products', sub: () => SATDER.filter(([p]) => satHas(sec, p)).map(([p, l]) => ({ label: l, run: () => ch(p, l) })) }] };
}
function satelliteMenu(): Item[] {
  return [{ label: 'GOES-East (GOES-19)', off: true }, satSec('ECONUS', 'GOES-East CONUS'), satSec('EMESO-1', 'GOES-East Meso 1'), satSec('EMESO-2', 'GOES-East Meso 2'), satSec('EFD', 'GOES-East Full Disk'), satSec('PRREGI', 'Puerto Rico Regional'), null,
    { label: 'GOES-West (GOES-18)', off: true }, satSec('WCONUS', 'GOES-West CONUS'), satSec('WMESO-1', 'GOES-West Meso 1'), satSec('WMESO-2', 'GOES-West Meso 2'), satSec('WFD', 'GOES-West Full Disk'), satSec('AKREGI', 'Alaska Regional'), null,
    { label: 'Polar Composites', sub: [satSec('Arctic', 'Arctic'), satSec('Antarctic', 'Antarctic')] }, null, glmSec('EFD', 'GOES-East'), glmSec('WFD', 'GOES-West'), null,
    { label: 'GeoColor and RGBs are built by the gateway from several channels; the first frames take a while', off: true }];
}
const GLM: [string, string][] = [['GLM_Flash_Extent_Density', 'Flash Extent Density (1 min)'], ['GLM_Flash_Extent_Density_w5u1', 'Flash Extent Density (5 min)'], ['GLM_Minimum_Flash_Area', 'Minimum Flash Area (1 min)'], ['GLM_Minimum_Flash_Area_w5u1', 'Minimum Flash Area (5 min)'], ['GLM_Total_Optical_Energy_tile', 'Total Optical Energy (1 min)'], ['GLM_Total_Optical_Energy_w5u1_tile', 'Total Optical Energy (5 min)']];
/** GLM gridded lightning; EDEX carries it in the full disk sectors only. */
const glmSec = (sec: string, name: string): Item => ({ label: `${name} GLM Lightning`, sub: GLM.map(([p, l]) => ({ label: l, run: () => load({ t: 'sat', sector: sec, param: p, label: `${name} GLM ${l}` }) })) });
// ------------------------------------------------------------ surface analysis
const MSL = ['PMSL', 'MMSP', 'EMSP'], SFC_MODELS: [string, string][] = [['RAP13', 'RAP'], ['HRRR', 'HRRR'], ['NAM12', 'NAM 12 km'], ['GFS20', 'GFS'], ['RRFS-NA', 'RRFS'], ['AIGFS', 'AIGFS']];
const anl = (t: 'con' | 'img' | 'barb', model: string, label: string, params: string[], levels: string[]): Spec => ({ t, g: G(model, label, params, levels), mode: 'Analysis loop' });
const mslp = (m: string) => anl('con', m, 'MSLP Analysis', MSL, ['0.0MSL']);
const rtma = (t: 'con' | 'img' | 'barb', label: string, params: string[], levels: string[]): Item => ({ label, run: () => load({ t, g: G('RTMA', label, params, levels) }) });
function surfaceMenu(): Item[] {
  const per = (f: (m: string) => Spec[]): Item[] => SFC_MODELS.filter(([m]) => models.includes(m)).map(([m, l]) => ({ label: l, run: () => load(...f(m)) }));
  return [{ label: 'METAR Station Plot', run: () => load({ t: 'metar' }) }, { label: 'Active Warnings', run: () => load({ t: 'warn', f: 'short' }) }, { label: 'All Watches, Warnings, Advisories', run: () => load({ t: 'warn', f: 'all' }) }, null,
    { label: 'Surface Analysis: METAR + RAP MSLP', run: () => load({ t: 'metar' }, mslp('RAP13')) },
    { label: 'MSLP Analysis', sub: () => per(m => [mslp(m)]) },
    { label: 'MSLP and 1000-500mb Thickness', sub: () => per(m => [mslp(m), anl('con', m, '1000-500mb Thickness', ['GH'], ['1000.0_500.0MB'])]) },
    { label: 'MSLP, 2m Temp and 10m Wind', sub: () => per(m => [anl('img', m, '2m Temp', ['T'], ['2.0FHAG']), mslp(m), anl('barb', m, '10m Wind (kt)', ['Wind'], ['10.0FHAG'])]) }, null,
    { label: 'Precipitation Type', sub: () => [{ label: 'Observed (MRMS)', run: () => load(ptype('MRMS_1000')) }, null, ...PT_MODELS.filter(m => models.includes(m)).map(m => ({ label: MODELS.find(x => x[0] === m)?.[1] ?? m, run: () => load(ptype(m)) }))] }, null,
    { label: 'SPC', sub: () => spcMenu() }, { label: 'WPC', sub: () => wpcMenu() }, null,
    { label: 'RTMA Analysis', sub: [rtma('img', '2m Temp', ['T'], ['2.0FHAG']), rtma('con', '2m Temp', ['T'], ['2.0FHAG']), rtma('img', '2m Dewpoint', ['DpT'], ['2.0FHAG']), rtma('con', '2m Dewpoint', ['DpT'], ['2.0FHAG']), rtma('img', 'Surface Theta-E', ['Sfc Theta-E'], ['0.0SFC']),
      rtma('barb', '10m Wind (kt)', ['Wind'], ['10.0FHAG']), rtma('img', 'Wind Gust', ['WGS'], ['10.0FHAG', '0.0SFC']), rtma('img', 'Visibility', ['Vis'], ['0.0SFC']), rtma('img', 'Total Cloud Cover', ['TCC'], ['0.0EA']), rtma('con', 'Surface Pressure', ['P'], ['0.0SFC'])] }];
}
const spcItem = (day: number, kind: string): Item => ({ label: `Day ${day} ${SPC_KINDS[kind]}`, run: () => load({ t: 'spc', day, kind }) });
function spcMenu(): Item[] {
  return [spcItem(1, 'cat'), spcItem(1, 'torn'), spcItem(1, 'wind'), spcItem(1, 'hail'), { label: 'Day 1 Significant', sub: [spcItem(1, 'sigtorn'), spcItem(1, 'sigwind'), spcItem(1, 'sighail')] }, null,
    spcItem(2, 'cat'), spcItem(2, 'torn'), spcItem(2, 'wind'), spcItem(2, 'hail'), null, spcItem(3, 'cat'), spcItem(3, 'prob'), null,
    { label: 'Mesoscale Discussions', run: () => load({ t: 'md' }) }, { label: 'Tornado and Severe Thunderstorm Watches', run: () => load({ t: 'warn', f: 'watch' }) }, null,
    { label: 'Day 1 Outlook + Watches + MDs', run: () => load({ t: 'spc', day: 1, kind: 'cat' }, { t: 'warn', f: 'watch' }, { t: 'md' }) }, { label: 'Outlooks and discussions come from spc.noaa.gov', off: true }];
}
const wpcQ = (p: string, l: string): Item => ({ label: l, run: () => load({ t: 'img', g: G('HPCqpfNDFD', `WPC ${l}`, [p], ['0.0SFC']) }) });
function wpcMenu(): Item[] {
  return [{ label: 'Surface Fronts and Pressure Centers', run: () => load({ t: 'fronts' }) }, { label: 'Fronts + METAR + RAP MSLP', run: () => load({ t: 'metar' }, mslp('RAP13'), { t: 'fronts' }) }, null,
    wpcQ('TP6hr', '6hr QPF'), wpcQ('TP24hr', '24hr QPF'), wpcQ('TP72hr', '72hr QPF'), wpcQ('TP120hr', '5-day QPF'), wpcQ('TP168hr', '7-day QPF'), wpcQ('PPFFG', 'Prob. of exceeding flash flood guidance'), null,
    { label: 'Fronts come from wpc.ncep.noaa.gov; QPF from EDEX', off: true }];
}
// ------------------------------------------------------------ upper air station plots
const UA_ANL: [string, string][] = [['RAP13', 'RAP'], ['GFS20', 'GFS']];
function uaMenu(): Item[] {
  const ua = (p: number): Spec => ({ t: 'ua', p }), L = (p: number) => [`${p}.0MB`];
  const extra = (m: string, p: number): Spec[] => p >= 500 ? [anl('con', m, `${p}mb Temp Analysis`, ['T'], L(p))] : p <= 300 && p >= 200 ? [anl('img', m, `${p}mb Isotach Analysis`, ['wSp'], L(p))] : [];
  return [...UA_LEVELS.map((p): Item => ({ label: `${p} mb`, sub: [
    { label: 'Station Plot', run: () => load(ua(p)) }, null,
    ...UA_ANL.filter(([m]) => models.includes(m)).flatMap(([m, n]): Item[] => [
      { label: `Plot + ${n} Height Analysis`, run: () => load(ua(p), anl('con', m, `${p}mb Height Analysis`, ['GH'], L(p))) },
      ...(extra(m, p).length ? [{ label: `Plot + ${n} Height and ${p >= 500 ? 'Temp' : 'Isotach'} Analysis`, run: () => load(ua(p), anl('con', m, `${p}mb Height Analysis`, ['GH'], L(p)), ...extra(m, p)) }] : [])]),
  ] })), null, { label: 'Plots are 00Z/12Z RAOBs from EDEX; analyses load as an analysis loop', off: true }];
}
/** Switch default colour tables; products whose table was not chosen by hand follow. */
function useCmapSet(v: CmapSet) {
  setCmapSet(v);
  for (const d of [main, ...sides]) { for (const r of d.res) if (r.style && !r.userStyle) r.style.cmap = swapCmap(r.style.cmap); d.redraw(); }
  toast(v === 'modern' ? 'Modern colour tables for reflectivity, velocity and water vapor' : 'Classic AWIPS colour tables');
}
const REGION: Record<string, string> = { p: 'Pacific and Alaska', r: 'Overseas', t: 'Caribbean' };
function stationMenu(): Item[] { const by = new Map<string, Site[]>(); for (const s of sites) { const k = s.tdwr ? 'TDWR (terminal)' : s.id[0] === 'k' ? `K${s.id[1].toUpperCase()}` : REGION[s.id[0]] ?? 'Other'; (by.get(k) ?? by.set(k, []).get(k)!).push(s); } return [...by].sort((a, b) => +a[0].startsWith('TDWR') - +b[0].startsWith('TDWR')).map(([k, l]) => ({ label: k, sub: l.map(s => ({ label: `${s.id.toUpperCase()}  ${s.name}`, sub: () => [...siteMenu(s.id), null, { label: 'Make local radar', run: () => goRadar(s.id) }] })) })); }
function perspectiveItem(): Item {
  return { label: 'Perspective', sub: () => [{ label: 'D2D', on: () => perspective === 'd2d', run: () => void setPerspective('d2d') }, ...(features.radar3d ? [{ label: '3D Radar', on: () => perspective === 'r3d', run: () => void setPerspective('r3d') }] : []), { label: 'GFE (not implemented)', off: true }, { label: 'NCP (not implemented)', off: true }] };
}
function menus(): [string, () => Item[]][] {
  if (perspective === 'r3d' && r3d) return r3d.menus(() => [perspectiveItem(), { label: 'Preferences...', run: () => void preferences() }, null, { label: 'Keyboard, mouse and touch...', run: help }, { label: 'About...', run: about }]);
  const scale = (s: Scale): Item => ({ label: s.name, on: () => main.scale.name === s.name, run: () => main.setScale(s) });
  return [
    ['CAVE', () => [perspectiveItem(), { label: 'Preferences...', run: () => void preferences() }, { label: 'Product Browser...', run: volumeBrowser }, ...(edexMulti ? [{ label: 'EDEX Server...', run: () => void openEdexPicker() }] : []), { label: 'Side panes', on: () => drawerOn() ? work.classList.contains('dopen') : !work.classList.contains('nosides'), run: () => { if (drawerOn()) drawer(!work.classList.contains('dopen')); else work.classList.toggle('nosides'); } }, null, { label: 'Keyboard, mouse and touch...', run: help }, { label: 'About...', run: about }]],
    ['File', () => [{ label: 'New Map (clear)', run: () => { main.clear(); main.setPanels(1); } }, { label: 'Clear All Panes', run: clearAll }, { label: 'Reload All Products', run: () => void reloadAll() }, null,
      { label: 'Procedures...', run: procedures }, { label: 'Restore Last Session', off: !localStorage.getItem('session'), run: () => void restoreSession() }, { label: 'Restore Last Session at Startup', on: () => localStorage.getItem('restoreAtStart') === '1', run: () => localStorage.setItem('restoreAtStart', localStorage.getItem('restoreAtStart') === '1' ? '0' : '1') }, null,
      { label: 'Cache...', run: () => void cacheDialog() }, { label: 'Reset CAVE...', run: resetAll }, null, { label: 'Export Image (PNG)', run: exportPng }]],
    ['View', () => [{ label: 'Zoom In', run: () => main.zoom(.7), key: '+' }, { label: 'Zoom Out', run: () => main.zoom(1.4), key: '-' }, { label: 'Reset View', run: () => main.setScale(main.scale), key: 'R' }, null, { label: 'Panel Layout', sub: () => layoutItems(main) }, null, { label: 'Scales', sub: [...SCALES.map(scale), null, { label: prefs.geoHome ? 'My location' : home ? (home.point ? homeName() : `Home office (${home.id})`) : 'Set home office...', run: goHome, key: 'H' }, { label: `Local radar (${radar.toUpperCase()})`, run: () => goRadar(radar) }] }, null, { label: 'Use My Location as Home', on: () => prefs.geoHome, run: () => setGeoHome(!prefs.geoHome) }, { label: 'Refresh My Location', off: !prefs.geoHome, run: () => void refreshLocation(true) }, null, { label: 'Mobile Layout', sub: () => ([['auto', 'Automatic'], ['on', 'On'], ['off', 'Off']] as [MobileMode, string][]).map(([v, l]) => ({ label: l, on: () => prefs.mobile === v, run: () => setMobile(v) })) }]],
    ['Options', () => [{ label: 'Sampling', on: () => main.sampling, run: () => { main.sampling = !main.sampling; main.redraw(); ui(); }, key: 'S' }, { label: 'Image Properties...', run: imageProps, key: 'Ctrl+I' }, { label: 'IR Cloud-Top Height in Sample', on: () => prefs.irCloudTop, run: () => { prefs.irCloudTop = !prefs.irCloudTop; for (const d of panes()) d.redraw(); toast(`Model cloud-top height in IR samples ${prefs.irCloudTop ? 'on' : 'off'}`); } }, { label: 'WFO Text Products from NWS API', on: () => prefs.nwsText, run: () => { prefs.nwsText = !prefs.nwsText; toast(prefs.nwsText ? 'Text Products can also fetch local WFO products from api.weather.gov' : 'Text Products use EDEX only'); } }, { label: 'Hazard Number in Sample', on: () => prefs.wwaNumber, run: () => { prefs.wwaNumber = !prefs.wwaNumber; for (const d of panes()) d.redraw(); toast(`Watch / warning / advisory numbers in samples ${prefs.wwaNumber ? 'on' : 'off'}`); } }, { label: 'Double-click Hazard for Text', on: () => prefs.wwaDblText, run: () => { prefs.wwaDblText = !prefs.wwaDblText; toast(`Double-click a hazard while sampling to open its text: ${prefs.wwaDblText ? 'on' : 'off'}`); } }, { label: 'Zoom in Skew-T / Cross Section', on: () => prefs.plotZoom, run: () => { prefs.plotZoom = !prefs.plotZoom; toast(`Skew-T and cross section zoom ${prefs.plotZoom ? 'on' : 'off'}`); } }, { label: 'Wind Display (new products)', sub: () => WIND_STYLES.map(([v, l]) => ({ label: l, on: () => windDefault === v, run: () => { setWindDefault(v); toast(`New wind products load as ${l.toLowerCase()}; change one with its legend menu`); } })) }, { label: 'Warning Fill (new products)', sub: () => WARN_FILLS.map(([v, l]) => ({ label: l, on: () => warnFillDefault === v, run: () => { setWarnFillDefault(v); for (const d of [main, ...sides]) { for (const r of d.res) if (r instanceof Warnings) r.fill = v; d.redraw(); } } })) }, { label: 'Color Tables', sub: () => ([['modern', 'Modern (default)'], ['classic', 'Classic AWIPS']] as [CmapSet, string][]).map(([v, l]) => ({ label: l, on: () => cmapSet === v, run: () => useCmapSet(v) })) }, { label: 'Loop Properties...', run: loopProps, key: 'Ctrl+L' }, null, { label: 'Time Match Basis', sub: () => basisMenu(main) }, { label: 'Lazy Time Matching', on: () => main.lazy, run: () => { main.lazy = !main.lazy; main.redraw(); ui(); } }, { label: 'Load Mode', sub: LOAD_MODES.map(m => ({ label: m, on: () => main.mode === m, run: () => { void main.setMode(m); ui(); } })) }, { label: 'Refresh data now', run: () => void main.refreshAll(), key: 'F' }]],
    ['Tools', () => [{ label: 'WarnGen (practice)', run: () => openWarnGen(main, home?.id) }, { label: 'Cross Section', on: () => !!xs, run: () => crossSection(), key: 'X' }, { label: 'NSHARP Soundings', run: () => nsharp() }, { label: 'Text Products...', run: () => openTextProducts(home?.id) }, { label: 'Volume Browser', run: volumeBrowser }, { label: 'Warnings List...', run: () => void warnList() }, { label: 'Range Rings at center', run: () => { const [a, b] = main.llAt(main.el.clientWidth / 2, main.el.clientHeight / 2); void main.add(new RangeRings(a, b)); } }]],
    ['Models', () => [{ label: 'Volume Browser...', run: volumeBrowser }, null, ...MODELS.filter(m => models.includes(m[0])).map(([id, l]) => ({ label: l, sub: () => modelMenu(id) }))]],
    ['Surface', surfaceMenu],
    ['Upper Air', () => [{ label: 'RAOB Station Plots', sub: uaMenu() }, null, { label: home ? 'Home RAOB' : 'RAOB at KOUN', run: () => nsharp() }, { label: 'Nearest RAOB to map center', run: () => void nearestRaob() }, null, ...SND_MODELS.map(m => ({ label: `${m} sounding at point...`, run: () => { toast('Click a point on the map for the sounding'); pickPoint((lo, la) => openSounding({ model: m, lat: la, lon: lo }, pickPoint)); } }))]],
    ['Satellite', satelliteMenu],
    [radar, () => [{ label: `${radar.toUpperCase()} ${sites.find(s => s.id === radar)?.name ?? ''}`, off: true }, null, ...siteMenu(radar)]],
    ['Radar', () => [...stationMenu(), null, { label: 'CONUS Composite (MRMS)', run: () => load({ t: 'img', g: G('MRMS_1000', 'Composite Reflectivity', ['MergedReflectivityQCComposite', 'MergedReflectivityComposite'], []) }) }]],
    ['MRMS', () => [{ label: 'Reflectivity', sub: [mrms('MRMS_1000', 'MergedReflectivityQCComposite', 'Composite Reflectivity (QC)'), mrms('MRMS_1000', 'MergedReflectivityComposite', 'Composite Reflectivity'), mrms('MRMS_1000', 'MergedBaseReflectivityQC', 'Base Reflectivity (QC)'), mrms('MRMS_1000', 'ReflectivityAtLowestAltitude', 'Lowest Altitude Reflectivity'), mrms('MRMS_1000', 'SeamlessHSR', 'Seamless HSR')] }, { label: 'Severe', sub: [mrms('MRMS_1000', 'MESH', 'MESH'), mrms('MRMS_1000', 'MESHTrack60min', 'MESH Track 60 min'), mrms('MRMS_1000', 'MRMSVIL', 'VIL'), mrms('MRMS_1000', 'EchoTop18', '18 dBZ Echo Top'), mrms('MRMS_1000', 'EchoTop50', '50 dBZ Echo Top')] }, { label: 'Precipitation', sub: [mrms('MRMS_1000', 'PrecipRate', 'Precip Rate'), mrms('MRMS_1000', 'MultiSensorP2QPE01H', '1hr QPE (multi-sensor)'), mrms('MRMS_1000', 'MultiSensorP2QPE06H', '6hr QPE (multi-sensor)'), mrms('MRMS_1000', 'MultiSensorP2QPE24H', '24hr QPE (multi-sensor)'), mrms('MRMS_1000', 'RadarOnlyQPE01H', '1hr QPE (radar only)'), null, { label: 'Precipitation Type (surface flag)', run: () => load(ptype('MRMS_1000')) }] }]],
    ['Maps', () => [...Object.entries(MAP_STYLES).map(([t, m]) => { const have = () => main.res.find(r => r instanceof MapRes && r.table === t); return { label: m[0], on: () => !!have(), run: () => { const r = have(); if (r) main.remove(r); else load({ t: 'map', table: t }); } }; }), null,
      ...(Object.keys(SITE_LAYERS) as SiteKind[]).map(k => { const have = () => main.res.find(r => r instanceof SiteLayer && r.k === k); return { label: `${SITE_LAYERS[k][0]} (click for ${k === 'raob' ? 'sounding' : 'base reflectivity'})`, on: () => !!have(), run: () => { const r = have(); if (r) main.remove(r); else load({ t: 'sites', k }); } }; })]],
  ];
}
function buildBars() {
  const ms = menus();
  bar.replaceChildren(...ms.map(([n, f]) => { const b = h('button', { class: 'mb', role: 'menuitem' }, n); const op = () => { closeMenus(); b.classList.add('open'); const r = b.getBoundingClientRect(); menu(f(), r.left, r.bottom); }; b.onclick = op; b.onpointerenter = () => { if (bar.querySelector('.open') && !b.classList.contains('open')) op(); }; return b; }));
}
// ------------------------------------------------------------ toolbar and status
const xbtn = h('button', { title: 'Cross section (X)', onclick: () => crossSection() }, 'Cross Section'), fl = h('span', { class: 'frame' }), play = h('button', { title: 'Loop (Page Up)', onclick: () => { main.looping = !main.looping; ui(); } }), samp = h('button', { onclick: () => { main.sampling = !main.sampling; main.redraw(); ui(); } }, 'Sample'), scaleSel = h('select', { title: 'Scale', 'aria-label': 'Scale' }), modeSel = select(LOAD_MODES, 'Valid time seq', v => { void main.setMode(v as LoadMode); }), frameSel = select(['1', '4', '8', '12', '16', '24', '32', '48', '64'], '12', v => void main.setFrames(+v));
modeSel.title = 'Load mode for new products'; frameSel.title = 'Number of frames';
scaleSel.onchange = () => { const s = SCALES.find(x => x.name === scaleSel.value); if (s) main.setScale(s); else if (homeScale() && scaleSel.value === homeName()) goHome(); else goRadar(radar); };
const lay = (n: number, cols: number) => { const g = h('span', { class: 'lay' }); g.style.gridTemplateColumns = `repeat(${cols},1fr)`; for (let i = 0; i < n; i++) g.append(h('i')); return g; };
const pbtn = LAYOUTS.map(([n, cols, l]) => h('button', { title: `${l} layout`, 'aria-label': `${l} layout`, onclick: () => { main.setPanels(n); ui(); } }, lay(n, cols)));
/** Compact layout (phones, and windows under 600 px wide or 500 px tall): frame stepping and Sample stay on one row; the rest folds under ⋯. */
const more = <T extends HTMLElement>(...els: T[]) => { els.forEach(e => e.classList.add('more')); return els; };
const moreBtn = h('button', { class: 'morebtn', title: 'More tools', 'aria-label': 'More tools', 'aria-expanded': 'false', onclick: () => { const on = tool.classList.toggle('expanded'); moreBtn.setAttribute('aria-expanded', String(on)); moreBtn.classList.toggle('on', on); } }, '⋯');
const stepBtn = (t: string, l: string, f: () => void) => h('button', { title: l, 'aria-label': l, onclick: f }, t);
tool.append(...more(h('button', { title: 'Home office (H)', onclick: () => goHome() }, '⌂ Home'), scaleSel, h('button', { onclick: () => main.clear() }, 'Clear'), h('span', { class: 'sep' }), modeSel, frameSel, h('span', { class: 'sep' }),
  stepBtn('⏮', 'First frame', () => stop(() => main.setFrame(0)))), stepBtn('◀', 'Previous frame (Left)', () => stop(() => main.setFrame(main.idx - 1))), play,
  stepBtn('▶', 'Next frame (Right)', () => stop(() => main.setFrame(main.idx + 1))), ...more(stepBtn('⏭', 'Last frame', () => stop(() => main.setFrame(main.frames.length - 1)))), fl, samp, moreBtn,
  ...more(h('span', { class: 'sep' }), ...pbtn, h('span', { class: 'sep' }), h('button', { onclick: () => imageProps() }, 'Image'), h('span', { class: 'sep' }), h('button', { onclick: () => openWarnGen(main, home?.id) }, 'WarnGen'), h('button', { onclick: () => nsharp() }, 'NSHARP'), h('button', { title: 'Text products: discussions, outlooks, watches and advisories', onclick: () => openTextProducts(home?.id) }, 'Text'), h('button', { onclick: () => volumeBrowser() }, 'Browser'), xbtn));
let compact = false;
/** Mobile layout now: the preference, or in Automatic, a phone or a small window. */
const mobileNow = () => prefs.mobile === 'on' || (prefs.mobile === 'auto' && (device.kind === 'phone' || innerWidth < 600 || innerHeight < 500));
/** Side panes start hidden in mobile layout on a phone (or whenever mobile layout is forced on). */
const mobileSides = () => prefs.phoneNoSides && prefs.mobile !== 'off' && (device.kind === 'phone' || prefs.mobile === 'on');
function setMobile(v: MobileMode) { prefs.mobile = v; setCompact(); work.classList.toggle('nosides', mobileSides()); drawerMode(); for (const d of panes()) d.redraw(); }
// ---- side pane drawer (mobile layout, with the preference on): the side panes slide out over the map
const drawerBtn = h('button', { class: 'drawerbtn', title: 'Show the side panes', 'aria-label': 'Show the side panes', 'aria-expanded': 'false', onclick: () => drawer(true) }, h('span', {}, '▸'), h('span', { class: 'dlabel' }, 'Panes'));
const drawerScrim = h('div', { class: 'drawerscrim', 'aria-hidden': 'true', onclick: () => drawer(false) });
const drawerHead = h('div', { class: 'drawerhead' }, h('b', {}, 'Side panes'), h('span', { class: 'hint' }, 'Tap one to swap it into the main pane'), h('button', { class: 'drawerhide', title: 'Hide the side panes', 'aria-label': 'Hide the side panes', onclick: () => drawer(false) }, 'Hide ✕'));
const drawerOn = () => compact && prefs.sideDrawer;
/** Apply drawer mode (or leave it) after a layout or preference change. */
function drawerMode() { const on = drawerOn(); work.classList.toggle('drawer', on); if (!on) drawer(false); }
/** Open or close the drawer; closing returns focus to its button. */
function drawer(open: boolean) {
  const was = work.classList.contains('dopen'); work.classList.toggle('dopen', open && drawerOn()); const now = work.classList.contains('dopen');
  drawerBtn.setAttribute('aria-expanded', String(now)); sideEl.setAttribute('aria-hidden', String(drawerOn() && !now));
  if (now && !was) { for (const d of sides) d.redraw(); (drawerHead.querySelector('.drawerhide') as HTMLElement).focus({ preventScroll: true }); } else if (was && !now && drawerOn()) drawerBtn.focus({ preventScroll: true });
}
function setCompact() { const c = mobileNow(); if (c === compact) return; compact = c; document.documentElement.classList.toggle('compact', c); if (!c) tool.classList.remove('expanded'); ui(); }
addEventListener('resize', () => { setCompact(); drawerMode(); });
function stop(f: () => void) { main.looping = false; f(); ui(); }
let uiQ = false; function ui() { if (!uiQ) { uiQ = true; requestAnimationFrame(() => { uiQ = false; drawUi(); }); } }
function drawUi() {
  const fixed = compact && prefs.centreSample; for (const d of panes()) { const f = fixed && d === main; if (d.fixedSample !== f) { d.fixedSample = f; d.redraw(); } }
  samp.title = fixed ? 'Sample at the centre crosshair: pan and zoom to move the map under it (S)' : 'Sampling (S)';
  play.textContent = compact ? (main.looping ? '⏸' : '⟳') : main.looping ? '⏸ Stop' : '⟳ Loop'; play.classList.toggle('on', main.looping); samp.classList.toggle('on', main.sampling); pbtn.forEach((b, i) => b.classList.toggle('on', main.panels === LAYOUTS[i][0]));
  const f = main.frames[main.idx]; fl.textContent = f ? compact ? `${main.idx + 1}/${main.frames.length} ${new Date(f.valid).toISOString().slice(11, 16).replace(':', '')}Z` : `${main.idx + 1}/${main.frames.length}  ${zlabel(f.valid)}` : compact ? 'No data' : 'No products loaded';
  xbtn.classList.toggle('on', !!xs); xs?.follow(); soundingFollow(f?.valid); const names = [...SCALES.map(s => s.name), ...(homeScale() ? [homeName()] : []), `Radar (${radar.toUpperCase()})`]; if (![...SCALES.map(s => s.name), ''].includes(main.scale.name) && !names.includes(main.scale.name)) names.push(main.scale.name); if ([...scaleSel.options].map(o => o.value).join() !== names.join()) scaleSel.replaceChildren(...names.map(n => h('option', { value: n }, n))); scaleSel.value = main.scale.name; modeSel.value = main.mode; frameSel.value = String(main.nFrames);
  const [a, b] = main.progress(); sLoad.textContent = b && a < b ? `Loading ${a}/${b} frames` : net.busy ? `Loading (${net.busy})` : 'Load log'; sLoad.classList.toggle('idle', !(b && a < b) && !net.busy); activityTick();
}
setInterval(() => { const d = new Date(); sClock.textContent = `${d.toISOString().slice(11, 19)}Z ${zlabel(+d).slice(-9)}`; ui(); }, 1000);
/** Several EDEX servers to pick from (enable_multiple_edex_endpoints=yes on the gateway). */
let edexMulti = false;
async function ping() { try { const s = await json<{ ok: boolean; host: string; label?: string; multi?: boolean; error?: string }>('status'); edexMulti = !!s.multi; const name = s.label && s.label !== s.host ? `${s.label} (${s.host})` : s.host;
  sConn.replaceChildren(h('i', { class: `dot ${s.ok ? 'ok' : 'bad'}` }), h('span', { class: s.ok ? 'host' : '' }, s.ok ? name : `EDEX unreachable: ${name}`), ...(edexMulti ? [h('span', { class: 'edexsw' }, ' ▾')] : []));
  sConn.title = (s.error ?? (s.ok ? `Connected to ${name}` : '')) + (edexMulti ? '\nClick to pick another EDEX server' : ''); sConn.classList.toggle('edexpick', edexMulti); sConn.onclick = edexMulti ? () => void openEdexPicker() : null; return s.ok; } catch { sConn.replaceChildren(h('i', { class: 'dot bad' }), 'Gateway not running'); return false; } }
// ------------------------------------------------------------ panes
function wire(d: Display) {
  d.onChange = () => { if (d === main) ui(); }; d.onStatus = t => { if (d === main) toast(t); }; d.onHover = ll => { if (d === main) sLL.textContent = ll && Number.isFinite(ll[0]) ? `${Math.abs(ll[1]).toFixed(3)}${ll[1] < 0 ? 'S' : 'N'} ${Math.abs(ll[0]).toFixed(3)}${ll[0] < 0 ? 'W' : 'E'}` : ''; };
  d.onLegendMenu = (r, x, y) => menu(resMenu(d, r), x, y); d.onDouble = (lo, la) => hazardText(d, lo, la); d.onMapMenu = (x, y, p, ll) => menu(mapMenu(d, p, ll), x, y); d.onPoint = (lo, la, px) => { if (pickCb) { const f = pickCb; pickCb = null; main.el.classList.remove('picking'); f(lo, la); } else if (!stormClick(d, px)) siteClick(d, px); };
}
function pickPoint(cb: (lo: number, la: number) => void) { pickCb = cb; }
/** Click a storm to select it (again to drop it); its path's places open in a window. */
function stormClick(d: Display, px: [number, number]) {
  for (const r of [...d.res].reverse()) {
    if (!(r instanceof StormTracks) || !r.visible) continue; const e = d.entryFor(r), st = r.stormAt(r.payload(e), e, (lo, la) => d.toPx(lo, la, px), px); if (!st) continue;
    r.sel = r.sel === st.id ? null : st.id; r.onHits = x => stormWindow(d, x); for (const o of d.res) if (o instanceof StormTracks && o !== r) o.sel = null; d.redraw(); ui(); return true;
  }
  return false;
}
function stormWindow(d: Display, r: StormTracks) {
  const s = r.selStorm; if (!r.sel || !s) { closeWin('stormpath'); return; }
  const { win: w, fresh } = win('stormpath', '', 470, 480, () => { if (r.sel) { r.sel = null; d.redraw(); } }), id = r.icao.toUpperCase(), hd = heading(s);
  if (fresh) { w.el.style.left = Math.max(8, innerWidth - 480) + 'px'; w.el.style.top = '66px'; }
  w.title(`Storm ${s.id} (${id}): places in its path`);
  const asOf = `Storm data for the ${zlabel(r.volT).slice(4, 10)} volume. `;
  const mv = asOf + (hd === null || !s.spd ? 'New cell: the RPG has no motion yet, so no path.' : `Moving ${compass(hd)} at ${Math.round(s.spd)} kt${s.err !== null ? `, forecast error ${s.err.toFixed(1)} nm` : ''}. ${s.fc.length ? `RPG forecast to ${s.fc[s.fc.length - 1][0]} min` : 'No RPG forecast'}${s.fc.length && s.fc[s.fc.length - 1][0] >= 60 ? '' : ', extrapolated to 60 min (dashed)'}.`);
  const z = (ms: number) => { const t = new Date(ms); return `${String(t.getUTCHours()).padStart(2, '0')}${String(t.getUTCMinutes()).padStart(2, '0')}Z`; };
  const rows = r.hits.slice(0, 250).map(x => { const b = h('button', { class: x.town.lev === 1 ? 'major' : '', title: 'Centre the map here', onclick: () => { [d.cx, d.cy] = d.proj.fwd(x.town.lon, x.town.lat); d.redraw(); } },
    `${x.min < .5 ? 'now   ' : `+${String(Math.round(x.min)).padStart(2)} min`}  ${z(r.volT + x.min * 60e3)}  ${x.town.name}, ${x.town.st}${Math.abs(x.cross) < .5 ? '' : `  (${Math.abs(x.cross).toFixed(0)} nm ${x.cross > 0 ? 'right' : 'left'} of track)`}`); return b; });
  w.body.replaceChildren(h('div', {}, mv), field('Path width', select(WIDTHS.map(([l], i) => [String(i), l] as [string, string]), String(r.corr), v => { r.corr = +v; d.redraw(); })),
    h('div', { class: 'list stormlist' }, ...(rows.length ? rows : [h('span', { class: 'hint' }, r.townList.length ? 'No places in the path within the next hour.' : 'Loading the place list...')])),
    h('div', { class: 'hint' }, `${r.hits.length} place${r.hits.length === 1 ? '' : 's'} within the corridor, by arrival time at the storm's current motion. Bold: larger cities. From the radar's storm tracking product; not a warning.`));
}
function siteLayer(k: SiteKind) {
  return new SiteLayer(k, async () => k === 'raob' ? cachedJson<Site[]>('raob/stations') : (sites.length ? sites : await cachedJson<Site[]>('radar/sites')).filter(s => !s.tdwr));
}
/** A click on a site layer: the RAOB's sounding, or that radar's base reflectivity in the clicked panel. */
function siteClick(d: Display, px: [number, number]) {
  const hits = d.res.filter((r): r is SiteLayer => r instanceof SiteLayer && r.visible).map(r => ({ r, st: r.hit((lo, la) => d.toPx(lo, la, px), px) })).filter((x): x is { r: SiteLayer; st: SiteLite } => !!x.st);
  const go = (r: SiteLayer, st: SiteLite) => r.k === 'raob' ? (openSounding({ station: st.id }, pickPoint), toast(`Sounding for ${st.name || st.id} (${st.id})`)) : siteRadar(d, st, px);
  if (hits.length === 1) go(hits[0].r, hits[0].st);
  else if (hits.length > 1) { const b = d.el.getBoundingClientRect(); menu(hits.map(({ r, st }) => ({ label: r.k === 'raob' ? `Sounding: ${st.name} (${st.id})` : `Base reflectivity: ${st.id.toUpperCase()} ${st.name}`, run: () => go(r, st) })), b.left + px[0], b.top + px[1]); }
}
function siteRadar(d: Display, st: SiteLite, px: [number, number]) {
  const panel = d.panels > 1 ? d.panelAt(...px) : -1, keep = d.loadPanel;
  for (const x of d.res.filter(x => x instanceof RadarRes && x.code === 153 && (panel < 0 || x.panel === panel || x.panel < 0))) d.remove(x);
  d.loadPanel = panel; void addTo(d, { t: 'radar', icao: st.id, code: 153, tilt: .5 }); d.loadPanel = keep;
  if (d.panels === 1) d.setScale(localScale(`Radar (${st.id.toUpperCase()})`, st.lon, st.lat));
  toast(`${st.id.toUpperCase()} ${st.name}: 0.5° base reflectivity${d.panels > 1 ? ` in panel ${panel + 1}` : ''}`);
}
function swap(d: Display) { if (main.tools.some(t => t !== xs?.tool)) { toast('Close WarnGen before swapping panes'); return; } const i = sides.indexOf(d), slot = d.el.parentElement!; main.interactive = false; main.looping = false; slot.append(main.el); mainSlot.append(d.el); sides[i] = main; main = d; main.interactive = true; xs?.attach(main); ui(); main.redraw(); }
function mapMenu(d: Display, p: number, ll: [number, number]): Item[] {
  return [{ label: 'Sample', on: () => d.sampling, run: () => { d.sampling = !d.sampling; d.redraw(); ui(); } }, { label: 'Show Map Legends', on: () => d.legendMode === 'maps', run: () => { d.legendMode = d.legendMode === 'maps' ? 'products' : 'maps'; d.redraw(); } }, null,
    { label: 'Panel Layout', sub: () => layoutItems(d) }, { label: 'Load to This Panel', off: d.panels === 1, on: () => d.loadPanel === p, run: () => { d.loadPanel = p; d.redraw(); } }, { label: 'Load to All Panels', off: d.panels === 1, on: () => d.loadPanel < 0, run: () => { d.loadPanel = -1; d.redraw(); } }, null,
    { label: 'Sounding here', sub: SND_MODELS.map(m => ({ label: m, run: () => openSounding({ model: m, lat: ll[1], lon: ll[0], ref: undefined }, pickPoint) })) }, { label: 'Warning text here', run: () => void warnAt(ll) }, ...(features.radar3d ? [{ label: 'View in 3D Radar', run: () => void setPerspective('r3d', { lon: ll[0], lat: ll[1] }) }] : []), { label: 'Center here', run: () => { [d.cx, d.cy] = d.proj.fwd(...ll); d.redraw(); } }, null, { label: 'Unload Graphics', run: () => d.clear('graphics') }, { label: 'Unload All Products', run: () => d.clear() }];
}
const layoutItems = (d: Display): Item[] => LAYOUTS.map(([n, , l]) => ({ label: l, on: () => d.panels === n, run: () => { d.setPanels(n); ui(); } }));
function resMenu(d: Display, r: Resource): Item[] {
  const done = () => { d.redraw(); ui(); };
  return [{ label: r.visible ? 'Hide' : 'Show', run: () => { r.visible = !r.visible; done(); } }, ...(r.kind === 'image' ? [{ label: 'Image Properties...', run: () => imageProps(r) }] : [{ label: 'Change Color', sub: [...COLORS, '#808080', '#a0522d'].map(c => ({ label: c, on: () => r.color === c, run: () => { r.color = c; done(); } })) }, { label: 'Density', sub: [.5, .75, 1, 1.5, 2, 3].map(x => ({ label: String(x), on: () => r.density === x, run: () => { r.density = x; done(); } })) }, { label: 'Magnification', sub: [.5, .75, 1, 1.25, 1.5, 2].map(x => ({ label: String(x), on: () => r.mag === x, run: () => { r.mag = x; done(); } })) }, { label: 'Line Width', sub: [.8, 1.2, 2, 3, 4].map(x => ({ label: String(x), on: () => r.width === x, run: () => { r.width = x; done(); } })) }, { label: 'Line Style', sub: () => lineStyleItems(r, done) }]),
    ...(r.kind !== 'map' && !r.timeless ? [{ label: 'Time Match Basis', on: () => d.timeBase === r, run: () => { d.setBase(d.timeBase === r ? null : r); done(); } }] : []),
    ...(r instanceof Warnings ? [{ label: 'Polygon Fill', sub: WARN_FILLS.map(([v, l]) => ({ label: l, on: () => r.fill === v, run: () => { r.fill = v; done(); } })) }] : []),
    ...(r instanceof GridBarbs ? [{ label: 'Wind Display', sub: WIND_STYLES.map(([v, l]) => ({ label: l, on: () => r.wstyle === v, run: () => { r.wstyle = v; done(); } })) }] : []),
    ...(r instanceof GridContour ? [{ label: 'Contour Interval', sub: [0, 1, 2, 3, 4, 5, 6, 10, 12, 20, 50, 100].map(x => ({ label: x ? String(x) : 'Auto', on: () => r.step === x, run: () => { r.step = x; done(); } })) }] : []), null, { label: 'Move Up', run: () => d.move(r, 1) }, { label: 'Move Down', run: () => d.move(r, -1) }, null, { label: 'Unload', run: () => d.remove(r) }];
}
/** A short sample of a line pattern for menus. */
function lineArt(pat: number[], width = 1.6, col = 'currentColor') {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), l = document.createElementNS(ns, 'line');
  svg.setAttribute('width', '64'); svg.setAttribute('height', '10'); svg.setAttribute('aria-hidden', 'true');
  for (const [k, v] of Object.entries({ x1: '1', y1: '5', x2: '63', y2: '5', stroke: col, 'stroke-width': String(width), 'stroke-dasharray': pat.length ? pat.join(' ') : 'none' })) l.setAttribute(k, v);
  svg.append(l); return svg;
}
/** Legend menu > Line Style: CAVE's line patterns for contours, outlines and polygons. */
function lineStyleItems(r: Resource, done: () => void): Item[] {
  const own = r instanceof GridContour ? 'solid, negative values dashed' : r instanceof RangeRings ? 'dashed' : 'solid';
  return LINE_STYLES.map(([v, l, p]) => ({ label: v === 'default' ? `Default (${own})` : l, on: () => r.lineStyle === v, art: v === 'default' ? undefined : () => lineArt(p.map(x => x * 1.3)), run: () => { r.lineStyle = v; done(); } }));
}
// ------------------------------------------------------------ dialogs
function imageProps(r?: Resource) {
  const imgs = main.res.filter(x => x.kind === 'image'); r ??= imgs[imgs.length - 1]; const { win: w } = win('imgprops', 'Image Properties', 430, 360); if (!r) { w.body.replaceChildren('Load an image product first.'); return; }
  const R = r, st = R.style, row = (l: string, c: HTMLElement, v = '') => h('div', { class: 'prow' }, h('span', {}, l), c, h('span', {}, v)), num = (v: number, on: (v: number) => void) => { const i = h('input', { type: 'number', step: 'any', value: String(v), onchange: () => { if (i.value !== '' && Number.isFinite(+i.value)) on(+i.value); } }); return i; }, up = () => { R.userStyle = true; main.redraw(); };
  w.body.replaceChildren(h('b', {}, R.name), row('Image', select(imgs.map(x => [String(x.id), x.name] as [string, string]), String(R.id), v => imageProps(imgs.find(x => x.id === +v)))), row('Alpha', range(0, 1, .02, R.alpha, v => { R.alpha = v; main.redraw(); })), row('Brightness', range(0, 2, .02, R.bright, v => { R.bright = v; main.redraw(); })),
    ...(st ? [row('Colormap', select(cmapNames(), st.cmap, v => { st.cmap = v; up(); })), row('Range min', num(st.min, v => { st.min = v; up(); }), st.unit), row('Range max', num(st.max, v => { st.max = v; up(); }), st.unit), row('Hide below', num(Math.max(-9999, st.clipLo), v => { st.clipLo = v; up(); }), st.unit), row('Interpolate', h('input', { type: 'checkbox', checked: st.smooth, disabled: R instanceof RadarRes, onchange: (e: Event) => { st.smooth = (e.target as HTMLInputElement).checked; up(); } }))] : [h('span', {}, R instanceof SatRGB ? 'RGB composite: its colours come from the recipe, so only alpha and brightness apply.' : 'Style appears once the first frame loads.')]));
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
  const src = () => A.replaceChildren(h('div', { class: 'grp' }, 'Common'), ...MODELS.filter(x => models.includes(x[0])).map(([id, n]) => b(n, id === m, () => { m = id; src(); kinds(); void loadP(); })), h('div', { class: 'grp' }, 'All sources'), ...models.map(id => b(id, id === m, () => { m = id; src(); kinds(); void loadP(); })));
  const fields = () => { const ok = (x: string) => !f || (x + ' ' + (PNAME[x] ?? '')).toLowerCase().includes(f), item = (x: string) => b(PNAME[x] ? `${PNAME[x]} (${x})` : x, x === p, () => { p = x; kind = x === 'Wind' ? 'barb' : kind === 'barb' ? 'con' : kind; fields(); kinds(); void loadL(); }); B.replaceChildren(h('div', { class: 'grp' }, 'Common'), ...COMMON.filter(x => ps.includes(x) && ok(x)).map(item), h('div', { class: 'grp' }, `All fields (${ps.length})`), ...ps.filter(x => !COMMON.includes(x) && ok(x)).map(item)); };
  const planes = () => C.replaceChildren(...ls.map(x => b(x.replace(/\.0(?=[A-Z_])/g, ''), x === l, () => { l = x; planes(); }, x)));
  const loadP = () => go(async () => { const want = m; ps = []; fields(); const r = await cachedJson<string[]>('grid/params' + q({ model: want })); if (want !== m) return; ps = r; if (!ps.includes(p)) p = ps.find(x => COMMON.includes(x)) ?? ps[0]; fields(); await loadL(); });
  const loadL = () => go(async () => { const k = m + p; ls = []; planes(); const r = await cachedJson<string[]>('grid/levels' + q({ model: m, param: p === 'Wind' ? 'uW' : p })); if (k !== m + p) return; ls = [...r].sort((a, c) => lvKey(a) < lvKey(c) ? -1 : 1); if (!ls.includes(l)) l = ls[0]; planes(); });
  const kd = h('div', { class: 'btns' }), kinds = () => kd.replaceChildren(h('button', { disabled: !XS_MODELS.some(x => x[0] === m), onclick: () => crossSection(m) }, 'Cross Section'), ...(['con', 'img', 'barb'] as const).map(k => { const x = h('button', { class: k === kind ? 'primary' : '', disabled: (k === 'barb') !== (p === 'Wind'), onclick: () => { kind = k; kinds(); } }, { con: 'Contour', img: 'Image', barb: 'Wind Barbs' }[k]); return x; }), h('button', { class: 'primary', style: 'margin-left:auto', onclick: () => { if (p && l) load({ t: kind as 'img', g: G(m, `${l.replace(/\.0(?=[A-Z_])/g, '')} ${PNAME[p] ?? p}${kind === 'barb' ? ' (kt)' : ''}`, [p], [l]) }); } }, 'Load'));
  w.body.replaceChildren(h('div', { class: 'cols' }, h('div', { class: 'col' }, h('b', {}, 'Sources'), A), h('div', { class: 'col' }, h('b', {}, 'Fields'), find, B), h('div', { class: 'col' }, h('b', {}, 'Planes'), C)), kd, msg); src(); kinds(); void loadP();
}
async function nearestRaob() { try { const s = await cachedJson<Site[]>('raob/stations'), [lo, la] = main.llAt(main.el.clientWidth / 2, main.el.clientHeight / 2); const b = [...s].sort((a, c) => Math.hypot((a.lon - lo) * .75, a.lat - la) - Math.hypot((c.lon - lo) * .75, c.lat - la))[0]; if (b) openSounding({ station: b.id }, pickPoint); else toast('No RAOB stations available'); } catch (e) { toast((e as Error).message); } }
function nsharp() { openSounding({ station: home?.raob || '72357' }, pickPoint); }
async function showText(w: Warn) { const { win: x } = win('wtext', 'Product text', 620, 520), pre = h('pre', { class: 'ptext' }, 'Loading...'); x.body.replaceChildren(h('b', {}, `${wwaOffice(w)} ${(PHEN[w.phensig] ?? [w.phensig])[0]} #${etnText(w)}`), pre); try { pre.textContent = (await cachedJson<{ text: string }>('warnings/text' + q({ ref: w.ref, office: w.office, etn: w.etn, phensig: w.phensig }))).text; } catch (e) { pre.textContent = (e as Error).message; } }
/** Double-click (or double tap) while sampling: open the text of the watch, warning or advisory under the point. */
function hazardText(d: Display, lon: number, lat: number) {
  if (!d.sampling || !prefs.wwaDblText) return false;
  const valid = d.frames[d.idx]?.valid ?? Date.now(), hits = d.res.filter((r): r is Warnings => r instanceof Warnings && r.visible).map(r => r.pick(lon, lat, valid)).filter(x => x !== null);
  if (!hits.length) return false; const best = hits.sort((a, b) => wwaRank(a.w) - wwaRank(b.w))[0], n = Math.max(...hits.map(x => x.n));
  void showText(best.w); if (n > 1) toast(`${n} hazards here; showing the ${wwaName(best.w, true)}. Right-click > Warning text here lists them all.`);
  return true;
}
async function warnAt(ll: [number, number]) { const W = new Warnings('all'); try { const ws = W.at(await W.load(), ...ll); if (!ws.length) toast('No active hazards at this point'); else warnTable(ws, 'Hazards at point'); } catch (e) { toast((e as Error).message); } }
async function warnList() { try { const r = await json<{ items: Warn[]; complete: boolean }>('warnings'); warnTable(r.items, `Active hazards (${r.items.length}${r.complete ? '' : ', still loading'})`, home?.hazards); } catch (e) { toast((e as Error).message); } }
function warnTable(all: Warn[], t: string, mine = false) {
  const { win: w } = win('wlist', t, 560, 440); w.title(t); const ws = mine && home ? all.filter(x => x.office === home!.id) : all; const pr = wwaRank;
  const only = h('input', { type: 'checkbox', checked: mine, onchange: () => warnTable(all, t, only.checked) }); w.body.replaceChildren(...(home ? [h('label', { class: 'field' }, only, `Only ${home.id}`)] : []), ...(ws.length ? [] : [h('span', {}, 'No active hazards.')]), h('div', { class: 'list' }, ...[...ws].sort((a, b) => pr(a) - pr(b) || a.office.localeCompare(b.office)).map(x => { const b = h('button', { onclick: () => { void showText(x); const p = x.rings[0]; if (p) { [main.cx, main.cy] = main.proj.fwd(p.reduce((s, c) => s + c[0], 0) / p.length, p.reduce((s, c) => s + c[1], 0) / p.length); main.redraw(); } } }, `${wwaOffice(x)}  ${wwaName(x)}  until ${zlabel(x.end)}`); b.style.color = (PHEN[x.phensig] ?? ['', '#ccc'])[1]; return b; })));
}
// ------------------------------------------------------------ layouts: procedures and the last session
interface PItem { s: Spec; panel: number; color: string; density: number; mag: number; alpha: number; mode: LoadMode; visible?: boolean; wind?: WindStyle; fill?: number; width?: number; line?: LineStyle }
interface Pane { scale: string; local: [number, number]; view: [number, number, number]; panels: number; mode?: LoadMode; nFrames?: number; basis?: number; lazy?: boolean; items: PItem[] }
/** A saved display. Older procedures kept only the main pane, in the top-level fields. */
interface Proc extends Partial<Pane> { name: string; panes?: Pane[] }
const getProcs = (): Proc[] => { try { return JSON.parse(localStorage.getItem('procedures') ?? '[]'); } catch { return []; } }, putProcs = (p: Proc[]) => localStorage.setItem('procedures', JSON.stringify(p));
const panes = () => [main, ...sides];
function capture(d: Display): Pane {
  const rs = d.res.filter(r => specs.has(r));
  return { scale: d.scale.name, local: [d.scale.lon, d.scale.lat], view: [d.cx, d.cy, d.mpp], panels: d.panels, mode: d.mode, nFrames: d.nFrames, lazy: d.lazy, basis: d.timeBase ? rs.indexOf(d.timeBase) : -1,
    items: rs.map(r => ({ s: r instanceof RadarRes ? { t: 'radar' as const, icao: r.icao, code: r.code, tilt: r.tilt } : specs.get(r)!, panel: r.panel, color: r.color, density: r.density, mag: r.mag, alpha: r.alpha, mode: r.mode, visible: r.visible, width: r.width, ...(r.lineStyle !== 'default' ? { line: r.lineStyle } : {}), ...(r instanceof GridBarbs ? { wind: r.wstyle } : {}), ...(r instanceof Warnings ? { fill: r.fill } : {}) })) };
}
async function apply(d: Display, p: Pane) {
  for (const r of [...d.res]) d.remove(r); d.looping = false; d.timeBase = null; d.setPanels(p.panels); d.mode = p.mode ?? d.mode; d.nFrames = p.nFrames ?? d.nFrames; d.lazy = p.lazy ?? false;
  d.setScale(SCALES.find(s => s.name === p.scale) ?? localScale(p.scale, p.local[0], p.local[1])); [d.cx, d.cy, d.mpp] = p.view;
  const rs = p.items.map(i => {
    const keep = d.mode; d.mode = i.mode; const r = make(i.s), a = d.add(r); d.mode = keep; // add() assigns panel and colour; the saved ones win
    Object.assign(r, { panel: i.panel, color: i.color, density: i.density, mag: i.mag, alpha: i.alpha, visible: i.visible ?? true }); if (typeof i.width === 'number') r.width = i.width; if (isLineStyle(i.line)) r.lineStyle = i.line; if (r instanceof GridBarbs && i.wind) r.wstyle = i.wind; if (r instanceof Warnings && i.fill !== undefined) r.fill = i.fill; return { r, a };
  });
  if (p.basis !== undefined && p.basis >= 0 && rs[p.basis]) d.timeBase = rs[p.basis].r;
  if (home?.outline) void d.add(new HomeCwa(home.id));
  if (prefs.geoHome) void d.add(new LocationMark());
  d.redraw(); await Promise.all(rs.map(x => x.a)); d.rebuild(true);
}
async function runProc(p: Proc) {
  if (p.panes) await Promise.all(p.panes.map((x, i) => panes()[i] && apply(panes()[i], x)));
  else await apply(main, { scale: p.scale!, local: p.local ?? [0, 0], view: p.view!, panels: p.panels!, items: p.items ?? [] });
  ui();
}
// An empty display never overwrites the saved session, so it survives Clear All and Reset.
const saveSession = () => { if (main && panes().some(d => d.res.some(r => r.kind !== 'map'))) localStorage.setItem('session', JSON.stringify({ name: 'Last session', panes: panes().map(capture) } as Proc)); };
async function restoreSession() { try { const p = JSON.parse(localStorage.getItem('session') ?? 'null') as Proc | null; if (p) await runProc(p); else toast('No saved session yet'); } catch (e) { toast(`Could not restore the session: ${(e as Error).message}`); } }
function procedures() {
  const { win: w } = win('proc', 'Procedures', 460, 420), ps = getProcs(), name = h('input', { type: 'text', placeholder: 'Procedure name', 'aria-label': 'Procedure name' });
  const count = (p: Proc) => p.panes ? p.panes.reduce((n, x) => n + x.items.filter(i => i.s.t !== 'map').length, 0) : (p.items ?? []).filter(i => i.s.t !== 'map').length;
  const file = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none', onchange: async () => {
    const f = file.files?.[0]; if (!f) return;
    try { const got = JSON.parse(await f.text()) as Proc[] | Proc, list = (Array.isArray(got) ? got : [got]).filter(x => x && typeof x.name === 'string' && (Array.isArray(x.panes) || Array.isArray(x.items)));
      if (!list.length) throw new Error('no procedures in that file'); putProcs([...getProcs().filter(x => !list.some(y => y.name === x.name)), ...list]); toast(`Imported ${list.length} procedure${list.length > 1 ? 's' : ''}`); procedures();
    } catch (e) { toast(`Import failed: ${(e as Error).message}`); }
  } });
  const exportAll = () => { const u = URL.createObjectURL(new Blob([JSON.stringify(getProcs(), null, 1)], { type: 'application/json' })); h('a', { href: u, download: 'webcave_procedures.json' }).click(); setTimeout(() => URL.revokeObjectURL(u), 2000); };
  w.body.replaceChildren(h('div', { class: 'list' }, ...(ps.length ? ps.map(p => h('div', { style: 'display:flex' }, h('button', { title: 'Load this procedure into the panes', onclick: () => void runProc(p) }, `${p.name}  (${count(p)} products${p.panes ? `, ${p.panes.length} panes` : ''})`), h('button', { style: 'width:auto', 'aria-label': `Delete ${p.name}`, onclick: () => { putProcs(getProcs().filter(x => x.name !== p.name)); procedures(); } }, '✕'))) : [h('div', { class: 'grp' }, 'No saved procedures. Load products, then save them here.')])),
    h('div', { class: 'btns' }, name, h('button', { class: 'primary', onclick: () => { const n = name.value.trim(); if (!n) { name.focus(); return; } putProcs([...getProcs().filter(x => x.name !== n), { name: n, panes: panes().map(capture) }]); procedures(); } }, 'Save current display')),
    h('div', { class: 'btns' }, h('button', { onclick: () => file.click() }, 'Import from file...'), h('button', { disabled: !ps.length, onclick: exportAll }, 'Export all to file'), file),
    h('div', { class: 'hint' }, 'A procedure keeps every pane: products, layout, scale, load mode and time match basis. Stored in this browser; export to move them to another.'));
}
// ------------------------------------------------------------ time match basis
function basisMenu(d: Display): Item[] {
  const rs = d.res.filter(r => r.kind !== 'map' && !r.timeless), cur = d.base;
  return [{ label: `Automatic (first product loaded)${!d.timeBase && cur ? `: ${cur.name}` : ''}`, on: () => !d.timeBase, run: () => { d.setBase(null); ui(); } }, null,
    ...(rs.length ? rs.map(r => ({ label: r.name, on: () => d.timeBase === r, run: () => { d.setBase(r); toast(`Time match basis: ${r.name}`); ui(); } })) : [{ label: 'No products loaded', off: true }]), null,
    { label: 'Lazy matching (hold last product)', on: () => d.lazy, run: () => { d.lazy = !d.lazy; d.redraw(); toast(d.lazy ? 'Lazy time matching: products hold their last frame until a newer one' : 'Exact time matching: products show only near the frame time'); ui(); } }];
}
// ------------------------------------------------------------ clear, reload, cache, reset
function clearAll() {
  closeWindows(); if (xs) xs.close(); pickCb = null; main.el.classList.remove('picking');
  for (const d of panes()) { d.clear(); d.looping = false; d.timeBase = null; d.setPanels(1); }
  ui(); toast('Cleared every pane');
}
async function reloadAll() {
  clearMemo();
  for (const d of panes()) { for (const r of d.res) if (r.kind !== 'map') { r.dispose(d.gl); r.entries = []; } d.frames = []; d.redraw(); }
  ui(); await Promise.all(panes().map(d => d.refreshAll())); panes().forEach(d => d.rebuild(true)); ui(); toast('Reloaded all products from EDEX');
}
async function cacheDialog() {
  const { win: w } = win('cache', 'Cache', 430, 300), info = h('div', {}, 'Checking...');
  const stats = async () => { try { const c = await json<{ files: number; mb: number; limit_mb: number }>('cache'); info.textContent = `Gateway frame cache: ${c.files} frames, ${c.mb} MB of ${c.limit_mb} MB.`; } catch (e) { info.textContent = (e as Error).message; } };
  const purgeServer = async () => { if (!confirm('Purge the gateway cache? Everyone using this gateway will reload frames from EDEX, which is slower for a while.')) return; try { const r = await fetch('/api/cache/purge', { method: 'POST' }); if (!r.ok) throw new Error(`HTTP ${r.status}`); await reloadAll(); toast('Gateway and browser caches purged'); } catch (e) { toast(`Purge failed: ${(e as Error).message}`); } void stats(); };
  w.body.replaceChildren(info, h('p', { class: 'hint' }, 'Frames already decoded never change, so purging is only needed if something looks wrong or EDEX was swapped. The gateway prunes its cache by itself.'),
    h('div', { class: 'btns' }, h('button', { onclick: () => void reloadAll() }, 'Purge browser cache'), h('button', { class: 'primary', onclick: () => void purgeServer() }, 'Purge gateway cache too')));
  void stats();
}
function resetAll() {
  if (!confirm('Reset CAVE? This clears every pane and window and returns load mode, frames, layout and scale to their defaults. Preferences and procedures are kept.')) return;
  clearAll(); clearMemo(); work.classList.remove('nosides');
  for (const d of panes()) {
    for (const r of [...d.res]) d.remove(r); d.mode = 'Valid time seq'; d.nFrames = 12; d.lazy = false; d.legendMode = 'products'; d.sampling = false; d.fwd = 5;
    d.setScale(d === main ? homeScale() ?? SCALES[2] : SCALES[2]); void addTo(d, { t: 'map', table: 'world' }); void addTo(d, { t: 'map', table: 'states' });
  }
  outlineHome(); buildBars(); ui(); toast('CAVE reset');
}
function exportPng() {
  const [a, b] = [...main.el.querySelectorAll<HTMLCanvasElement>(':scope > canvas')], c = h('canvas', { width: a.width, height: a.height }), g = c.getContext('2d')!; g.drawImage(a, 0, 0); g.drawImage(b, 0, 0); const k = a.width / main.el.clientWidth; g.scale(k, k); g.font = '12px Menlo, monospace'; g.textAlign = 'right'; g.textBaseline = 'middle'; g.lineWidth = 3; g.strokeStyle = '#000'; const box = main.el.getBoundingClientRect();
  main.el.querySelectorAll<HTMLElement>('.lrow').forEach(e => { const r = e.getBoundingClientRect(); g.strokeText(e.textContent!, r.right - box.left, r.top - box.top + r.height / 2); g.fillStyle = getComputedStyle(e).color; g.fillText(e.textContent!, r.right - box.left, r.top - box.top + r.height / 2); });
  c.toBlob(x => { if (!x) return; const u = URL.createObjectURL(x); h('a', { href: u, download: `webcave_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}Z.png` }).click(); setTimeout(() => URL.revokeObjectURL(u), 2000); });
}
function help() {
  const { win: w } = win('help', 'Keyboard, mouse and touch', 480, 520); w.body.replaceChildren(h('pre', { class: 'ptext' }, `MOUSE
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
H                  Home office
X                  Cross section
R                  Reset view
F                  Refresh data
1 / 2 / 4 / 6 / 9  Panel layout (View menu also has 4x4 and 6x6)
+ / -              Zoom
Delete             Clear products
Ctrl+L / Ctrl+I    Loop / image properties

TOUCH (phones and tablets; Preferences > Touch screens)
One finger drag    Pan
Pinch              Zoom (also in the Skew-T and cross sections)
Tap                Click (storm, site, product)
Double tap         Pin a sample readout there (again to unpin);
                   in the Skew-T and cross sections, reset zoom
Long press         Map menu; on a legend, its product menu
Two-finger tap     Zoom out`));
}
function about() { const { win: w } = win('about', 'About Web CAVE', 440, 260); w.body.replaceChildren(h('p', {}, 'A browser D2D display for AWIPS data served by EDEX through a read-only gateway.'), h('p', {}, 'Not operational and not affiliated with NOAA, the National Weather Service or NSF Unidata. Do not use it for decisions about life or property. Check weather.gov for official warnings.'), h('p', { class: 'hint' }, 'Colormaps come from NSF Unidata AWIPS (MIT License).')); }
// ------------------------------------------------------------ keys
addEventListener('keydown', e => {
  if (/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName)) return; const c = e.ctrlKey || e.metaKey, k = e.key;
  if (k === 'Escape' && work.classList.contains('dopen')) { drawer(false); return; }
  if (perspective === 'r3d') { if (!c && !e.altKey && !document.querySelector('.menu') && r3d?.key(e)) e.preventDefault(); return; }
  if (c && k.toLowerCase() === 'l') { e.preventDefault(); return loopProps(); } if (c && k.toLowerCase() === 'i') { e.preventDefault(); return imageProps(); } if (c || e.altKey) return;
  const act: Record<string, () => void> = { ArrowLeft: () => stop(() => main.setFrame(main.idx - 1)), ArrowRight: () => stop(() => main.setFrame(main.idx + 1)), Home: () => stop(() => main.setFrame(0)), End: () => stop(() => main.setFrame(main.frames.length - 1)), ArrowUp: () => void main.stepTilt(1), ArrowDown: () => void main.stepTilt(-1), ' ': () => { main.looping = !main.looping; ui(); },
    PageUp: () => { if (main.looping) main.fwd = Math.min(10, main.fwd + 1); main.looping = true; ui(); }, PageDown: () => { if (main.looping) main.fwd = Math.max(1, main.fwd - 1); main.looping = true; ui(); }, h: () => goHome(), x: () => crossSection(), s: () => { main.sampling = !main.sampling; main.redraw(); ui(); }, r: () => main.setScale(main.scale), f: () => void main.refreshAll(), 1: () => main.setPanels(1), 2: () => main.setPanels(2), 4: () => main.setPanels(4), 6: () => main.setPanels(6), 9: () => main.setPanels(9), '+': () => main.zoom(.8), '=': () => main.zoom(.8), '-': () => main.zoom(1.25), Delete: () => main.clear() };
  const f = act[k] ?? act[k.toLowerCase()]; if (f && !document.querySelector('.menu')) { e.preventDefault(); f(); }
});
// ------------------------------------------------------------ start
async function start() {
  if (mobileSides()) work.classList.add('nosides');
  if (device.touch) document.documentElement.classList.add('touch');
  setCompact();
  // iOS Safari would zoom the whole page on a pinch outside the map; the app has its own zoom.
  for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, e => { if (prefs.touch) e.preventDefault(); }, { passive: false });
  await loadColormaps(); main = new Display('main'); wire(main); mainSlot.append(main.el);
  for (let i = 0; i < 4; i++) { const d = new Display(`side${i}`); d.interactive = false; d.legendMode = 'products'; wire(d); const s = h('div', { class: 'slot side', title: 'Click to swap into the main pane' }); s.append(d.el); s.onclick = () => { const cur = sides[i]; swap(cur); if (work.classList.contains('dopen')) setTimeout(() => drawer(false), 350); }; sideEl.append(s); sides.push(d); }
  sideEl.prepend(drawerHead); mainCol.append(drawerBtn); work.append(drawerScrim); drawerMode();
  if (home) { radar = home.radar; if (home.startup) main.setScale(homeScale()!); }
  // My location: start from the stored fix, then refresh it quietly (moving there only if there was none).
  if (prefs.geoHome) { const had = !!myLoc(); if (had && (home?.startup ?? true)) main.setScale(homeScale()!); void refreshLocation(!had, had); }
  buildBars(); drawUi();
  const ok = await ping(); setInterval(() => void ping(), 30000); if (!ok) toast('EDEX or the gateway is not reachable. Products will not load until it is.');
  for (const d of [main, ...sides]) { void d.add(make({ t: 'map', table: 'world' })); void d.add(make({ t: 'map', table: 'states' })); }
  outlineHome();
  try { features = { ...features, ...await json<typeof features>('config') }; } catch { /* older gateway */ }
  if (features.radar3d && localStorage.getItem('perspective') === 'r3d') void setPerspective('r3d');
  const get = async () => { try { [sites, models] = await Promise.all([json<Site[]>('radar/sites'), json<string[]>('grid/models')]); buildBars(); r3d?.fillSites(); for (const sec of ['PRREGI', 'AKREGI', 'Arctic', 'Antarctic', 'ECONUS', 'EMESO-1', 'EFD']) satHas(sec, ''); } catch { setTimeout(() => void get(), 5000); } }; void get();
  const switched = sessionStorage.getItem('edexSwitched') === '1'; sessionStorage.removeItem('edexSwitched');
  if ((localStorage.getItem('restoreAtStart') === '1' || switched) && localStorage.getItem('session')) await restoreSession();
  setInterval(saveSession, 15000); addEventListener('pagehide', saveSession);
  setInterval(() => xs?.refresh(), 300000);
  setInterval(() => { for (const d of [main, ...sides]) if (d.res.some(r => r.kind !== 'map')) void d.refreshAll(); }, 60000);
}
start().catch(e => { app.prepend(h('div', { class: 'toast' }, `Startup failed: ${(e as Error).message}`)); console.error(e); });
if (import.meta.env.DEV) Object.assign(window, { cave: { get main() { return main; }, load, sides, goRadar, crossSection, get xs() { return xs; }, openSounding: (o: Parameters<typeof openSounding>[0]) => openSounding(o, pickPoint) } });
