import { expect, test } from 'vitest';
import { INTERP_DELAY_MS, SnapshotBuffer } from '../src/interp';

test('samples midpoint', () => {
  const b = new SnapshotBuffer();
  b.push(0, { x: 0, y: 0, angle: 0 });
  b.push(100, { x: 10, y: 0, angle: 0 });
  expect(INTERP_DELAY_MS).toBe(75);
  expect(b.sample(50 + INTERP_DELAY_MS).x).toBeCloseTo(5);
});

test('angle takes the short way across ±π', () => {
  const b = new SnapshotBuffer();
  b.push(0, { x: 0, y: 0, angle: 3.1 });
  b.push(100, { x: 0, y: 0, angle: -3.1 });
  const a = b.sample(50 + INTERP_DELAY_MS).angle;
  expect(Math.abs(Math.abs(a) - Math.PI)).toBeLessThan(0.01);
});

test('holds the oldest / newest snapshot outside the buffered range', () => {
  const b = new SnapshotBuffer();
  b.push(0, { x: 1, y: 2, angle: 0 });
  b.push(100, { x: 3, y: 4, angle: 0 });
  expect(b.sample(50)).toEqual({ x: 1, y: 2, angle: 0 });
  expect(b.sample(1000)).toEqual({ x: 3, y: 4, angle: 0 });
});

test('a single snapshot is returned as-is; drops old entries', () => {
  const b = new SnapshotBuffer();
  b.push(0, { x: 7, y: 0, angle: 1 });
  expect(b.sample(500)).toEqual({ x: 7, y: 0, angle: 1 });
  for (let t = 50; t <= 5000; t += 50) b.push(t, { x: t, y: 0, angle: 0 });
  expect(b.size).toBeLessThanOrEqual(32);
  expect(b.sample(4950 + INTERP_DELAY_MS).x).toBeCloseTo(4950);
});
