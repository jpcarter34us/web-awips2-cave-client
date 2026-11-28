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
/** Browsers allow about six connections per host, so keep two free for UI requests. */
async function slot<T>(heavy: boolean, fn: () => Promise<T>): Promise<T> {
  if (heavy && active >= 4) await new Promise<void>(r => queue.push(r));
  active++;
  try { return await fn(); } finally { active--; queue.shift()?.(); }
}
export const q = (o: Record<string, string | number>) => '?' + new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)]));
async function fail(r: Response): Promise<never> {
  let m = `HTTP ${r.status}`;
  try { m = (await r.json()).error ?? m; } catch { /* not JSON */ }
  throw new Error(m);
}
export async function json<T>(path: string): Promise<T> {
  const r = await fetch('/api/' + path); if (!r.ok) await fail(r); return r.json();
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
  return slot(true, async () => {
    const r = await fetch('/api/' + path); if (!r.ok) await fail(r);
    const buf = await r.arrayBuffer(), n = new DataView(buf).getUint32(0, true);
    return { h: JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), buf, off: 4 + n };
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
