/** Pure logic for centre-screen callouts (kill streaks, one-at-a-time queue). */

export const STREAK_WINDOW_MS = 10000;
export const CALLOUT_MS = 1200;

export class KillStreak {
  private sinceDeath = 0;
  private chain = 0;
  private lastKill = -Infinity;

  onKill(now: number): string {
    this.sinceDeath++;
    this.chain = now - this.lastKill <= STREAK_WINDOW_MS ? this.chain + 1 : 1;
    this.lastKill = now;
    if (this.sinceDeath === 5) return '¡Imparable!';
    if (this.chain >= 3) return '¡Triple!';
    if (this.chain === 2) return '¡Doble!';
    return '¡Lo bajaste!';
  }

  onDeath(): void {
    this.sinceDeath = 0;
    this.chain = 0;
    this.lastKill = -Infinity;
  }

}

/** One callout visible at a time; up to `maxQueued` wait behind it (oldest pending dropped first). */
export class CalloutQueue {
  private active: { text: string; until: number } | null = null;
  private pending: string[] = [];

  constructor(private readonly maxQueued = 4, private readonly durationMs = CALLOUT_MS) {}

  push(text: string, now: number): void {
    this.advance(now);
    if (!this.active) {
      this.active = { text, until: now + this.durationMs };
      return;
    }
    this.pending.push(text);
    while (this.pending.length > this.maxQueued) this.pending.shift();
  }

  current(now: number): string | null {
    this.advance(now);
    return this.active ? this.active.text : null;
  }

  private advance(now: number): void {
    while (this.active && now >= this.active.until) {
      const next = this.pending.shift();
      // The next one starts exactly when the previous ended, so frame hitches don't stretch it.
      this.active = next === undefined ? null : { text: next, until: this.active.until + this.durationMs };
    }
  }
}

/** `¡Te robaron!` iff the picked-up drop was dropped by me and someone else took it. */
export function wasRobbed(dropFrom: ReadonlyMap<string, string>, e: { playerId: string; dropId?: string }, me: string): boolean {
  return e.dropId !== undefined && e.playerId !== me && dropFrom.get(e.dropId) === me;
}

/** A `pickedUp` counts as a steal unless it is me re-picking up something I dropped myself. */
export function isSteal(dropFrom: ReadonlyMap<string, string>, e: { playerId: string; stolen: boolean; dropId?: string }, me: string): boolean {
  if (!e.stolen) return false;
  return !(e.playerId === me && e.dropId !== undefined && dropFrom.get(e.dropId) === me);
}
