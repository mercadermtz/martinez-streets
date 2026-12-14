import { expect, test } from 'vitest';
import { CAR_BODY_COLOURS, CAR_LAYERS, TAXI_BODY, carModel, carTextureName } from '../src/carLook';

const ids = Array.from({ length: 10000 }, (_, i) => `ai:${i}`);

test('carModel is deterministic', () => {
  for (const id of ids.slice(0, 200)) expect(carModel(id)).toEqual(carModel(id));
});

test('model mix is 55/15/15/15 within 3 points', () => {
  const n: Record<string, number> = { sedan: 0, taxi: 0, pickup: 0, van: 0 };
  for (const id of ids) n[carModel(id).model]!++;
  const pct = (k: string): number => (n[k]! / ids.length) * 100;
  expect(Math.abs(pct('sedan') - 55)).toBeLessThanOrEqual(3);
  for (const k of ['taxi', 'pickup', 'van']) expect(Math.abs(pct(k) - 15)).toBeLessThanOrEqual(3);
});

test('every taxi is black, others use the palette, and the palette gets used', () => {
  const seen = new Set<number>();
  for (const id of ids) {
    const m = carModel(id);
    if (m.model === 'taxi') expect(m.body).toBe(TAXI_BODY);
    else { expect(CAR_BODY_COLOURS).toContain(m.body); seen.add(m.body); }
  }
  expect(seen.size).toBe(CAR_BODY_COLOURS.length);
  expect(CAR_BODY_COLOURS).toEqual([0xbec0c4, 0xebebe6, 0x19191b, 0x5a5d63, 0xb0282c, 0x5a6e8c]);
  expect(TAXI_BODY).toBe(0x19191b);
});

test('texture name: one per model+colour, distinct otherwise', () => {
  expect(carTextureName('sedan', 0xbec0c4)).toBe(carTextureName('sedan', 0xbec0c4));
  const names = new Set<string>();
  for (const m of ['sedan', 'taxi', 'pickup', 'van'] as const) for (const b of CAR_BODY_COLOURS) names.add(carTextureName(m, b));
  expect(names.size).toBe(4 * CAR_BODY_COLOURS.length);
});

test('layer order: ring under body, stripe over body, fire on top', () => {
  expect(CAR_LAYERS.indexOf('ring')).toBeLessThan(CAR_LAYERS.indexOf('body'));
  expect(CAR_LAYERS.indexOf('body')).toBeLessThan(CAR_LAYERS.indexOf('stripe'));
  expect(CAR_LAYERS.indexOf('stripe')).toBeLessThan(CAR_LAYERS.indexOf('fire'));
});
