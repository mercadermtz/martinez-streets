/** Pure helpers for positioned sound; no Web Audio here so they are unit-testable. */

const FULL_M = 20;
const SILENT_M = 120;

/** 1 within 20 m of the listener, linear down to 0 at 120 m. */
export function spatialGain(dist: number): number {
  if (dist <= FULL_M) return 1;
  if (dist >= SILENT_M) return 0;
  return (SILENT_M - dist) / (SILENT_M - FULL_M);
}

/** Horizontal screen offset as a stereo pan in [-1, 1]. */
export function stereoPan(dxScreenPx: number, halfWidthPx: number): number {
  if (!(halfWidthPx > 0)) return 0;
  return Math.max(-1, Math.min(1, dxScreenPx / halfWidthPx));
}

interface Voice { id: number; rank: number }

/**
 * Caps simultaneous sounds and rate-limits per (sound type, source) key.
 * `request` returns a voice id (always > 0, pass it to `release` when the sound ends) or false.
 */
export class VoiceLimiter {
  private voices: Voice[] = [];
  private lastAt = new Map<string, number>();
  private nextId = 1;
  /** Called with the id of a voice evicted to make room; the caller should stop that sound. */
  onEvict: ((id: number) => void) | null = null;

  constructor(private readonly maxVoices = 6, private readonly minGapMs = 80) {}

  get active(): number {
    return this.voices.length;
  }

  /** `rank` (default `gain`) decides eviction; pass a slightly higher rank for own sounds so ties never drop them. */
  request(key: string, gain: number, now: number, rank: number = gain): number | false {
    const last = this.lastAt.get(key);
    if (last !== undefined && now - last < this.minGapMs) return false;
    if (this.voices.length >= this.maxVoices) {
      let q = 0;
      let qGain = Infinity;
      this.voices.forEach((v, i) => { if (v.rank < qGain) { qGain = v.rank; q = i; } });
      if (rank <= qGain) return false;
      const gone = this.voices.splice(q, 1)[0];
      if (gone) this.onEvict?.(gone.id);
    }
    this.lastAt.set(key, now);
    if (this.lastAt.size > 256) {
      for (const [k, t] of this.lastAt) if (now - t >= this.minGapMs) this.lastAt.delete(k);
    }
    const id = this.nextId++;
    this.voices.push({ id, rank });
    return id;
  }

  release(id: number): void {
    const i = this.voices.findIndex((v) => v.id === id);
    if (i >= 0) this.voices.splice(i, 1);
  }
}

export const CRASH_MERGE_M = 5;

/** A car-car crash emits one event per car: keep one per cluster within 5 m, preferring the own car. */
export function dedupeCrashes<T extends { x: number; y: number; own: boolean }>(crashes: readonly T[]): T[] {
  const kept: T[] = [];
  for (const c of crashes) {
    const i = kept.findIndex((k) => Math.hypot(k.x - c.x, k.y - c.y) <= CRASH_MERGE_M);
    if (i < 0) kept.push(c);
    else if (c.own && !kept[i]!.own) kept[i] = c;
  }
  return kept;
}
