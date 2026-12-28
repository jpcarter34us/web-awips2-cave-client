// EDEX server picker: shown only when the gateway runs with enable_multiple_edex_endpoints=yes.
import { json, q } from './api.ts';
import { h, win } from './ui.ts';

export interface EdexServer { id: string; label: string; host: string; custom?: boolean }
export interface EdexServers { multi: boolean; custom: boolean; current: EdexServer; servers: EdexServer[] }
interface Probe { ok: boolean; ms?: number; types?: number; error?: string }

/** Ask the gateway to use server `id` for this browser, then reload so every product comes from it. */
async function connect(id: string, say: (t: string) => void) {
  const r = await fetch('/api/edex/select' + q({ id }), { method: 'POST' });
  if (!r.ok) { let m = `HTTP ${r.status}`; try { m = (await r.json()).error ?? m; } catch { /* keep the status */ } say(m); return; }
  sessionStorage.setItem('edexSwitched', '1'); // main.ts restores the panes after the reload
  location.reload();
}

/** The picker window: each server's state, the one in use, and (if the gateway allows it) a box for any host. */
export async function openEdexPicker() {
  const { win: w, fresh } = win('edexpick', 'EDEX Server', 520, 380); if (!fresh) return;
  const msg = h('div', { class: 'tpmsg' }), list = h('div', { class: 'edexlist' });
  w.body.replaceChildren(h('div', { class: 'hint' }, 'Pick the EDEX server this browser uses. Switching reloads the page; your panes and products come back, loaded from the new server.'), list, msg);
  let s: EdexServers;
  try { s = await json<EdexServers>('edex/servers'); } catch (e) { msg.textContent = (e as Error).message; return; }
  if (!s.multi) { msg.textContent = 'This gateway uses one EDEX server.'; return; }
  const say = (t: string) => { msg.textContent = t; };
  const row = (x: EdexServer) => {
    const st = h('span', { class: 'edexst' }, 'checking...'), on = x.host === s.current.host;
    const b = h('button', { class: on ? '' : 'primary', disabled: on, onclick: () => { b.disabled = true; b.textContent = 'Connecting...'; void connect(x.id, t => { say(t); b.disabled = false; b.textContent = 'Connect'; }); } }, on ? 'In use' : 'Connect');
    void json<Probe>('edex/probe' + q({ id: x.id })).then(p => { st.textContent = p.ok ? `answering, ${p.ms} ms` : `not answering: ${p.error ?? ''}`; st.className = `edexst ${p.ok ? 'ok' : 'bad'}`; }, e => { st.textContent = (e as Error).message; st.className = 'edexst bad'; });
    return h('div', { class: `edexrow${on ? ' on' : ''}` }, h('div', {}, h('b', {}, x.label), h('div', { class: 'hint mono' }, x.host), st), b);
  };
  const rows = s.servers.map(row);
  if (s.current.custom) rows.unshift(row(s.current));
  list.replaceChildren(...rows);
  if (s.custom) {
    const inp = h('input', { type: 'text', placeholder: 'host or host:port', 'aria-label': 'EDEX host', spellcheck: false });
    const go = () => { const v = inp.value.trim(); if (!/^[A-Za-z0-9][A-Za-z0-9.-]*(:\d{1,5})?$/.test(v)) { say('Type a host name or address, with :port if it is not 9581'); return; } void connect('host:' + v, say); };
    inp.onkeydown = e => { if (e.key === 'Enter') go(); };
    w.body.insertBefore(h('div', { class: 'edexcustom' }, h('span', {}, 'Other server'), inp, h('button', { onclick: go }, 'Connect')), msg);
  }
}
