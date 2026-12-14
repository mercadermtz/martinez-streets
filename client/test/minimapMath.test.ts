import { expect, test } from 'vitest';
import { clampToRadius, headingRotation, worldToMinimap, worldToMinimapInto } from '../src/minimapMath';

test('a point straight ahead maps to straight up, whatever the heading', () => {
  for (const h of [0, Math.PI / 2, Math.PI, -Math.PI / 2, 1.1]) {
    const r = worldToMinimap(Math.cos(h) * 100, Math.sin(h) * 100, h, 0.5);
    expect(r.x).toBeCloseTo(0);
    expect(r.y).toBeCloseTo(-50);
  }
});

test('a point to the right of the player maps to the right', () => {
  for (const h of [0, Math.PI / 2, 2.3]) {
    // Clockwise-positive angles with y south: right of heading h is h + 90 degrees.
    const r = worldToMinimap(Math.cos(h + Math.PI / 2) * 100, Math.sin(h + Math.PI / 2) * 100, h, 1);
    expect(r.x).toBeCloseTo(100);
    expect(r.y).toBeCloseTo(0);
  }
  // Facing east: south is on the right, north on the left, behind is down.
  expect(worldToMinimap(0, 10, 0, 1).x).toBeCloseTo(10);
  expect(worldToMinimap(0, -10, 0, 1).x).toBeCloseTo(-10);
  expect(worldToMinimap(-10, 0, 0, 1).y).toBeCloseTo(10);
});

test('scale multiplies distance only', () => {
  const r = worldToMinimap(30, 40, 0.3, 0.1);
  expect(Math.hypot(r.x, r.y)).toBeCloseTo(5);
});

test('clampToRadius leaves inside points alone and keeps direction outside', () => {
  expect(clampToRadius(3, 4, 10)).toEqual({ x: 3, y: 4, clamped: false });
  const c = clampToRadius(60, 80, 50);
  expect(c.clamped).toBe(true);
  expect(c.x).toBeCloseTo(30);
  expect(c.y).toBeCloseTo(40);
  expect(Math.atan2(c.y, c.x)).toBeCloseTo(Math.atan2(80, 60));
});

test('headingRotation points the heading straight up and the out-param variant agrees', () => {
  expect(headingRotation(0)).toBeCloseTo(-Math.PI / 2);
  expect(headingRotation(Math.PI / 2)).toBeCloseTo(-Math.PI);
  const out = { x: 0, y: 0 };
  expect(worldToMinimapInto(30, 40, 0.3, 0.1, out)).toBe(out);
  expect(out).toEqual(worldToMinimap(30, 40, 0.3, 0.1));
});
