import { describe, expect, it } from 'vitest';
import { shakeFor, isSkidding, fade, FxPool, RateSmoother } from '../src/effectsMath';

describe('shakeFor', () => {
  it('explosion: 6px/250ms within 40 m, none beyond', () => {
    expect(shakeFor('explosion', { dist: 30, own: false })).toEqual({ px: 6, ms: 250 });
    expect(shakeFor('explosion', { dist: 50, own: false })).toBeNull();
    expect(shakeFor('explosion', { own: false })).toBeNull();
  });
  it('crash: own only, min(4, speed/5) px / 150ms', () => {
    expect(shakeFor('crash', { speed: 20, own: true })).toEqual({ px: 4, ms: 150 });
    expect(shakeFor('crash', { speed: 10, own: true })).toEqual({ px: 2, ms: 150 });
    expect(shakeFor('crash', { speed: 40, own: true })).toEqual({ px: 4, ms: 150 });
    expect(shakeFor('crash', { speed: 20, own: false })).toBeNull();
  });
  it('death: own only, 5px/200ms', () => {
    expect(shakeFor('death', { own: true })).toEqual({ px: 5, ms: 200 });
    expect(shakeFor('death', { own: false })).toBeNull();
  });
});

describe('isSkidding', () => {
  it('needs |speed| > 8 and (braking or angular rate > 1.5)', () => {
    expect(isSkidding(10, true, 0)).toBe(true);
    expect(isSkidding(-10, false, 2)).toBe(true);
    expect(isSkidding(10, false, 1)).toBe(false);
    expect(isSkidding(8, true, 3)).toBe(false);
  });
});

describe('fade', () => {
  it('is 1 at start, 0 at end', () => {
    expect(fade(100, 100, 1000)).toBe(1);
    expect(fade(600, 100, 1000)).toBeCloseTo(0.5);
    expect(fade(2000, 100, 1000)).toBe(0);
  });
});

describe('FxPool', () => {
  it('reuses slots and never exceeds capacity in a 15 minute feed', () => {
    const pool = new FxPool<{ until: number }>(60, () => ({ until: 0 }));
    let maxActive = 0;
    for (let t = 0; t < 15 * 60 * 1000; t += 16) {
      if (t % 100 === 0) for (let k = 0; k < 8; k++) pool.spawn((p) => { p.until = t + 300; });
      pool.sweep((p) => p.until > t);
      maxActive = Math.max(maxActive, pool.active());
    }
    expect(maxActive).toBeLessThanOrEqual(60);
    expect(pool.created()).toBeLessThanOrEqual(60);
  });
  it('spawn on full pool recycles the oldest', () => {
    const pool = new FxPool<{ n: number }>(2, () => ({ n: 0 }));
    pool.spawn((p) => { p.n = 1; }); pool.spawn((p) => { p.n = 2; }); pool.spawn((p) => { p.n = 3; });
    const seen: number[] = [];
    pool.each((p) => seen.push(p.n));
    expect(seen.sort()).toEqual([2, 3]);
  });
});

describe('RateSmoother + skid', () => {
  it('jittery straight drive does not skid; a sharp turn does', () => {
    const dt = 1 / 60;
    let seed = 1;
    const rnd = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
    const sm = new RateSmoother(0);
    let maxRate = 0;
    for (let i = 0; i < 600; i++) {
      const r = sm.update(rnd() * 0.04, dt); // +-0.02 rad noise
      if (i > 10) maxRate = Math.max(maxRate, r);
      if (i > 10) expect(isSkidding(15, false, r)).toBe(false);
    }
    expect(maxRate).toBeLessThan(1.5);
    const turn = new RateSmoother(0);
    let a = 0, r = 0;
    for (let i = 0; i < 30; i++) { a += 2.5 * dt; r = turn.update(a, dt); }
    expect(isSkidding(15, false, r)).toBe(true);
  });
});
