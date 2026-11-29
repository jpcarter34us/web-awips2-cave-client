import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FULL, boxSpan, coversView, isFull, panSpan, zoomSpan, zoomView, VIEW_DEFAULT, type SkewGeo } from '../src/plotcalc.ts';
import { describePath } from '../src/api.ts';

const near = (a: number, b: number, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);

test('zoomSpan keeps the point under the cursor and stays inside 0..1', () => {
  const z = zoomSpan(FULL, 4, .5); near(z[0], .375); near(z[1], .625);
  const a = zoomSpan([.2, .6], 2, .25); near(a[0] + .25 * (a[1] - a[0]), .3); // cursor point fixed
  assert.deepEqual(zoomSpan([.1, .3], .1, .5), [0, 1]);                        // zooming out stops at the full axis
  const e = zoomSpan(FULL, 4, 0); near(e[0], 0); near(e[1], .25);
  near(zoomSpan(FULL, 1e6, .5, .02)[1] - zoomSpan(FULL, 1e6, .5, .02)[0], .02); // smallest span
});
test('panSpan and boxSpan', () => {
  const p = panSpan([.2, .4], .5); near(p[0], .3); near(p[1], .5);
  assert.deepEqual(panSpan([.8, 1], 1), [.8, 1]);
  const b = boxSpan([.2, .6], .25, .75); near(b[0], .3); near(b[1], .5);
  assert.ok(isFull(FULL) && !isFull(b));
});
test('zoomView keeps the sampled T and p under the cursor', () => {
  const g: SkewGeo = { x0: 40, x1: 840, y0: 20, y1: 620, skew: 500 }, v = VIEW_DEFAULT;
  const Y = (w: typeof v, p: number) => g.y0 + (g.y1 - g.y0) * Math.log(p / w.pt) / Math.log(w.pb / w.pt);
  const X = (w: typeof v, t: number, p: number) => g.x0 + (g.x1 - g.x0) * (t - w.tmin) / (w.tmax - w.tmin) + g.skew * (1 - (Y(w, p) - g.y0) / (g.y1 - g.y0));
  const t = 12, p = 700, mx = X(v, t, p), my = Y(v, p), z = zoomView(v, g, t, p, mx, my, 3);
  near(X(z, t, p), mx, 1e-6); near(Y(z, p), my, 1e-6); near(z.tmax - z.tmin, 30); assert.ok(!coversView(z, v));
  const out = zoomView(z, g, t, p, mx, my, 1 / 10); assert.ok(out.pb <= 1100 && out.pt >= 10 && coversView(out, v));
  const pan = zoomView(z, g, t, p, mx + 50, my, 1); near(X(pan, t, p), mx + 50, 1e-6); near(pan.tmax - pan.tmin, z.tmax - z.tmin);
});
test('describePath names gateway requests', () => {
  const d = describePath('radar/data?icao=kiln&code=153&tilt=0.5&ref=1764339120000');
  assert.equal(d.what, 'Radar sweep'); assert.equal(d.detail, 'KILN 153 0.5 28/1412Z');
  assert.equal(describePath('grid/data?model=HRRR&param=T&fcst=10800&maxdim=2000').detail, 'HRRR T F003');
  assert.equal(describePath('maps/city').what, 'Map city');
});
