import { expect, test } from 'vitest';
import { makeTestMap } from './helpers';
import { stepCar, stepWalker } from '../src/physics';
import { isInsideBoundary, isInsideBuilding } from '../src/collision';
import { CAR_MAX_SPEED, WALK_SPEED } from '../src/constants';

const m = makeTestMap();
const car = () => ({ x: 0, y: 0, angle: 0, speed: 0 });

test('car accelerates and caps at max speed', () => {
  const b = car();
  for (let i = 0; i < 300; i++) stepCar(b, { throttle: 1, steer: 0 }, 1 / 30, m.collision);
  expect(b.speed).toBeCloseTo(CAR_MAX_SPEED, 1);
});
test('car does not turn when stopped', () => {
  const b = car();
  stepCar(b, { throttle: 0, steer: 1 }, 1 / 30, m.collision);
  expect(b.angle).toBe(0);
});
test('car into building bounces and reports crash speed', () => {
  const b = { x: 120, y: 150, angle: 0, speed: 20 };
  let crash = 0;
  for (let i = 0; i < 30 && !crash; i++) crash = stepCar(b, { throttle: 1, steer: 0 }, 1 / 30, m.collision).crashedAt;
  expect(crash).toBeGreaterThan(15);
  expect(b.speed).toBeLessThan(0);
  expect(isInsideBuilding(m.collision, b)).toBe(false);
});
test('car stays inside boundary', () => {
  const b = { x: 440, y: 0, angle: 0, speed: 22 };
  for (let i = 0; i < 30; i++) stepCar(b, { throttle: 1, steer: 0 }, 1 / 30, m.collision);
  expect(isInsideBoundary(m.collision, b)).toBe(true);
});
test('diagonal walking is not faster', () => {
  const w = { x: 0, y: 0 };
  stepWalker(w, { x: 1, y: 1 }, 1, m.collision);
  expect(Math.hypot(w.x, w.y)).toBeCloseTo(WALK_SPEED, 3);
});
