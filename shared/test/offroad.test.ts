import { test, expect } from 'vitest';
import { makeTestData, nid } from './helpers';
import { buildCollision, isSolid, resolveCircle } from '../src/collision';

function tiny() {
  const d = makeTestData();
  d.buildings = [];
  // one horizontal residential road y=0 (x 0..400) only, plus a green park far away
  d.roads.edges = [{ id: 1, a: nid(0), b: nid(4), oneway: false, cls: 'residential' }];
  d.areas = [{ kind: 'green', poly: [{ x: 250, y: 300 }, { x: 350, y: 300 }, { x: 350, y: 400 }, { x: 250, y: 400 }] }];
  return buildCollision(d, { offroadSolid: true });
}
const ci = tiny();

test('point on road is walkable', () => expect(isSolid(ci, { x: 200, y: 0 })).toBe(false));
test('sidewalk edge is walkable, beyond it solid', () => {
  expect(isSolid(ci, { x: 200, y: 7 })).toBe(false); // 4.5 + 3 = 7.5
  expect(isSolid(ci, { x: 200, y: 8.5 })).toBe(true); // 4.5 + 3 + 1
});
test('green polygon far from roads is walkable', () => {
  expect(isSolid(ci, { x: 300, y: 350 })).toBe(false);
  expect(isSolid(ci, { x: 200, y: 350 })).toBe(true);
});
test('outside boundary is solid', () => expect(isSolid(ci, { x: 500, y: 0 })).toBe(true));
test('resolveCircle pushes back toward the road corridor', () => {
  const r = resolveCircle(ci, { x: 200, y: 12 }, 2);
  expect(r.hit).toBe(true);
  expect(r.y).toBeLessThan(12);
  expect(r.y).toBeLessThanOrEqual(7.5 - 2 + 0.6);
  expect(isSolid(ci, { x: r.x, y: r.y })).toBe(false);
});
test('circle clear in corridor is untouched', () =>
  expect(resolveCircle(ci, { x: 200, y: 0 }, 2)).toMatchObject({ x: 200, y: 0, hit: false }));
