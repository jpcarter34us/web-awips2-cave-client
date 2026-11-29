// Load activity: what each product is still waiting for, and every gateway request in flight,
// queued or recently finished. Opened from the loading readout in the status bar.
import { clearRequests, describePath, reqLog, watchRequests, type Req } from './api.ts';
import type { Display } from './display.ts';
import { h, win } from './ui.ts';

const ago = (ms: number) => ms < 1000 ? `${ms} ms` : ms < 60e3 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60e3)}m ${Math.round(ms % 60e3 / 1000)}s`;
const size = (b?: number) => b === undefined ? '' : b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`;
const clock = (t: number) => new Date(t).toISOString().slice(11, 19) + 'Z';
const STATE: Record<Req['state'], [string, string]> = { queued: ['Queued', 'q'], active: ['Loading', 'a'], done: ['Done', 'd'], error: ['Failed', 'e'] };

let open: { refresh(): void } | null = null;
export const activityOpen = () => open !== null;
/** Called by the UI tick so frame counts stay current between requests. */
export function activityTick() { open?.refresh(); }

export function activityWindow(panes: () => { name: string; d: Display }[]) {
  const { win: w, fresh } = win('activity', 'Load Activity', 760, 540, () => { stop(); open = null; });
  if (!fresh) return;
  let filter: 'pending' | 'all' | 'errors' = 'all', frozen = false;
  const prod = h('div', { class: 'actprod' }), reqs = h('div', { class: 'list actlist' }), sum = h('span', { class: 'hint' });
  const tab = (k: typeof filter, l: string) => h('button', { class: filter === k ? 'on' : '', onclick: () => { filter = k; bar(); paint(); } }, l);
  const tools = h('div', { class: 'btns' });
  const bar = () => tools.replaceChildren(tab('all', 'All'), tab('pending', 'Pending'), tab('errors', 'Failed'),
    h('button', { class: frozen ? 'on' : '', title: 'Stop the list moving so you can read it', onclick: () => { frozen = !frozen; bar(); if (!frozen) paint(); } }, frozen ? 'Resume' : 'Pause'),
    h('button', { title: 'Forget finished requests', onclick: () => clearRequests() }, 'Clear finished'), sum);
  w.body.replaceChildren(h('b', {}, 'Products'), prod, h('b', {}, 'Gateway requests'), tools, reqs);
  bar();

  function products() {
    const rows: HTMLElement[] = [];
    for (const { name, d } of panes()) {
      const rs = d.res.filter(r => r.kind !== 'map');
      for (const r of rs) {
        const s = d.frameStatus(r), state = r.error ? ['e', r.error] : !r.entries.length ? ['a', 'Getting times...'] : s.waiting ? ['a', `${s.waiting} waiting`] : s.failed ? ['e', `${s.failed} failed`] : ['d', 'Loaded'];
        const pct = s.total ? Math.round(100 * (s.loaded + s.failed) / s.total) : 0;
        rows.push(h('div', { class: 'actrow', title: s.errors.length ? [...new Set(s.errors)].join('\n') : '' },
          h('span', { class: 'actpane' }, name), h('span', { class: 'actname' }, r.name),
          h('span', { class: 'actbar' }, h('i', { style: `width:${pct}%`, class: s.failed ? 'bad' : '' })),
          h('span', { class: 'mono' }, s.total ? `${s.loaded}/${s.total}` : '--'), h('span', { class: `actst ${state[0]}` }, state[1])));
      }
    }
    prod.replaceChildren(...(rows.length ? rows : [h('span', { class: 'hint' }, 'No products loaded.')]));
  }
  function paint() {
    products(); if (frozen) return;
    const now = Date.now(), all = reqLog.slice().reverse(), pend = all.filter(r => r.state === 'queued' || r.state === 'active');
    const list = filter === 'pending' ? pend : filter === 'errors' ? all.filter(r => r.state === 'error') : [...pend, ...all.filter(r => r.state === 'done' || r.state === 'error')];
    const q = pend.filter(r => r.state === 'queued').length;
    sum.textContent = `${pend.length - q} loading, ${q} queued, ${all.filter(r => r.state === 'error').length} failed`;
    reqs.replaceChildren(...(list.length ? list.map(r => {
      const { what, detail } = describePath(r.path), [lab, cls] = STATE[r.state];
      const time = r.state === 'queued' ? `waiting ${ago(now - r.t0)}` : r.state === 'active' ? ago(now - (r.ts ?? r.t0)) : ago(r.t1! - (r.ts ?? r.t0)) + (r.ts && r.ts - r.t0 > 300 ? ` (+${ago(r.ts - r.t0)} queued)` : '');
      return h('div', { class: 'actreq', title: `/api/${r.path}${r.err ? `\n${r.err}` : ''}` },
        h('span', { class: `actst ${cls}` }, lab), h('span', { class: 'mono dim' }, clock(r.t0)), h('span', { class: 'actname' }, what, h('span', { class: 'dim' }, ' ' + detail)),
        h('span', { class: 'mono' }, time), h('span', { class: 'mono dim' }, r.err ? '' : size(r.bytes)), ...(r.err ? [h('span', { class: 'acterr' }, r.err)] : []));
    }) : [h('span', { class: 'hint', style: 'padding:6px 8px' }, filter === 'pending' ? 'Nothing loading right now.' : filter === 'errors' ? 'No failed requests.' : 'No requests yet.')]));
  }
  let t = 0; const later = () => { if (!t) t = window.setTimeout(() => { t = 0; paint(); }, 150); };
  const unwatch = watchRequests(later), stop = () => { unwatch(); clearTimeout(t); };
  open = { refresh: later }; paint();
}
