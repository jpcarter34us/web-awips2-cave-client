// Radar cross sections: reflectivity between tilts along a line. DOM-free so it can be tested.
import { beamHeight } from './geom.ts';

/** Value for "sampled, but below the display threshold": lets echoes fade out between tilts. */
export const CLEAR = -10;
/** "Sampled, nothing there" for products that must not blend toward a value (velocity, dual-pol). */
export const EMPTY = -1e6;
/** WSR-88D half-power beam width, degrees. */
export const BEAM = 0.95;
export const halfWidth = (range: number) => range * Math.tan(BEAM / 2 * Math.PI / 180);

/**
 * Reflectivity at height z (m above the radar) and ground range (m), from the tilts' values at
 * that range. vals[k] is NaN where tilt k did not sample (out of range or missing), CLEAR where it
 * saw nothing. Linear in height between the beam centres above and below; within half a beam
 * width of a single tilt that tilt's value; NaN where no beam reached. With `nearest` (categories
 * such as hydrometeor class), or where either beam is EMPTY, the nearer beam's value within half a
 * beam width of it, else EMPTY.
 */
export function between(z: number, range: number, elevs: number[], vals: number[], nearest = false): number {
  const w = halfWidth(range); let lo = -1, hi = -1;
  for (let k = 0; k < elevs.length; k++) {
    if (Number.isNaN(vals[k])) continue; const hk = beamHeight(range, elevs[k]);
    if (hk <= z && (lo < 0 || hk > beamHeight(range, elevs[lo]))) lo = k;
    if (hk >= z && (hi < 0 || hk < beamHeight(range, elevs[hi]))) hi = k;
  }
  if (lo >= 0 && hi >= 0) {
    const a = beamHeight(range, elevs[lo]), b = beamHeight(range, elevs[hi]);
    if (b - a < 1e-6) return vals[lo];
    if (!nearest && vals[lo] > EMPTY && vals[hi] > EMPTY) return vals[lo] + (vals[hi] - vals[lo]) * (z - a) / (b - a);
    return Math.min(z - a, b - z) <= w ? vals[z - a <= b - z ? lo : hi] : EMPTY;
  }
  const k = lo >= 0 ? lo : hi; if (k < 0) return NaN;
  return Math.abs(z - beamHeight(range, elevs[k])) <= w ? vals[k] : NaN;
}
