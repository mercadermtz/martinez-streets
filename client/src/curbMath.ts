/** Phaser-free curb-strip math (turf shown along owned blocks' sidewalks), unit-tested in test/curbMath.test.ts. */
import type { Block, Vec } from '@mg/shared';
import { CHUNK_M } from './render/layers';

/** Strip width on the ground in metres; the ring is drawn as a stroke this wide, centred RING_OFFSET_M outside the block. */
export const STRIP_WIDTH_M = 1.5;
export const RING_OFFSET_M = STRIP_WIDTH_M / 2;
const OWNED_ALPHA = 0.7;
const DORMANT_ALPHA = 0.3;

export interface StripOwner { colour: number; dormant: boolean }
export interface StripStyle { colour: number; alpha: number }

/** `#rrggbb` (the CSS strings of turfHud `Owner`) to a Phaser colour number; grey when unparseable. */
export function cssColour(css: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(css.trim());
  return m ? parseInt(m[1]!, 16) : 0x8a8a8a;
}

/** Colour and opacity of a block's strip: null when unowned; dormant crews 30 %; under attack a 1 Hz pulse of 40-100 %. */
export function stripStyle(owner: StripOwner | null, attacked: boolean, nowMs: number): StripStyle | null {
  if (!owner) return null;
  if (attacked) return { colour: owner.colour, alpha: 0.4 + 0.6 * (0.5 + 0.5 * Math.sin((2 * Math.PI * nowMs) / 1000)) };
  return { colour: owner.colour, alpha: owner.dormant ? DORMANT_ALPHA : OWNED_ALPHA };
}

/**
 * The block's outer ring pushed RING_OFFSET_M outward (the sidewalk side); holes are not included.
 * Convex corners get two points (one per edge) so no point strays past the offset; reflex corners use the mitre.
 */
export function stripRing(b: Pick<Block, 'poly'>): Vec[][] {
  const poly = b.poly;
  const n = poly.length;
  if (n < 3) return [];
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i]!, c = poly[(i + 1) % n]!;
    area2 += a.x * c.y - c.x * a.y;
  }
  const s = area2 >= 0 ? 1 : -1; // +1 counter-clockwise
  const normal = (a: Vec, c: Vec): Vec => {
    const dx = c.x - a.x, dy = c.y - a.y, l = Math.hypot(dx, dy) || 1;
    return { x: (s * dy) / l, y: (-s * dx) / l };
  };
  const out: Vec[] = [];
  for (let i = 0; i < n; i++) {
    const prev = poly[(i + n - 1) % n]!, v = poly[i]!, next = poly[(i + 1) % n]!;
    const n1 = normal(prev, v), n2 = normal(v, next);
    const cross = (v.x - prev.x) * (next.y - v.y) - (v.y - prev.y) * (next.x - v.x);
    const d = 1 + n1.x * n2.x + n1.y * n2.y;
    if (cross * s < 0 && d > 0.2) {
      const k = RING_OFFSET_M / d; // reflex: the two offset edges meet inside the bend
      out.push({ x: v.x + (n1.x + n2.x) * k, y: v.y + (n1.y + n2.y) * k });
    } else {
      out.push({ x: v.x + n1.x * RING_OFFSET_M, y: v.y + n1.y * RING_OFFSET_M });
      if (d < 1.999) out.push({ x: v.x + n2.x * RING_OFFSET_M, y: v.y + n2.y * RING_OFFSET_M });
    }
  }
  return [out];
}

/** Sync key of an owner for the strip: changes when the colour or the dormant flag does ('' = unowned). */
export function ownerKey(o: { colour: string; dormant?: boolean } | null): string {
  return o ? `${o.colour}/${o.dormant === true ? 1 : 0}` : '';
}

/** The strip's owner input from a resolved turf owner (CSS colour string -> Phaser number). */
export function stripOwner(o: { colour: string; dormant?: boolean } | null): StripOwner | null {
  return o ? { colour: cssColour(o.colour), dormant: o.dormant === true } : null;
}

export const chunkKey = (cx: number, cy: number): string => `${cx},${cy}`;

/** Chunk keys the block touches (strip included); the first one is its home chunk (the centroid's). */
export function blockChunks(b: Pick<Block, 'poly' | 'centroid'>): string[] {
  const home = chunkKey(Math.floor(b.centroid.x / CHUNK_M), Math.floor(b.centroid.y / CHUNK_M));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of b.poly) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  const out = [home];
  const pad = STRIP_WIDTH_M + 1;
  for (let cx = Math.floor((x0 - pad) / CHUNK_M); cx <= Math.floor((x1 + pad) / CHUNK_M); cx++) {
    for (let cy = Math.floor((y0 - pad) / CHUNK_M); cy <= Math.floor((y1 + pad) / CHUNK_M); cy++) {
      const k = chunkKey(cx, cy);
      if (k !== home) out.push(k);
    }
  }
  return out;
}

/**
 * Bookkeeping for the curb strip's per-chunk textures (Phaser-free). A texture exists for each visible chunk that has
 * something to show; `mark` flags the textures a changed block's strip touches; a texture off screen for `keepMs` is
 * released and painted again when its chunk comes back.
 */
export class ChunkTextures {
  /** Chunk -> last time (ms) it was visible. */
  private readonly live = new Map<string, number>();
  private readonly dirty = new Set<string>();
  constructor(private readonly keepMs: number) {}

  get size(): number { return this.live.size; }

  /** A block changed: repaint the live textures its strip touches (a chunk without one is painted fresh when shown). */
  mark(chunks: readonly string[]): void {
    for (const k of chunks) if (this.live.has(k)) this.dirty.add(k);
  }

  /** Visible chunks to paint now (new and `wanted`, or marked) and textures to release; off-screen marks wait. */
  plan(visible: ReadonlySet<string>, nowMs: number, wanted: (chunk: string) => boolean): { paint: string[]; release: string[] } {
    const paint: string[] = [];
    for (const k of visible) {
      if (this.live.has(k)) {
        this.live.set(k, nowMs);
        if (this.dirty.delete(k)) paint.push(k);
      } else if (wanted(k)) {
        this.live.set(k, nowMs);
        paint.push(k);
      }
    }
    const release: string[] = [];
    for (const [k, t] of this.live) {
      if (visible.has(k) || nowMs - t <= this.keepMs) continue;
      release.push(k);
      this.live.delete(k);
      this.dirty.delete(k);
    }
    return { paint, release };
  }

  /** A chunk was painted empty: forget its texture (`wanted` is asked again later). */
  drop(chunk: string): void {
    this.live.delete(chunk);
    this.dirty.delete(chunk);
  }
}
