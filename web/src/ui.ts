import { classify, type Device } from './gesture.ts';
/** A menu entry; art is a small picture after the label (e.g. a line pattern sample). */
export type Item = null | { label: string; sub?: Item[] | (() => Item[]); run?: () => void; key?: string; on?: () => boolean; off?: boolean; art?: () => Node };
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: (Node | string | null)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (k === 'class') e.className = v; else if (k.startsWith('on')) (e as any)[k] = v; else if (k in e) (e as any)[k] = v; else e.setAttribute(k, v);
  e.append(...kids.filter(k => k !== null) as Node[]); return e;
}
let open: HTMLElement[] = [];
export function closeMenus(from = 0) { open.splice(from).forEach(m => m.remove()); if (!from) document.querySelectorAll('.mb.open').forEach(x => x.classList.remove('open')); }
addEventListener('pointerdown', e => { if (!(e.target as HTMLElement).closest('.menu,.mb')) closeMenus(); }, true);
addEventListener('keydown', e => { if (e.key === 'Escape') closeMenus(); });
export function menu(items: Item[], x: number, y: number, depth = 0) {
  closeMenus(depth); const m = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (!it) { m.append(h('hr')); continue; }
    const b = h('button', { class: 'mi' + (it.sub ? ' sub' : ''), role: 'menuitem', disabled: !!it.off }, h('span', { class: 'chk' }, it.on?.() ? '✓' : ''), h('span', { class: 'ml' }, it.label, it.art?.() ?? null), h('span', { class: 'mk' }, it.sub ? '▸' : it.key ?? ''));
    const sub = () => { if (it.sub) { const r = b.getBoundingClientRect(); menu(typeof it.sub === 'function' ? it.sub() : it.sub, r.right - 2, r.top - 5, depth + 1); const c = open[depth + 1]; if (c && c.offsetLeft < r.right - 10) c.style.left = Math.max(0, r.left - c.offsetWidth + 2) + 'px'; } else closeMenus(depth + 1); };
    b.onpointerenter = sub; b.onclick = () => { if (it.sub) sub(); else { closeMenus(); it.run?.(); } }; m.append(b);
  }
  document.body.append(m); open[depth] = m;
  m.style.left = Math.max(0, Math.min(x, innerWidth - m.offsetWidth - 4)) + 'px'; m.style.top = Math.max(0, Math.min(y, innerHeight - m.offsetHeight - 4)) + 'px';
}
let z = 50;
export interface Win { el: HTMLElement; body: HTMLElement; close(): void; title(t: string): void }
const wins = new Map<string, Win>();
/** Movable, resizable dialog; opening the same id again focuses it. */
export function win(id: string, title: string, w: number, hgt: number, onClose?: () => void): { win: Win; fresh: boolean } {
  const old = wins.get(id); if (old) { old.el.style.zIndex = String(++z); return { win: old, fresh: false }; }
  const body = h('div', { class: 'wbody' }), tt = h('span', {}, title), bar = h('div', { class: 'wbar' }, tt, h('button', { class: 'wx', title: 'Close', onclick: () => o.close() }, '✕'));
  const el = h('div', { class: 'win', role: 'dialog', 'aria-label': title }, bar, body), n = wins.size;
  w = Math.min(w, innerWidth - 16); hgt = Math.min(hgt, innerHeight - 70);
  Object.assign(el.style, { width: w + 'px', height: hgt + 'px', left: Math.max(8, Math.min(innerWidth - w - 8, innerWidth * .5 - w / 2 + n * 24)) + 'px', top: Math.max(60, Math.min(innerHeight - hgt - 30, 90 + n * 24)) + 'px', zIndex: String(++z) });
  el.addEventListener('pointerdown', () => { el.style.zIndex = String(++z); });
  bar.onpointerdown = e => {
    if ((e.target as HTMLElement).tagName === 'BUTTON') return; bar.setPointerCapture(e.pointerId); const ox = e.clientX - el.offsetLeft, oy = e.clientY - el.offsetTop;
    bar.onpointermove = m => { el.style.left = Math.max(-w + 80, Math.min(innerWidth - 60, m.clientX - ox)) + 'px'; el.style.top = Math.max(0, Math.min(innerHeight - 30, m.clientY - oy)) + 'px'; }; bar.onpointerup = () => { bar.onpointermove = null; };
  };
  const o: Win = { el, body, close() { el.remove(); wins.delete(id); onClose?.(); }, title(t) { tt.textContent = t; } };
  document.body.append(el); wins.set(id, o); return { win: o, fresh: true };
}
/** Close one dialog if it is open. */
export function closeWin(id: string) { wins.get(id)?.close(); }
/** Close every dialog; their close handlers detach any tools they own. */
export function closeWindows() { [...wins.values()].forEach(w => w.close()); }
export function field(label: string, c: HTMLElement) { return h('label', { class: 'field' }, h('span', {}, label), c); }
export function select(opts: string[] | [string, string][], val: string, on: (v: string) => void) {
  const s = h('select', { onchange: () => on(s.value) }, ...opts.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return h('option', { value: v, selected: v === val }, t); })); return s;
}
export function range(min: number, max: number, step: number, val: number, on: (v: number) => void) { const r = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), oninput: () => on(+r.value) }); r.value = String(val); return r; }
/** The device this page is running on (phone, tablet or desktop; touch or not). */
export const device: Device = typeof navigator === 'undefined' ? classify('', 0, false, 1920, 1080)
  : classify(navigator.userAgent, navigator.maxTouchPoints ?? 0, matchMedia('(pointer: coarse)').matches, screen.width, screen.height);
