/** A single advance counts at most this many ms: a Mac sleep with the process alive is not server time. */
export const CLOCK_MAX_STEP_MS = 5000;

const step = (ms: number): number => Math.min(CLOCK_MAX_STEP_MS, Math.max(0, ms));

/**
 * The turf clock: seconds that advance only while the server process runs, persisted
 * cumulatively (WorldData.clock). Independent of the sim's World.time. `now` is injectable
 * (milliseconds, monotonic by default) so tests can drive it.
 */
export class TurfClock {
  private acc = 0;
  private last: number;

  constructor(private readonly now: () => number = () => performance.now()) {
    this.last = now();
  }

  /** Total turf seconds, including the time since the last tick (capped like a tick). */
  seconds(): number {
    return this.acc + step(this.now() - this.last) / 1000;
  }

  /** Folds the elapsed time (at most CLOCK_MAX_STEP_MS) into the total. */
  tick(): void {
    const t = this.now();
    this.acc += step(t - this.last) / 1000;
    this.last = t;
  }

  /** Debug only (MG_DEV_TELEPORT=1): jumps the clock forward by `s` seconds. */
  advance(s: number): void {
    if (Number.isFinite(s) && s > 0) this.acc += s;
  }

  /** Resumes from a persisted total (time while the server was off never counts). */
  load(s: number): void {
    this.acc = Number.isFinite(s) && s > 0 ? s : 0;
    this.last = this.now();
  }
}
