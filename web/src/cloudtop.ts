// IR cloud-top height in the satellite sample: fetches model profile tiles once the cursor settles.
import { json, q } from './api.ts';
import { cloudText, cloudTop, nearestPoint, profileAt, type CloudTile } from './cloudcalc.ts';

const tiles = new Map<string, CloudTile | 'busy' | Error>();
let wait = 0, waitKey = '';
/** Cloud-top text for the sampled brightness temperature; '' or a loading note until the model tile arrives. */
export function cloudTopText(lon: number, lat: number, valid: number, btK: number, redraw: () => void): string {
  const k = `${Math.floor(lat / 2) * 2}/${Math.floor(lon / 2) * 2}/${Math.round(valid / 3600e3)}`, have = tiles.get(k);
  if (have instanceof Error) return `cloud top: ${have.message}`;
  if (have === 'busy') return 'cloud top: getting model profile...';
  if (have) { const i = nearestPoint(have, lon, lat); return i < 0 ? '' : cloudText(cloudTop(profileAt(have, i), btK), `${have.model} F${String(Math.round(have.fcst / 3600)).padStart(2, '0')}`); }
  // Only ask once the cursor has rested in a tile, so sweeping across the map does not queue requests.
  if (waitKey !== k) {
    clearTimeout(wait); waitKey = k;
    wait = window.setTimeout(() => {
      waitKey = ''; tiles.set(k, 'busy'); redraw();
      json<CloudTile>('cloudtile' + q({ lat: lat.toFixed(2), lon: lon.toFixed(2), valid })).then(t => tiles.set(k, t), e => { tiles.set(k, e as Error); setTimeout(() => { if (tiles.get(k) instanceof Error) tiles.delete(k); }, 60e3); }).finally(redraw);
      if (tiles.size > 80) tiles.delete(tiles.keys().next().value!);
    }, 350);
  }
  return 'cloud top: hold still for the model estimate';
}
