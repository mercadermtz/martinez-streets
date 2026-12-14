import { describe, expect, it } from 'vitest';
import type { GameEvent, Vec } from '@mg/shared';
import { dispatchEffects, type EffectSink } from '../src/effectsDispatch';

function sink(): { s: EffectSink; log: string[] } {
  const log: string[] = [];
  const s: EffectSink = {
    lastHit: new Map<string, Vec>(),
    locate: () => null,
    muzzle: () => log.push('muzzle'),
    blood: () => log.push('blood'),
    pool: () => log.push('pool'),
    sparks: () => log.push('sparks'),
    burning: () => log.push('burning'),
    explosion: (_i, x, y) => log.push(`explosion@${x},${y}`),
    ring: () => log.push('ring'),
    shake: (k) => log.push(k ? `shake${k.px}` : 'noshake'),
  };
  return { s, log };
}

describe('dispatchEffects', () => {
  it('uses event coordinates for an exploded car that no longer exists', () => {
    const { s, log } = sink();
    dispatchEffects([{ type: 'carExploded', carId: 'gone', x: 10, y: 20 }], 'me', { x: 0, y: 0 }, undefined, s);
    expect(log).toEqual(['explosion@10,20', 'shake6']);
  });
  it('unknown ids never throw and skip what has no position', () => {
    const { s, log } = sink();
    const ev: GameEvent[] = [
      { type: 'killed', victimId: 'ghost', killerId: null, cause: 'pistol' },
      { type: 'delivered', playerId: 'ghost', payout: 5 },
      { type: 'pickedUp', playerId: 'ghost', stolen: false },
      { type: 'crash', carId: 'ghost', x: 1, y: 1, speed: 30 },
    ];
    expect(() => dispatchEffects(ev, 'me', { x: 0, y: 0 }, 'mine', s)).not.toThrow();
    expect(log).toEqual(['sparks', 'noshake']);
  });
  it('kill after hit puts the pool where the hit was', () => {
    const { s, log } = sink();
    dispatchEffects([
      { type: 'hit', victimId: 'v', attackerId: 'a', x: 3, y: 4, cause: 'pistol' },
      { type: 'killed', victimId: 'v', killerId: 'a', cause: 'pistol' },
    ], 'me', { x: 0, y: 0 }, undefined, s);
    expect(log).toEqual(['blood', 'pool']);
  });
});
