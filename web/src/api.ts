import type { Crs } from './proj.ts';
export type Time = [number, number];            // [ref ms, forecast s]
export interface Geo { crs: Crs; nx: number; ny: number; extent: [number, number, number, number] }
export interface GridHeader extends Geo { kind: string; unit: string; scale: number; offset: number; min: number; max: number; empty: boolean }
export interface Grid { h: GridHeader; q: Uint16Array }
export interface RadarHeader { icao: string; code: number; lat: number; lon: number; elev: number; vcp: number; scale: number; offset: number; first: number; lut: (number | null)[] | null; unit: string; mode: 'radial' | 'raster'; nr: number; ng: number; gate: number }
export interface Radar { h: RadarHeader; az: Float32Array; data: Uint8Array }
export interface Ob { id: string; t: number; lon: number; lat: number; temp: number | null; dew: number | null; wd: number | null; ws: number | null; wg: number | null; slp: number | null; vis: number | null; raw: string }
export interface Warn { office: string; phensig: string; etn: string; act: string; issue: number; start: number; end: number; ref: number; vtec: string; ugc: string; rings: number[][][] }
export interface Feature { r: number[][][]; p: Record<string, string> }

let active = 0; const queue: (() => void)[] = [];
export const net = { get busy() { return active + queue.length; } };

/** One gateway request, for the load activity window. */
export interface Req { id: number; path: string; state: 'queued' | 'active' | 'done' | 'error'; t0: number; ts?: number; t1?: number; bytes?: number; err?: string }
/** Requests still running or waiting, plus the most recent finished ones (newest last). */
export const reqLog: Req[] = [];
const KEEP = 250; let reqId = 0; const watchers = new Set<() => void>();
/** Call fn whenever a request starts, changes state or finishes; returns the unsubscribe. */
export function watchRequests(fn: () => void) { watchers.add(fn); return () => { watchers.delete(fn); }; }
let notifyQ = false;
const notify = () => { if (notifyQ) return; notifyQ = true; queueMicrotask(() => { notifyQ = false; watchers.forEach(f => f()); }); };
function track(path: string, queued: boolean): Req {
  const r: Req = { id: ++reqId, path, state: queued ? 'queued' : 'active', t0: Date.now() }; if (!queued) r.ts = r.t0; reqLog.push(r);
  // Drop the oldest finished entries past the limit; pending ones always stay.
  for (let i = 0; reqLog.length > KEEP && i < reqLog.length;) { if (reqLog[i].state === 'done' || reqLog[i].state === 'error') reqLog.splice(i, 1); else i++; }
  notify(); return r;
}
const begin = (r: Req) => { r.state = 'active'; r.ts = Date.now(); notify(); };
const finish = (r: Req, bytes?: number, err?: string) => { r.state = err === undefined ? 'done' : 'error'; r.t1 = Date.now(); r.bytes = bytes; r.err = err; notify(); };
/** Forget finished requests. */
export function clearRequests() { for (let i = reqLog.length - 1; i >= 0; i--) if (reqLog[i].state === 'done' || reqLog[i].state === 'error') reqLog.splice(i, 1); notify(); }

