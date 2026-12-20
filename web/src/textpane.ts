// Text products browser: national centres' products from EDEX's text database, and (opt-in) WFO products from the NWS API.
import { json, q } from './api.ts';
import { zlabel } from './resources.ts';
import { ageOf, splitMatches } from './textcalc.ts';
import { h, onPrefs, prefs, win } from './ui.ts';

export interface TextProduct { afos: string; wmo: string; office: string; issued: number | null; text: string; id?: string }
interface CatItem { key: string; name: string; ids: string[] }
interface Catalog { edex: { group: string; items: CatItem[] }[]; nws: { enabled: boolean; types: [string, string][] } }
interface NwsItem { id: string; issued: number | null; office: string; wmo: string; name: string }
type Sel = { src: 'edex'; key: string; name: string } | { src: 'nws'; type: string; office: string; name: string };

let cat: Promise<Catalog> | null = null;
const POLL = 60e3;

/** Open (or focus) the text products window. `office` is the home WFO for NWS API products. */
export function openTextProducts(office?: string) {
  const { win: w, fresh } = win('textprod', 'Text Products', 1040, 620, () => { clearInterval(timer); unpref(); }); if (!fresh) return;
  w.el.classList.add('tpwin');
  let catalog: Catalog | null = null, sel: Sel | null = null, list: TextProduct[] = [], nwsList: NwsItem[] = [], cur = 0, filter = '', find = '', hit = 0, seen = new Set<string>(), font = +(localStorage.getItem('tpFont') ?? 12), auto = localStorage.getItem('tpAuto') !== '0', seq = 0, timer = 0;
  let tab: 'edex' | 'nws' = localStorage.getItem('tpTab') === 'nws' && prefs.nwsText ? 'nws' : 'edex', ptype = localStorage.getItem('tpType') ?? 'AFD', poff = (localStorage.getItem('tpOffice') ?? office ?? 'OUN').toUpperCase(), offices: [string, string][] = [];
  const tree = h('div', { class: 'list' }), vers = h('div', { class: 'list' }), pre = h('pre', { class: 'tptext' }), head = h('div', { class: 'tphead' }), msg = h('div', { class: 'tpmsg' });
  const tabs = h('div', { class: 'tptabs' }), left = h('div', { class: 'col' }), filt = h('input', { type: 'search', placeholder: 'Filter products', 'aria-label': 'Filter products', oninput: () => { filter = filt.value.toLowerCase(); drawTree(); } });
  const afos = h('input', { type: 'text', placeholder: 'AFOS ID, e.g. SWODY1', 'aria-label': 'AFOS ID', maxlength: '9', size: 11, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') goAfos(); } }), goBtn = h('button', { onclick: () => goAfos() }, 'Get');
  const findIn = h('input', { type: 'search', placeholder: 'Find in text', 'aria-label': 'Find in text', oninput: () => { find = findIn.value; hit = 0; drawText(); }, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { hit++; drawText(); } } }), count = h('span', { class: 'hint' });
  const autoChk = h('input', { type: 'checkbox', checked: auto, onchange: () => { auto = autoChk.checked; localStorage.setItem('tpAuto', auto ? '1' : '0'); } });
  const tools = h('div', { class: 'tptools' }, findIn, count, h('button', { title: 'Smaller text', onclick: () => size(-1) }, 'A−'), h('button', { title: 'Larger text', onclick: () => size(1) }, 'A+'),
    h('button', { title: 'Copy the product text', onclick: () => { const p = list[cur]; if (p) void navigator.clipboard?.writeText(p.text); } }, 'Copy'), h('label', { class: 'field', title: 'Check for new versions every minute' }, autoChk, 'Auto-update'));
  w.body.classList.add('tpbody');
  w.body.replaceChildren(h('div', { class: 'tpcols' }, left, h('div', { class: 'col' }, h('b', {}, 'Versions'), vers), h('div', { class: 'col tpmain' }, head, tools, msg, pre)));
  const size = (d: number) => { font = Math.max(9, Math.min(20, font + d)); localStorage.setItem('tpFont', String(font)); pre.style.fontSize = font + 'px'; };
  pre.style.fontSize = font + 'px';

  function drawLeft() {
    const nwsOn = prefs.nwsText && catalog?.nws.enabled !== false;
    if (!nwsOn) tab = 'edex';
    tabs.replaceChildren(h('button', { class: tab === 'edex' ? 'on' : '', onclick: () => { tab = 'edex'; localStorage.setItem('tpTab', tab); drawLeft(); } }, 'National (EDEX)'),
      h('button', { class: tab === 'nws' ? 'on' : '', title: nwsOn ? 'Local WFO products from api.weather.gov' : 'Turn on "WFO products from the NWS API" below to browse local office products', disabled: !nwsOn, onclick: () => { tab = 'nws'; localStorage.setItem('tpTab', tab); drawLeft(); void loadOffices(); } }, 'WFO (NWS API)'));
    const nwsChk = h('input', { type: 'checkbox', checked: prefs.nwsText, disabled: catalog?.nws.enabled === false, onchange: () => { prefs.nwsText = nwsChk.checked; drawLeft(); } });
    const opt = h('label', { class: 'field tpopt', title: 'Off by default: everything comes from EDEX. On: the gateway also asks api.weather.gov for local forecast office products (AFD, HWO, LSR...), which this EDEX does not carry.' }, nwsChk, catalog?.nws.enabled === false ? 'WFO products (turned off on this gateway)' : 'WFO products from the NWS API');
    if (tab === 'edex') left.replaceChildren(tabs, filt, tree, h('div', { class: 'tpafos' }, afos, goBtn), opt);
    else {
      const offSel = h('select', { 'aria-label': 'Office', onchange: () => { poff = offSel.value; localStorage.setItem('tpOffice', poff); drawTree(); if (sel?.src === 'nws') pickNws(sel.type); } }, ...(offices.length ? offices : [[poff, poff]] as [string, string][]).map(([k, n]) => h('option', { value: k, selected: k === poff }, k === n ? k : `${k} ${n}`)));
      left.replaceChildren(tabs, h('label', { class: 'field' }, h('span', {}, 'Office'), offSel), filt, tree, opt);
    }
    drawTree();
  }
  function drawTree() {
    if (!catalog) { tree.replaceChildren(h('div', { class: 'grp' }, 'Loading the catalog...')); return; }
    const ok = (s: string) => !filter || s.toLowerCase().includes(filter), out: HTMLElement[] = [];
    if (tab === 'edex') for (const g of catalog.edex) {
      const items = g.items.filter(it => ok(`${g.group} ${it.name} ${it.ids.join(' ')}`)); if (!items.length) continue;
      out.push(h('div', { class: 'grp' }, g.group), ...items.map(it => h('button', { class: sel?.src === 'edex' && sel.key === it.key ? 'on' : '', title: it.ids.length > 4 ? `${it.ids[0]}...${it.ids[it.ids.length - 1]}` : it.ids.join(', '), onclick: () => pickEdex(it.key, it.name) }, it.name)));
    } else {
      out.push(h('div', { class: 'grp' }, `${poff} products`), ...catalog.nws.types.filter(([k, n]) => ok(`${k} ${n}`)).map(([k, n]) => h('button', { class: sel?.src === 'nws' && sel.type === k ? 'on' : '', onclick: () => pickNws(k) }, `${n} (${k})`)));
    }
    tree.replaceChildren(...(out.length ? out : [h('div', { class: 'grp' }, 'Nothing matches')]));
  }
  async function loadOffices() {
    try { offices = await json<[string, string][]>('text/nws/offices' + q({ type: ptype })); if (!offices.some(o => o[0] === poff) && offices.length) offices.unshift([poff, poff]); if (tab === 'nws') drawLeft(); } catch { /* the office box keeps the home office */ }
  }
  function goAfos() { const v = afos.value.trim().toUpperCase(); if (v) pickEdex(v, v); }
  function pickEdex(key: string, name: string) { sel = { src: 'edex', key, name }; save(); seen = new Set(); cur = 0; drawTree(); void refresh(); }
  function pickNws(type: string) { ptype = type; localStorage.setItem('tpType', type); const n = catalog?.nws.types.find(t => t[0] === type)?.[1] ?? type; sel = { src: 'nws', type, office: poff, name: n }; save(); seen = new Set(); cur = 0; drawTree(); void refresh(); if (!offices.length) void loadOffices(); }
  const save = () => { if (sel) localStorage.setItem('tpLast', JSON.stringify(sel)); };

  /** Load (or re-check) the selected product's versions; new ones since the last look are marked. */
  async function refresh(quiet = false) {
    if (!sel) return; const me = ++seq, s = sel; if (!quiet) { msg.textContent = 'Loading...'; if (!list.length) pre.textContent = ''; }
    try {
      let got: TextProduct[];
      if (s.src === 'edex') got = await json<TextProduct[]>('text/edex' + q({ id: s.key, n: 30 }));
      else {
        nwsList = await json<NwsItem[]>('text/nws/list' + q({ type: s.type, office: s.office }));
        if (!nwsList.length) throw new Error(`No ${s.type} products from ${s.office} at the NWS API`);
        got = nwsList.map(x => ({ afos: s.type + s.office, wmo: x.wmo, office: x.office, issued: x.issued, text: '', id: x.id }));
      }
      if (me !== seq) return;
      const keep = list[cur], fresh = !seen.size; list = got; msg.textContent = '';
      // Reading the newest follows new versions; reading an older one stays on it.
      if (keep && quiet && cur > 0) { const k = list.findIndex(p => p.issued === keep.issued && p.afos === keep.afos); cur = Math.max(0, k); } else cur = 0;
      if (fresh) list.forEach(p => seen.add(sig(p)));
      drawVers(); await show(cur);
    } catch (e) { if (me === seq) { msg.textContent = (e as Error).message; if (!quiet) { list = []; drawVers(); pre.textContent = ''; head.replaceChildren(h('b', {}, s.name)); } } }
  }
  const sig = (p: TextProduct) => `${p.afos}|${p.issued}|${p.id ?? ''}`;
  function drawVers() {
    vers.replaceChildren(...list.map((p, i) => {
      const isNew = !seen.has(sig(p)), b = h('button', { class: i === cur ? 'on' : '', onclick: () => { cur = i; seen.add(sig(p)); drawVers(); void show(i); } },
        h('span', { class: 'tpt' }, p.issued ? zlabel(p.issued) : p.wmo), h('span', { class: 'tpa' }, `${p.afos}${p.office ? ' ' + p.office : ''}  ${ageOf(p.issued)}`), ...(isNew ? [h('span', { class: 'tpnew' }, 'NEW')] : []));
      return b;
    }));
    if (!list.length) vers.replaceChildren(h('div', { class: 'grp' }, sel ? 'None' : 'Pick a product'));
  }
  async function show(i: number) {
    const p = list[i]; if (!p || !sel) return; seen.add(sig(p));
    if (!p.text && p.id) { const me = seq; try { const full = await json<TextProduct>('text/nws/product' + q({ id: p.id })); if (me !== seq && list[i] !== p) return; p.text = full.text; } catch (e) { msg.textContent = (e as Error).message; return; } }
    if (list[cur] !== p) return;
    const src = sel.src === 'edex' ? 'EDEX text database' : 'NWS API (api.weather.gov)';
    head.replaceChildren(h('b', {}, sel.name), h('span', { class: 'hint' }, `${p.afos}  ${p.wmo} ${p.office}  ${p.issued ? `issued ${zlabel(p.issued)} (${ageOf(p.issued)})` : ''}  from ${src}`));
    w.title(`Text Products: ${sel.name}`); drawText();
  }
  function drawText() {
    const p = list[cur]; if (!p) return; const parts = splitMatches(p.text, find.trim()), n = (parts.length - 1) / 2;
    pre.replaceChildren(...parts.map((t, k) => k % 2 ? h('mark', {}, t) : document.createTextNode(t)));
    count.textContent = find.trim() ? (n ? `${(hit % n) + 1} of ${n}` : 'not found') : '';
    if (n) { const m = pre.querySelectorAll('mark')[hit % n] as HTMLElement; m.classList.add('cur'); m.scrollIntoView({ block: 'center' }); }
  }

  drawLeft(); drawVers(); head.replaceChildren(h('b', {}, 'Pick a product'), h('span', { class: 'hint' }, 'National centres come from EDEX. Type any AFOS ID (like SWODY1 or SEL5) to get it directly.'));
  cat ??= json<Catalog>('text/catalog').catch(e => { cat = null; throw e; });
  cat.then(c => {
    catalog = c; drawLeft();
    try { const last = JSON.parse(localStorage.getItem('tpLast') ?? 'null') as Sel | null; if (last?.src === 'edex') pickEdex(last.key, last.name); else if (last?.src === 'nws' && prefs.nwsText && c.nws.enabled) { tab = 'nws'; drawLeft(); pickNws(last.type); } else pickEdex('SWOMCD', 'Mesoscale Discussions'); } catch { pickEdex('SWOMCD', 'Mesoscale Discussions'); }
    if (tab === 'nws') void loadOffices();
  }, e => { msg.textContent = `Could not load the catalog: ${(e as Error).message}`; });
  let lastNws = prefs.nwsText; const unpref = onPrefs(() => { if (prefs.nwsText !== lastNws) { lastNws = prefs.nwsText; drawLeft(); } });
  timer = window.setInterval(() => { if (auto && sel && document.visibilityState === 'visible') void refresh(true); }, POLL);
}
