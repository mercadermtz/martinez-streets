/** Pure helpers for the visual effects layer (no Phaser). */

export interface Shake { px: number; ms: number }

/** Camera shake per the spec; null = no shake. */
export function shakeFor(
  kind: 'explosion' | 'crash' | 'death',
  opts: { dist?: number; speed?: number; own: boolean },
): Shake | null {
  if (kind === 'explosion') return opts.dist !== undefined && opts.dist <= 40 ? { px: 6, ms: 250 } : null;
  if (!opts.own) return null;
  if (kind === 'death') return { px: 5, ms: 200 };
  const px = Math.min(4, Math.abs(opts.speed ?? 0) / 5);
  return px > 0 ? { px, ms: 150 } : null;
}

export function isSkidding(speed: number, braking: boolean, angularRate: number): boolean {
  return Math.abs(speed) > 8 && (braking || Math.abs(angularRate) > 1.5);
}

/** 1 at `t0`, linearly to 0 after `life` ms. */
export function fade(now: number, t0: number, life: number): number {
  return Math.max(0, Math.min(1, 1 - (now - t0) / life));
}

/** Preallocated object pool: slots are reused, never grows past `cap`. */
export class FxPool<T> {
  private readonly slots: { o: T; on: boolean; seq: number }[] = [];
  private seq = 0;
  private n = 0;
  constructor(private readonly cap: number, private readonly make: () => T) {}
  spawn(init: (o: T) => void): T {
    let slot = this.slots.find((s) => !s.on);
    if (!slot) {
      if (this.slots.length < this.cap) {
        slot = { o: this.make(), on: false, seq: 0 };
        this.slots.push(slot);
      } else {
        slot = this.slots.reduce((a, b) => (b.seq < a.seq ? b : a));
        this.n--;
      }
    }
    slot.on = true;
    slot.seq = ++this.seq;
    this.n++;
    init(slot.o);
    return slot.o;
  }
  /** Frees every active slot for which `alive` is false. */
  sweep(alive: (o: T) => boolean): void {
    for (const s of this.slots) {
      if (s.on && !alive(s.o)) { s.on = false; this.n--; }
    }
  }
  each(cb: (o: T) => void): void {
    for (const s of this.slots) if (s.on) cb(s.o);
  }
  active(): number { return this.n; }
  created(): number { return this.slots.length; }
}

/** Smoothed |angular rate| (rad/s): EMA with a ~150 ms time constant over per-frame angle deltas. */
export class RateSmoother {
  private rate = 0;
  constructor(private last: number, private readonly tau = 0.15) {}
  update(angle: number, dt: number): number {
    if (dt <= 0) return this.rate;
    const d = Math.abs(Math.atan2(Math.sin(angle - this.last), Math.cos(angle - this.last))) / dt;
    this.last = angle;
    this.rate += (d - this.rate) * (1 - Math.exp(-dt / this.tau));
    return this.rate;
  }
}