/** Browsers allow about six connections per host, so keep two free for UI requests. */
async function slot<T>(heavy: boolean, r: Req, fn: () => Promise<T>): Promise<T> {
  if (heavy && active >= 4) await new Promise<void>(res => queue.push(res));
  active++; begin(r);
  try { return await fn(); } finally { active--; queue.shift()?.(); }
}
/** Fetch through the log: records queueing, timing, size and errors. */
async function logged<T>(path: string, heavy: boolean, read: (r: Response) => Promise<[T, number]>): Promise<T> {
  const rec = track(path, heavy && active >= 4);
  try {
    const v = await slot(heavy, rec, async () => { const r = await fetch('/api/' + path); if (!r.ok) await fail(r); return read(r); });
    finish(rec, v[1]); return v[0];
  } catch (e) { finish(rec, undefined, (e as Error).message); throw e; }
}
export const q = (o: Record<string, string | number>) => '?' + new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)]));
async function fail(r: Response): Promise<never> {
  let m = `HTTP ${r.status}`;
  try { m = (await r.json()).error ?? m; } catch { /* not JSON */ }
  throw new Error(m);
}
export async function json<T>(path: string): Promise<T> {
  return logged(path, false, async r => { const t = await r.text(); return [JSON.parse(t) as T, t.length]; });
}
const memo = new Map<string, Promise<unknown>>();
/** Forget cached metadata (parameter, level and site lists) so it is asked for again. */
export const clearMemo = () => memo.clear();
export function cachedJson<T>(path: string): Promise<T> {
  let p = memo.get(path) as Promise<T> | undefined;
  if (!p) { p = json<T>(path); memo.set(path, p); p.catch(() => memo.delete(path)); }
  return p;
}
export async function bin(path: string): Promise<{ h: any; buf: ArrayBuffer; off: number }> {
  return logged(path, true, async r => {
    const buf = await r.arrayBuffer(), n = new DataView(buf).getUint32(0, true);
    return [{ h: JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), buf, off: 4 + n }, buf.byteLength];
  });
}
export async function grid(path: string): Promise<Grid> {
  const { h, buf, off } = await bin(path);
  return { h, q: new Uint16Array(buf, off, h.nx * h.ny) };
}
export async function radar(path: string): Promise<Radar> {
  const { h, buf, off } = await bin(path);
  const az = h.mode === 'radial' ? new Float32Array(buf, off, h.nr) : new Float32Array(0);
  return { h, az, data: new Uint8Array(buf, off + az.byteLength, h.nr * h.ng) };
}

const API_NAMES: Record<string, string> = {
  'grid/data': 'Model grid', 'grid/times': 'Model times', 'grid/params': 'Model parameters', 'grid/levels': 'Model levels', 'grid/models': 'Model list', 'grid/ptype': 'Precip type',
  'radar/data': 'Radar sweep', 'radar/times': 'Radar times', 'radar/tilts': 'Radar tilts', 'radar/sites': 'Radar sites', 'radar/sti': 'Storm tracks', 'radar/vwp': 'VAD winds',
  'sat/data': 'Satellite image', 'sat/times': 'Satellite times', 'sat/rgb/data': 'Satellite RGB', 'sat/rgb/times': 'Satellite RGB times', 'sat/sectors': 'Satellite sectors', 'sat/params': 'Satellite channels',
  'raob/data': 'RAOB sounding', 'raob/times': 'RAOB times', 'raob/stations': 'RAOB stations', 'raob/plot': 'Upper air plot', modelsounding: 'Model sounding', xsect: 'Cross section',
  obs: 'Surface obs', warnings: 'Hazards', 'warnings/text': 'Product text', status: 'EDEX status', wfos: 'Office list', cache: 'Cache stats',
  'spc/outlook': 'SPC outlook', 'spc/md': 'SPC discussions', 'wpc/fronts': 'WPC fronts',
};
const fmtRef = (v: string) => { const n = +v; if (!(n > 1e11)) return v; const d = new Date(n); return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}Z`; };
/** A readable name for a gateway path: "Radar sweep KILN 153 0.5 28/1412Z". */
export function describePath(path: string): { what: string; detail: string } {
  const [p, qs = ''] = path.split('?'), u = new URLSearchParams(qs), parts: string[] = [];
  for (const [k, v] of u) {
    if (['maxdim', 'shade', 'lat1', 'lon1', 'lat2', 'lon2'].includes(k)) continue;
    if (k === 'ref' || k === 'valid') parts.push(fmtRef(v));
    else if (k === 'fcst') parts.push(`F${String(Math.round(+v / 3600)).padStart(3, '0')}`);
    else if (k === 'icao' || k === 'station') parts.push(v.toUpperCase());
    else parts.push(v);
  }
  const what = API_NAMES[p] ?? (p.startsWith('maps/') ? `Map ${p.slice(5)}` : p);
  return { what, detail: parts.join(' ') };
}
