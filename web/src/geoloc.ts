// The device's location from the browser (Geolocation API), for "Use my location as home" and its map
// marker. The last fix is kept so the home view is ready at startup before a new one arrives.

export interface Loc { lat: number; lon: number; acc: number; t: number }
/** A stored location, or null if it is not one. */
export function checkLoc(v: unknown): Loc | null {
  const o = v as Partial<Loc> | null, n = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
  return o && n(o.lat) && n(o.lon) && n(o.t) && Math.abs(o.lat!) <= 90 && Math.abs(o.lon!) <= 180 ? { lat: o.lat!, lon: o.lon!, acc: n(o.acc) ? Math.max(0, o.acc!) : 0, t: o.t! } : null;
}
/** "35.22N 97.44W (±30 m)". */
export function locText(l: Loc) {
  const a = l.acc >= 1000 ? `${(l.acc / 1000).toFixed(l.acc < 10e3 ? 1 : 0)} km` : `${Math.round(l.acc)} m`;
  return `${Math.abs(l.lat).toFixed(2)}${l.lat < 0 ? 'S' : 'N'} ${Math.abs(l.lon).toFixed(2)}${l.lon < 0 ? 'W' : 'E'}${l.acc ? ` (±${a})` : ''}`;
}
/** "just now", "12 min ago", "3 h ago", "2 days ago". */
export function ageText(t: number, now = Date.now()) {
  const m = Math.max(0, Math.round((now - t) / 60000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
}
/** Why the browser gave no location (GeolocationPositionError codes 1-3). */
export function geoErrorText(code: number) {
  return code === 1 ? 'Location permission was denied. Allow location for this site in the browser settings, then try again.'
    : code === 2 ? 'The device could not determine its location.' : code === 3 ? 'Finding the location took too long. Try again.' : 'The location could not be found.';
}

let cur: Loc | null | undefined;
/** The last known location (from this session or a stored one). */
export function myLoc(): Loc | null {
  if (cur === undefined) { try { cur = checkLoc(JSON.parse(localStorage.getItem('geoLoc') ?? 'null')); } catch { cur = null; } }
  return cur;
}
/** Ask the browser for the location now; it may prompt for permission the first time. */
export function locate(): Promise<Loc> {
  if (!isSecureContext) return Promise.reject(new Error('The browser only shares location with secure pages: open WebCAVE over HTTPS (or on localhost).'));
  if (!('geolocation' in navigator)) return Promise.reject(new Error('This browser has no location service.'));
  return new Promise((ok, fail) => navigator.geolocation.getCurrentPosition(p => {
    cur = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() };
    try { localStorage.setItem('geoLoc', JSON.stringify(cur)); } catch { /* private mode */ }
    ok(cur);
  }, e => fail(new Error(geoErrorText(e.code))), { enableHighAccuracy: false, timeout: 20000, maximumAge: 60000 }));
}
/** Forget the stored location (when the option is turned off). */
export function forgetLoc() { cur = null; try { localStorage.removeItem('geoLoc'); } catch { /* private mode */ } }
