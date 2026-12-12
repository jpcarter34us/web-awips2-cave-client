// 3D Radar: the per-frame storm maths, off the main thread so orbiting and the loop stay smooth.
import { columns, findCells, stormRelative, type Env, type VolHeader } from './r3dcalc.ts';

export type WorkReq =
  | { id: number; op: 'cols'; h: VolHeader; q: Uint8Array; env: Env | null }
  | { id: number; op: 'srv'; h: VolHeader; q: Uint8Array; mo: [number, number] };

self.onmessage = (e: MessageEvent<WorkReq>) => {
  const r = e.data;
  try {
    if (r.op === 'cols') {
      const cols = columns({ h: r.h, q: r.q }, r.env), cells = findCells(cols);
      postMessage({ id: r.id, cols, cells }, { transfer: [cols.comp, cols.top18, cols.top30, cols.top50, cols.vil, cols.mesh, cols.base, cols.baseZ].map(a => a.buffer) });
    } else {
      const q = stormRelative({ h: r.h, q: r.q }, r.mo);
      postMessage({ id: r.id, q }, { transfer: [q.buffer] });
    }
  } catch (err) { postMessage({ id: r.id, err: String(err) }); }
};