export type DblTap = 'sample' | 'zoom' | 'off';
export type MobileMode = 'auto' | 'on' | 'off';
/** User preferences kept in the browser. */
export const prefs = {
  /** Wheel and box zoom in the Skew-T and cross sections (on unless turned off). */
  get plotZoom() { return localStorage.getItem('plotZoom') !== '0'; },
  set plotZoom(v: boolean) { localStorage.setItem('plotZoom', v ? '1' : '0'); listeners.forEach(f => f()); },
  /** Touch gestures (pinch zoom, long-press menu, double tap): on by default on touch devices. */
  get touch() { const v = localStorage.getItem('touchGestures'); return v === null ? device.touch : v === '1'; },
  set touch(v: boolean) { localStorage.setItem('touchGestures', v ? '1' : '0'); listeners.forEach(f => f()); },
  /** What a double tap on the map does: pin a sample readout (default), zoom in, or nothing. */
  get dblTap(): DblTap { const v = localStorage.getItem('dblTap'); return v === 'zoom' || v === 'off' ? v : 'sample'; },
  set dblTap(v: DblTap) { localStorage.setItem('dblTap', v); listeners.forEach(f => f()); },
  /** Mobile layout (compact toolbar, side panes hidden): automatic on phones and small windows, always on, or off. */
  get mobile(): MobileMode { const v = localStorage.getItem('mobileMode'); return v === 'on' || v === 'off' ? v : 'auto'; },
  set mobile(v: MobileMode) { localStorage.setItem('mobileMode', v); listeners.forEach(f => f()); },
  /** In mobile layout, Sample uses a crosshair fixed at the centre of the map (on unless turned off). */
  get centreSample() { return localStorage.getItem('centreSample') !== '0'; },
  set centreSample(v: boolean) { localStorage.setItem('centreSample', v ? '1' : '0'); listeners.forEach(f => f()); },
  /** Start with the side panes hidden on phones (on unless turned off). */
  get phoneNoSides() { return localStorage.getItem('phoneNoSides') !== '0'; },
  set phoneNoSides(v: boolean) { localStorage.setItem('phoneNoSides', v ? '1' : '0'); listeners.forEach(f => f()); },
  /** What dragging a Skew-T or cross section does: pan (default) or draw a zoom box (marquee). */
  get dragBox() { return localStorage.getItem('zoomDrag') === 'box'; },
  set dragBox(v: boolean) { localStorage.setItem('zoomDrag', v ? 'box' : 'pan'); listeners.forEach(f => f()); },
  /** In mobile layout, side panes slide out over the map from a button, with Hide (off unless turned on). */
  get sideDrawer() { return localStorage.getItem('sideDrawer') === '1'; },
  set sideDrawer(v: boolean) { localStorage.setItem('sideDrawer', v ? '1' : '0'); listeners.forEach(f => f()); },
  /** Use the browser's location as the home view, with a marker on the map (off unless turned on). */
  get geoHome() { return localStorage.getItem('geoHome') === '1'; },
  set geoHome(v: boolean) { localStorage.setItem('geoHome', v ? '1' : '0'); listeners.forEach(f => f()); },
  /** Show the event tracking number (e.g. "Tornado Warning #23") in hazard samples and lists (off unless turned on). */
  get wwaNumber() { return localStorage.getItem('wwaNumber') === '1'; },
  set wwaNumber(v: boolean) { localStorage.setItem('wwaNumber', v ? '1' : '0'); listeners.forEach(f => f()); },
  /** Double-click (double tap) a watch, warning or advisory while sampling to open its text (on unless turned off). */
  get wwaDblText() { return localStorage.getItem('wwaDblText') !== '0'; },
  set wwaDblText(v: boolean) { localStorage.setItem('wwaDblText', v ? '1' : '0'); listeners.forEach(f => f()); },
  /** Text Products: also fetch local WFO products from api.weather.gov (off by default: EDEX only). */
  get nwsText() { return localStorage.getItem('nwsText') === '1'; },
  set nwsText(v: boolean) { localStorage.setItem('nwsText', v ? '1' : '0'); listeners.forEach(f => f()); },
  /** Model-estimated cloud-top height in the sample of IR satellite channels (on unless turned off). */
  get irCloudTop() { return localStorage.getItem('irCloudTop') !== '0'; },
  set irCloudTop(v: boolean) { localStorage.setItem('irCloudTop', v ? '1' : '0'); listeners.forEach(f => f()); },
};
const listeners = new Set<() => void>();
/** Call fn when a preference changes; returns the unsubscribe. */
export function onPrefs(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
