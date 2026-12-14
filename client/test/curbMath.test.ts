import { expect, test } from 'vitest';
import { ChunkTextures, blockChunks, cssColour, ownerKey, stripOwner, stripRing, stripStyle } from '../src/curbMath';
import { ownerDisplay } from '../src/turfHud';

const sq = (x: number, y: number, w: number, ccw = true) => {
  const p = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + w }, { x, y: y + w }];
  return ccw ? p : p.reverse();
};
/** Distance from p to the polygon's boundary. */
function distTo(poly: { x: number; y: number }[], p: { x: number; y: number }): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
  }
  return best;
}
const inside = (poly: { x: number; y: number }[], p: { x: number; y: number }) => {
  let r = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) r = !r;
  }
  return r;
};

test('unowned block has no strip', () => {
  expect(stripStyle(null, false, 0)).toBeNull();
  expect(stripStyle(null, true, 0)).toBeNull();
});

test('owned 0.7 in the owner colour, dormant 0.3', () => {
  expect(stripStyle({ colour: 0xff0000, dormant: false }, false, 123)).toEqual({ colour: 0xff0000, alpha: 0.7 });
  expect(stripStyle({ colour: 0xff0000, dormant: true }, false, 123)).toEqual({ colour: 0xff0000, alpha: 0.3 });
});

test('attacked pulses 0.4..1.0 at 1 Hz and hits both ends within a second', () => {
  const o = { colour: 1, dormant: false };
  let lo = 9, hi = -9;
  for (let t = 0; t <= 1000; t += 10) {
    const a = stripStyle(o, true, t)!.alpha;
    expect(a).toBeGreaterThanOrEqual(0.4 - 1e-9);
    expect(a).toBeLessThanOrEqual(1 + 1e-9);
    lo = Math.min(lo, a); hi = Math.max(hi, a);
  }
  expect(lo).toBeLessThan(0.41);
  expect(hi).toBeGreaterThan(0.99);
  expect(stripStyle(o, true, 250)!.alpha).toBeCloseTo(stripStyle(o, true, 1250)!.alpha, 9);
});

test('cssColour parses #rrggbb, grey otherwise', () => {
  expect(cssColour('#e63946')).toBe(0xe63946);
  expect(cssColour('red')).toBe(0x8a8a8a);
});

test.each([true, false])('stripRing lies outside the block, within 1 m of it (ccw=%s)', (ccw) => {
  const poly = [...sq(0, 0, 40, ccw), ...[]];
  const [ring] = stripRing({ poly });
  expect(ring!.length).toBeGreaterThanOrEqual(4);
  for (const p of ring!) {
    expect(inside(poly, p)).toBe(false);
    const d = distTo(poly, p);
    expect(d).toBeGreaterThan(0.5);
    expect(d).toBeLessThan(1);
  }
});

test('stripRing handles a concave (L-shaped) block', () => {
  const poly = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 15 }, { x: 15, y: 15 }, { x: 15, y: 40 }, { x: 0, y: 40 }];
  const rings = stripRing({ poly });
  expect(rings).toHaveLength(1);
  for (const p of rings[0]!) {
    expect(inside(poly, p)).toBe(false);
    expect(distTo(poly, p)).toBeLessThan(1);
  }
});

test('blockChunks: home first, straddling blocks list both chunks', () => {
  const poly = sq(480, 100, 40);
  expect(blockChunks({ poly, centroid: { x: 490, y: 120 } })).toEqual(['0,0', '1,0']);
  expect(blockChunks({ poly: sq(10, 10, 20), centroid: { x: 20, y: 20 } })).toEqual(['0,0']);
});

test('ChunkTextures paints a visible chunk once, then only when a block in it changes', () => {
  const t = new ChunkTextures(10_000);
  const all = () => true;
  expect(t.plan(new Set(['0,0']), 0, all)).toEqual({ paint: ['0,0'], release: [] });
  expect(t.plan(new Set(['0,0']), 16, all)).toEqual({ paint: [], release: [] });
  t.mark(['0,0', '0,1']); // '0,1' has no texture: nothing to repaint, it is painted fresh when it shows up
  expect(t.plan(new Set(['0,0']), 32, all).paint).toEqual(['0,0']);
  expect(t.plan(new Set(['0,0', '0,1']), 48, all).paint).toEqual(['0,1']);
});

test('ChunkTextures keeps an off-screen mark until the chunk is visible', () => {
  const t = new ChunkTextures(10_000);
  t.plan(new Set(['0,0', '5,5']), 0, () => true);
  t.mark(['0,0', '5,5']);
  expect(t.plan(new Set(['0,0']), 16, () => true).paint).toEqual(['0,0']);
  expect(t.plan(new Set(['0,0']), 32, () => true).paint).toEqual([]);
  expect(t.plan(new Set(['5,5']), 48, () => true).paint).toEqual(['5,5']);
});

test('ChunkTextures releases chunks off screen longer than keepMs and repaints them on return', () => {
  const t = new ChunkTextures(1000);
  t.plan(new Set(['0,0', '1,0']), 0, () => true);
  expect(t.plan(new Set(['0,0']), 900, () => true).release).toEqual([]);
  expect(t.plan(new Set(['0,0']), 1500, () => true).release).toEqual(['1,0']);
  expect(t.size).toBe(1);
  expect(t.plan(new Set(['0,0', '1,0']), 1600, () => true).paint).toEqual(['1,0']);
});

test('ChunkTextures: a chunk with nothing to show gets no texture and is asked again', () => {
  const t = new ChunkTextures(1000);
  let owned = false;
  expect(t.plan(new Set(['0,0']), 0, () => owned).paint).toEqual([]);
  owned = true;
  expect(t.plan(new Set(['0,0']), 16, () => owned).paint).toEqual(['0,0']);
  t.drop('0,0'); // painted empty after all
  expect(t.size).toBe(0);
});

test('a crew going dormant changes the sync key and yields the 30 % strip', () => {
  const crews = new Map([['c1', { name: 'A', colour: '#e53935', dormant: false }]]);
  const before = ownerDisplay('c1', crews);
  expect(stripStyle(stripOwner(before), false, 0)!.alpha).toBe(0.7);
  crews.set('c1', { name: 'A', colour: '#e53935', dormant: true });
  const after = ownerDisplay('c1', crews);
  expect(ownerKey(after)).not.toBe(ownerKey(before));
  expect(stripStyle(stripOwner(after), false, 0)!.alpha).toBe(0.3);
  expect(ownerKey(null)).toBe('');
});
