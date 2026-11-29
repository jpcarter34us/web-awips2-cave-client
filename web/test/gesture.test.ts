import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { classify, Pinch, Taps, type XY } from '../src/gesture.ts';

test('classify phones, tablets and desktops', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
  const ipad = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15';
  const pixel = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';
  const tab = 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
  assert.deepEqual(classify(iphone, 5, true, 393, 852), { kind: 'phone', touch: true, os: 'ios', label: 'iPhone phone' });
  assert.equal(classify(ipad, 5, true, 1024, 1366).kind, 'tablet');            // iPadOS says "Macintosh"
  assert.equal(classify(ipad, 0, false, 1440, 900).kind, 'desktop');           // a real Mac
  assert.equal(classify(pixel, 5, true, 412, 915).kind, 'phone');
  assert.equal(classify(tab, 10, true, 800, 1280).kind, 'tablet');
  assert.equal(classify('Windows', 10, false, 1920, 1080).kind, 'desktop');    // touch laptop with a mouse
});
test('pinch reports scale and midpoint motion', () => {
  const p = new Pinch(); p.down(1, [100, 100]); assert.equal(p.move(1, [110, 100]), null);
  p.down(2, [200, 100]); const g = p.move(2, [290, 100])!; assert.ok(Math.abs(g.f - 2) < 1e-9); assert.deepEqual(g.mid, [200, 100]); assert.equal(g.dx, 45);
  p.up(2); assert.equal(p.n, 1); assert.equal(p.move(1, [0, 0]), null);
});
test('taps: single after the double-tap window, double, long press, drag is not a tap', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const got: string[] = [], t = new Taps({ double: () => true, onTap: p => got.push(`tap ${p}`), onDouble: p => got.push(`dbl ${p}`), onLong: p => got.push(`long ${p}`) });
    const tap = (p: XY, at: number) => { t.down(p, at); t.up(p, at + 60); };
    tap([10, 10], 0); assert.deepEqual(got, []); mock.timers.tick(300); assert.deepEqual(got, ['tap 10,10']);
    tap([50, 50], 1000); tap([55, 52], 1200); assert.deepEqual(got.slice(1), ['dbl 55,52']); mock.timers.tick(400); assert.equal(got.length, 2);
    t.down([5, 5], 2000); mock.timers.tick(600); t.up([5, 5], 2600); assert.deepEqual(got.slice(2), ['long 5,5']);
    t.down([0, 0], 3000); t.move([40, 0]); t.up([40, 0], 3100); mock.timers.tick(400); assert.equal(got.length, 3);
    const now: string[] = [], u = new Taps({ double: () => false, onTap: p => now.push(`${p}`), onDouble: () => now.push('dbl') }); u.down([1, 1], 0); u.up([1, 1], 50); assert.deepEqual(now, ['1,1']);
  } finally { mock.timers.reset(); }
});
