import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadGameMap } from '../src/gameMap';
import { nearestNode } from '../src/roadGraph';
import { makeRng } from '../src/rng';

describe('nearestNode grid vs linear scan (real map)', () => {
  const data = JSON.parse(readFileSync(new URL('../data/martinez.json', import.meta.url), 'utf8'));
  const g = loadGameMap(data).graph;
  const linear = (p: { x: number; y: number }): number => {
    let best = -1;
    let bd = Infinity;
    for (let i = 0; i < g.xs.length; i++) {
      const dx = (g.xs[i] as number) - p.x;
      const dy = (g.ys[i] as number) - p.y;
      const d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = i; }
    }
    return g.ids[best] as number;
  };
  test('matches on 600 random points inside and far outside the map', () => {
    const minX = Math.min(...g.xs), maxX = Math.max(...g.xs), minY = Math.min(...g.ys), maxY = Math.max(...g.ys);
    const rng = makeRng(11);
    for (let i = 0; i < 600; i++) {
      const k = i % 3 === 0 ? 5 : 1;
      const p = {
        x: minX - (k - 1) * 1000 + rng.next() * (maxX - minX + 2 * (k - 1) * 1000),
        y: minY - (k - 1) * 1000 + rng.next() * (maxY - minY + 2 * (k - 1) * 1000),
      };
      expect(nearestNode(g, p)).toBe(linear(p));
    }
  });
  test('an exact tie returns the lowest index, like the scan', () => {
    const a = { x: g.xs[0] as number, y: g.ys[0] as number };
    const b = { x: g.xs[1] as number, y: g.ys[1] as number };
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    expect(nearestNode(g, mid)).toBe(linear(mid));
    expect(nearestNode(g, a)).toBe(linear(a));
  });
  test('non-finite input does not loop and matches the scan', () => {
    for (const p of [{ x: NaN, y: 0 }, { x: Infinity, y: 0 }, { x: 0, y: -Infinity }]) {
      expect(nearestNode(g, p)).toBe(linear(p));
    }
  });
});
