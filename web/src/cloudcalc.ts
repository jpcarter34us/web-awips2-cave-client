// Estimated cloud-top height from an infrared brightness temperature and a model temperature profile.
// DOM-free so it can be tested.

/** Model profiles over a tile (see /api/cloudtile): t in K and z in m per pressure level, per grid point. */
export interface CloudTile { model: string; ref: number; fcst: number; lat: (number | null)[]; lon: (number | null)[]; ps: (number | null)[] | null; p: number[]; t: (number | null)[][]; z: (number | null)[][] }
export interface Lvl { p: number; t: number; z: number }
export type CloudTop =
  | { kind: 'cloud'; z: number; p: number }
  | { kind: 'above'; z: number; p: number }   // colder than the tropopause: overshooting top
  | { kind: 'surface' };                     // about as warm as the ground: clear, or fog/very low cloud

/** Grid point nearest a location, or -1. */
export function nearestPoint(tl: CloudTile, lon: number, lat: number) {
  let b = -1, bd = Infinity; const k = Math.cos(lat * Math.PI / 180);
  for (let i = 0; i < tl.lat.length; i++) { const a = tl.lat[i], o = tl.lon[i]; if (a === null || o === null) continue; const d = (a - lat) ** 2 + ((o - lon) * k) ** 2; if (d < bd) { bd = d; b = i; } }
  return b;
}
/** The point's profile from the ground up, leaving out levels below the surface. */
export function profileAt(tl: CloudTile, i: number): Lvl[] {
  const ps = tl.ps?.[i] ?? Infinity, out: Lvl[] = [];
  tl.p.forEach((p, k) => { const t = tl.t[k][i], z = tl.z[k][i]; if (t !== null && z !== null && p <= ps) out.push({ p, t, z }); });
  return out.sort((a, b) => b.p - a.p);
}
/**
 * Where the profile first reaches the brightness temperature bt (K), going up from the ground, below
 * the tropopause (the coldest level between 500 and 70 mb). The first crossing puts a low cloud at
 * the base of an inversion rather than above it.
 */
export function cloudTop(prof: Lvl[], bt: number): CloudTop | null {
  if (prof.length < 3 || !Number.isFinite(bt)) return null;
  if (bt >= prof[0].t - 1.5) return { kind: 'surface' };
  let tr = -1; prof.forEach((l, k) => { if (l.p <= 500 && l.p >= 70 && (tr < 0 || l.t < prof[tr].t)) tr = k; }); if (tr < 0) tr = prof.length - 1;
  for (let k = 0; k < tr; k++) {
    const a = prof[k], b = prof[k + 1]; if ((a.t - bt) * (b.t - bt) > 0 || a.t === b.t) continue;
    const f = (a.t - bt) / (a.t - b.t); return { kind: 'cloud', z: a.z + f * (b.z - a.z), p: a.p * Math.pow(b.p / a.p, f) };
  }
  return bt < prof[tr].t ? { kind: 'above', z: prof[tr].z, p: prof[tr].p } : null;
}
/** Readout text: "cloud top ~31 kft (RAP13 F02)". */
export function cloudText(c: CloudTop | null, src: string) {
  if (!c) return '';
  if (c.kind === 'surface') return `near ground temp: clear or fog/low cloud (${src})`;
  const kft = (z: number) => (z * 3.28084 / 1000).toFixed(z < 3000 ? 1 : 0);
  return c.kind === 'above' ? `colder than tropopause (~${kft(c.z)} kft): overshooting top (${src})` : `cloud top ~${kft(c.z)} kft / ${Math.round(c.p)} mb (${src})`;
}
