import { test, expect } from 'vitest';
import { project } from '../src/geo';

const o = { lat: -34.49, lon: -58.51 };
test('origin maps to 0,0', () => expect(project(o.lat, o.lon, o)).toEqual({ x: 0, y: 0 }));
test('north is negative y, east is positive x', () => {
  const p = project(o.lat + 0.001, o.lon + 0.001, o);
  expect(p.y).toBeCloseTo(-110.54, 1);
  expect(p.x).toBeCloseTo(111320 * 0.001 * Math.cos(o.lat * Math.PI / 180), 1);
});
