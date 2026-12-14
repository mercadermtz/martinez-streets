import { expect, test } from 'vitest';
import { edgeArrow, formatClock } from '../src/hudMath';

test('formatClock', () => {
  expect(formatClock(900)).toBe('15:00');
  expect(formatClock(65)).toBe('01:05');
  expect(formatClock(59.2)).toBe('01:00');
  expect(formatClock(0)).toBe('00:00');
  expect(formatClock(-3)).toBe('00:00');
});

test('edgeArrow is null while the target is on screen', () => {
  expect(edgeArrow(100, -50, 800, 600, 40)).toBeNull();
  expect(edgeArrow(360, 260, 800, 600, 40)).toBeNull(); // exactly on the inset border
});

test('edgeArrow clamps to the inset border along the direction of travel', () => {
  const r = edgeArrow(1000, 0, 800, 600, 40)!;
  expect(r.x).toBeCloseTo(760);
  expect(r.y).toBeCloseTo(300);
  expect(r.angle).toBeCloseTo(0);
  const d = edgeArrow(-500, 500, 800, 600, 40)!; // diagonal: vertical edge hit first (260/500 < 360/500)
  expect(d.y).toBeCloseTo(560);
  expect(d.x).toBeCloseTo(400 - 260);
  expect(d.angle).toBeCloseTo(Math.atan2(500, -500));
});

test('edgeArrow straight up', () => {
  const r = edgeArrow(0, -900, 800, 600, 40)!;
  expect(r.x).toBeCloseTo(400);
  expect(r.y).toBeCloseTo(40);
  expect(r.angle).toBeCloseTo(-Math.PI / 2);
});
