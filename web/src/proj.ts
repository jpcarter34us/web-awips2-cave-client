// Map projections. All forward functions return metres, [NaN, NaN] when off-projection.
export type XY = [number, number];
export interface Proj { key: string; fwd(lon: number, lat: number): XY; inv(x: number, y: number): XY }
const D = Math.PI / 180, R = 6371229;
const wrap = (d: number) => ((d + 540) % 360 + 360) % 360 - 180;

export function lcc(lon0: number, lat0: number, sp1 = lat0, sp2 = sp1, r = R, k = 1, fe = 0, fn = 0): Proj {
  const t = (p: number) => Math.tan(Math.PI / 4 + p * D / 2);
  const n = Math.abs(sp1 - sp2) < 1e-9 ? Math.sin(sp1 * D)
    : Math.log(Math.cos(sp1 * D) / Math.cos(sp2 * D)) / Math.log(t(sp2) / t(sp1));
  const F = r * k * Math.cos(sp1 * D) * Math.pow(t(sp1), n) / n;
  const rho0 = F / Math.pow(t(lat0), n);
  return {
    key: `lcc${[lon0, lat0, sp1, sp2, r, k, fe, fn]}`,
    fwd(lon, lat) {
      if (lat <= -89.9 || lat >= 90) return lat >= 90 ? [fe, fn + rho0] : [NaN, NaN];
      const rho = F / Math.pow(t(lat), n), th = n * wrap(lon - lon0) * D;
      return [fe + rho * Math.sin(th), fn + rho0 - rho * Math.cos(th)];
    },
    inv(x, y) {
      x -= fe; y = rho0 - (y - fn);
      const s = Math.sign(n), rho = s * Math.hypot(x, y), th = Math.atan2(s * x, s * y);
      return [wrap(lon0 + th / n / D), (2 * Math.atan(Math.pow(F / rho, 1 / n)) - Math.PI / 2) / D];
    },
  };
}
/** Azimuthal family on the sphere: 'st' stereographic, 'ae' equidistant. */
export function azimuthal(kind: 'st' | 'ae', lon0: number, lat0: number, r = R, k = 1, fe = 0, fn = 0): Proj {
  const s0 = Math.sin(lat0 * D), c0 = Math.cos(lat0 * D);
  return {
    key: `${kind}${[lon0, lat0, r, k, fe, fn]}`,
    fwd(lon, lat) {
      const dl = wrap(lon - lon0) * D, s = Math.sin(lat * D), c = Math.cos(lat * D);
      const cosc = s0 * s + c0 * c * Math.cos(dl);
      let f: number;
      if (kind === 'st') { if (cosc < -0.8) return [NaN, NaN]; f = 2 * r * k / (1 + cosc); }
      else { const a = Math.acos(Math.max(-1, Math.min(1, cosc))); f = a < 1e-9 ? r : r * a / Math.sin(a); }
      return [fe + f * c * Math.sin(dl), fn + f * (c0 * s - s0 * c * Math.cos(dl))];
    },
    inv(x, y) {
      x -= fe; y -= fn;
      const rho = Math.hypot(x, y); if (rho < 1e-6) return [lon0, lat0];
      const a = kind === 'st' ? 2 * Math.atan(rho / (2 * r * k)) : rho / r;
      const sa = Math.sin(a), ca = Math.cos(a);
      return [wrap(lon0 + Math.atan2(x * sa, rho * c0 * ca - y * s0 * sa) / D),
        Math.asin(Math.max(-1, Math.min(1, ca * s0 + y * sa * c0 / rho))) / D];
    },
  };
}
/** Polar stereographic true at latTs, as used by NCEP grids. */
export function polar(lon0: number, latTs: number, r = R, k = 1, fe = 0, fn = 0): Proj {
  return { ...azimuthal('st', lon0, latTs < 0 ? -90 : 90, r, k * (1 + Math.sin(Math.abs(latTs) * D)) / 2, fe, fn) };
}
export function mercator(lon0: number, sp: number, r = R, k = 1, fe = 0, fn = 0): Proj {
  const c = r * k * Math.cos(sp * D);
  return {
    key: `merc${[lon0, sp, r, k, fe, fn]}`,
    fwd: (lon, lat) => Math.abs(lat) > 89 ? [NaN, NaN] : [fe + c * wrap(lon - lon0) * D, fn + c * Math.log(Math.tan(Math.PI / 4 + lat * D / 2))],
    inv: (x, y) => [wrap(lon0 + (x - fe) / c / D), (2 * Math.atan(Math.exp((y - fn) / c)) - Math.PI / 2) / D],
  };
}
/** Plate carree; scale in metres or (r = 180/pi) degrees. */
export function latlon(lon0 = 0, r = 180 / Math.PI, sp = 0, lat0 = 0): Proj {
  const c = Math.cos(sp * D);
  return {
    key: `ll${[lon0, r, sp, lat0]}`,
    fwd: (lon, lat) => [r * c * wrap(lon - lon0) * D, r * (lat - lat0) * D],
    inv: (x, y) => [wrap(lon0 + x / (r * c) / D), lat0 + y / r / D],
  };
}
export function geos(lon0: number, h: number, a = 6378137, b = 6356752.31414, sweepX = true): Proj {
  const H = h + a, e2 = 1 - (b * b) / (a * a);
  return {
    key: `geos${[lon0, h, a, b, sweepX]}`,
    fwd(lon, lat) {
      const dl = wrap(lon - lon0) * D, pc = Math.atan((b * b) / (a * a) * Math.tan(lat * D));
      const rc = b / Math.sqrt(1 - e2 * Math.cos(pc) ** 2);
      const sx = H - rc * Math.cos(pc) * Math.cos(dl), sy = -rc * Math.cos(pc) * Math.sin(dl), sz = rc * Math.sin(pc);
      if (H * (H - sx) < sy * sy + (a * a) / (b * b) * sz * sz) return [NaN, NaN];
      const n = Math.hypot(sx, sy, sz);
      return sweepX ? [h * Math.asin(-sy / n), h * Math.atan(sz / sx)] : [h * Math.atan(-sy / sx), h * Math.asin(sz / n)];
    },
    inv(X, Y) {
      const x = X / h, y = Y / h;
      let cx = Math.cos(x), sx0 = Math.sin(x), cy = Math.cos(y), sy0 = Math.sin(y);
      // Direction to the pixel as (towards Earth, east, north).
      const dx = cx * cy, dy = sweepX ? sx0 : sx0 * cy, dz = sweepX ? cx * sy0 : sy0;
      const A = dx * dx + dy * dy + (a * a) / (b * b) * dz * dz, B = -2 * H * dx, C = H * H - a * a;
      const disc = B * B - 4 * A * C; if (disc < 0) return [NaN, NaN];
      const rs = (-B - Math.sqrt(disc)) / (2 * A);
      const X1 = H - rs * dx, Y1 = rs * dy, Z1 = rs * dz;
      return [wrap(lon0 + Math.atan2(Y1, X1) / D), Math.atan((a * a) / (b * b) * Z1 / Math.hypot(X1, Y1)) / D];
    },
  };
}
export interface Crs { name: string; params: Record<string, number>; a: number; rf: number }
export function fromCrs(c: Crs): Proj {
  const p = Object.fromEntries(Object.entries(c.params).map(([k, v]) => [k.toLowerCase(), v])) as Record<string, number>, r = p.semi_major ?? R, lo = p.central_meridian ?? 0, la = p.latitude_of_origin ?? 0;
  const k = p.scale_factor ?? 1, fe = p.false_easting ?? 0, fn = p.false_northing ?? 0, n = c.name.toLowerCase();
  if (n.includes('lambert_conformal')) return lcc(lo, la, p.standard_parallel_1 ?? la, p.standard_parallel_2 ?? p.standard_parallel_1 ?? la, r, k, fe, fn);
  if (n.includes('geostationary')) return geos(lo, p.orbital_height, p.semi_major ?? c.a, p.semi_minor ?? 6356752.31414);
  if (n.includes('stereo')) {
    if (n.includes('polar') || Math.abs(la) === 90 || n.startsWith('stereographic_north')) return polar(lo, p.standard_parallel_1 ?? p.latitude_true_scale ?? (la || 60), r, k, fe, fn);
    return azimuthal('st', lo, la, r, k, fe, fn);
  }
  if (n.includes('mercator')) return mercator(lo, p.standard_parallel_1 ?? la, r, k, fe, fn);
  if (n.includes('equidistant_cyl') || n.includes('plate')) return latlon(lo, r, p.standard_parallel_1 ?? 0, la);
  if (n.includes('azimuthal_equidistant')) return azimuthal('ae', lo, la, r, 1, fe, fn);
  if (n === 'latlon') return latlon(0);
  throw new Error(`Unsupported projection ${c.name}`);
}
/** Great-circle helpers. */
export function distAz(lon1: number, lat1: number, lon2: number, lat2: number): XY {
  const dl = (lon2 - lon1) * D, a = lat1 * D, b = lat2 * D;
  const y = Math.sin(dl) * Math.cos(b), x = Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(dl);
  return [R * Math.atan2(Math.hypot(x, y), Math.sin(a) * Math.sin(b) + Math.cos(a) * Math.cos(b) * Math.cos(dl)), (Math.atan2(y, x) / D + 360) % 360];
}
export function dest(lon: number, lat: number, az: number, d: number): XY {
  const s = d / R, a = lat * D, z = az * D;
  const la = Math.asin(Math.sin(a) * Math.cos(s) + Math.cos(a) * Math.sin(s) * Math.cos(z));
  return [wrap(lon + Math.atan2(Math.sin(z) * Math.sin(s) * Math.cos(a), Math.cos(s) - Math.sin(a) * Math.sin(la)) / D), la / D];
}
/** Bearing of true north in projected space: clockwise radians from +y. */
export function northAngle(p: Proj, lon: number, lat: number): number {
  const a = p.fwd(lon, lat), b = p.fwd(lon, Math.min(89.99, lat + 0.02));
  return Math.atan2(b[0] - a[0], b[1] - a[1]);
}
