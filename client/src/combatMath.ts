/** Pure combat-HUD helpers (no Phaser), unit-tested in test/combatMath.test.ts. */

/** Ring (walkers) and roof-stripe (cars, Task 6) colour: crew / gang / grey. */
export { ringColour } from './walkerLook';

export const OWN_COLOR = 0x1d3557;
export const OTHER_COLORS = [0xe63946, 0x2a9d8f, 0xf4a261, 0x8338ec] as const;
/** Server-driven bots: gray fill / name tag; they never take one of the 4 human colors. */
export const BOT_COLOR = 0x7a7a7a;
export const BOT_LABEL_CSS = '#888888';

export const FEED_MAX_LINES = 4;
export const FEED_LINE_MS = 5000;

export interface KillLike {
  victimId: string;
  killerId: string | null;
}

/** Kill-feed text. `nameOf` returns '' for players who are gone ("alguien"). */
export function killFeedLine(e: KillLike, nameOf: (id: string) => string): string {
  const victim = nameOf(e.victimId) || 'alguien';
  if (e.killerId === null) return `💥 → ${victim}`;
  const killer = nameOf(e.killerId) || 'alguien';
  return `${killer} → ${victim}`;
}

/** Newest-last list of feed lines, each shown for FEED_LINE_MS, at most FEED_MAX_LINES at once. */
export class KillFeed {
  private items: { text: string; at: number }[] = [];

  push(text: string, now: number): void {
    this.items.push({ text, at: now });
  }

  lines(now: number): string[] {
    this.items = this.items.filter((i) => now - i.at < FEED_LINE_MS);
    return this.items.slice(-FEED_MAX_LINES).map((i) => i.text);
  }
}

/** Seconds shown on the respawn overlay: ceil of the mirrored timer, at least 1. */
export function respawnSeconds(respawnT: number): number {
  return Math.max(1, Math.ceil(respawnT - 1e-9));
}
