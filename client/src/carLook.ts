/** Phaser-free look of cars: which model and body colour an id gets (same on every client), unit-tested in test/carLook.test.ts. */
export type CarModel = 'sedan' | 'taxi' | 'pickup' | 'van';

/** Silver, white, black, dark grey, red, blue. */
export const CAR_BODY_COLOURS: readonly number[] = [0xbec0c4, 0xebebe6, 0x19191b, 0x5a5d63, 0xb0282c, 0x5a6e8c];
export const TAXI_BODY = 0x19191b;

function hash(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  // Finalizer (murmur3): FNV's low bits alone are poorly mixed for near-identical ids.
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return h >>> 0;
}

/** 55 % sedan, 15 % each taxi / pickup / van; taxis are always black (the yellow roof is part of the art). */
export function carModel(id: string): { model: CarModel; body: number } {
  const h = hash(id);
  const r = h % 100;
  const model: CarModel = r < 55 ? 'sedan' : r < 70 ? 'taxi' : r < 85 ? 'pickup' : 'van';
  const body = model === 'taxi' ? TAXI_BODY : CAR_BODY_COLOURS[Math.floor(h / 100) % CAR_BODY_COLOURS.length]!;
  return { model, body };
}

/** Texture key of a model + body colour (one texture per pair). */
export const carTextureName = (model: CarModel, body: number): string => `car_${model}_${body.toString(16)}`;

/** Container child order of a drawn car, bottom to top: the ground ring sits under the body, the roof stripe over it, flames last. */
export const CAR_LAYERS = ['ring', 'body', 'stripe', 'fire'] as const;
