export interface Rng {
  next(): number;
  int(n: number): number;
  pick<T>(a: T[]): T;
}

/** mulberry32 seeded PRNG. */
export function makeRng(seed: number): Rng {
  let s = seed >>> 0;
  const next = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n) => Math.floor(next() * n),
    pick: <T>(a: T[]): T => a[Math.floor(next() * a.length)] as T,
  };
}
