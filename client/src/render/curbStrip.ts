import Phaser from 'phaser';
import type { Block, BlockIndex } from '@mg/shared';
import { ChunkTextures, STRIP_WIDTH_M, stripRing, stripStyle, type StripOwner } from '../curbMath';
import { CHUNK_M, DEPTH, PX_PER_M } from './layers';

const CHUNK_PX = CHUNK_M * PX_PER_M;
/** A chunk texture off screen this long is released (painted again on return); bounds GPU memory to recent chunks. */
const KEEP_MS = 10_000;

/**
 * Turf in the streets: a 1.5 m strip along the sidewalk side of every owned block, in the owner's colour.
 * Settled blocks are baked into one RenderTexture per 500 m chunk (every block whose strip touches it, clipped by the
 * texture), painted when the chunk comes on screen and again only when a block in it changes; textures off screen are
 * hidden, and released after KEEP_MS. Phaser replays a Graphics' path commands every frame and allocates a Path and a
 * Point per vertex doing so (~27 MB/s of garbage for the strips on screen, measured 2026-11-04); a baked texture is one
 * quad. Blocks under attack are drawn each frame (pulse) into one small Graphics.
 */
export class CurbStrip {
  private readonly owners = new Map<number, StripOwner>();
  private readonly attacked = new Set<number>();
  /** Block -> chunks its strip touches; chunk -> blocks touching it. */
  private readonly chunksOf = new Map<number, string[]>();
  private readonly touching = new Map<string, number[]>();
  private readonly textures: ChunkTextures = new ChunkTextures(KEEP_MS);
  private readonly rts = new Map<string, Phaser.GameObjects.RenderTexture>();
  /** Off-display Graphics the strips are traced into before being drawn onto a chunk texture. */
  private readonly pen: Phaser.GameObjects.Graphics;
  private readonly pulse: Phaser.GameObjects.Graphics;
  private readonly wanted = (k: string): boolean => this.anyStatic(k);
  /** Per-frame work, for probes. */
  lastRedrawn = 0;
  lastPulsing = 0;
  /** Opacity each pulsing block was drawn at in the last update (probe). */
  readonly lastPulseAlpha = new Map<number, number>();

  constructor(private readonly scene: Phaser.Scene, private readonly idx: BlockIndex, chunkOf: (b: Block) => string[]) {
    for (const b of idx.byId.values()) {
      const ks = chunkOf(b);
      this.chunksOf.set(b.id, ks);
      for (const k of ks) {
        let l = this.touching.get(k);
        if (!l) this.touching.set(k, (l = []));
        l.push(b.id);
      }
    }
    this.pen = scene.make.graphics({}, false);
    this.pulse = scene.add.graphics().setDepth(DEPTH.CURB);
  }

  /** Owner style of a block (null = unowned). */
  setOwner(blockId: number, owner: StripOwner | null): void {
    if (!this.idx.byId.has(blockId)) return;
    const prev = this.owners.get(blockId);
    if (!owner && !prev) return;
    if (owner && prev && owner.colour === prev.colour && owner.dormant === prev.dormant) return;
    if (owner) this.owners.set(blockId, owner); else this.owners.delete(blockId);
    this.textures.mark(this.chunksOf.get(blockId) ?? []);
  }

  setAttacked(blockId: number, on: boolean): void {
    if (!this.idx.byId.has(blockId) || this.attacked.has(blockId) === on) return;
    if (on) this.attacked.add(blockId); else this.attacked.delete(blockId);
    this.textures.mark(this.chunksOf.get(blockId) ?? []); // the baked texture drops it (or takes it back) when the pulse ends
  }

  /** `visible` = chunk keys on screen. */
  update(nowMs: number, visible: ReadonlySet<string>): void {
    const { paint, release } = this.textures.plan(visible, nowMs, this.wanted);
    for (const k of release) { this.rts.get(k)?.destroy(); this.rts.delete(k); }
    for (const k of paint) this.paintChunk(k);
    this.lastRedrawn = paint.length;
    for (const [k, rt] of this.rts) rt.setVisible(visible.has(k));

    const g = this.pulse.clear();
    let n = 0;
    this.lastPulseAlpha.clear();
    for (const id of this.attacked) {
      const b = this.idx.byId.get(id);
      if (!b || !(this.chunksOf.get(id) ?? []).some((k) => visible.has(k))) continue;
      const st = stripStyle(this.owners.get(id) ?? null, true, nowMs);
      if (st) { this.trace(g, b, st.colour, st.alpha, 0, 0); this.lastPulseAlpha.set(id, st.alpha); n++; }
    }
    this.lastPulsing = n;
  }

  /** Whether any block touching the chunk has a settled (not pulsing) strip. */
  private anyStatic(k: string): boolean {
    for (const id of this.touching.get(k) ?? []) if (this.owners.has(id) && !this.attacked.has(id)) return true;
    return false;
  }

  private paintChunk(k: string): void {
    const [cx, cy] = k.split(',').map(Number) as [number, number];
    const ox = cx * CHUNK_PX, oy = cy * CHUNK_PX;
    const g = this.pen.clear();
    let any = false;
    for (const id of this.touching.get(k) ?? []) {
      const b = this.idx.byId.get(id);
      if (!b || this.attacked.has(id)) continue;
      const st = stripStyle(this.owners.get(id) ?? null, false, 0);
      if (st) { this.trace(g, b, st.colour, st.alpha, ox, oy); any = true; }
    }
    let rt = this.rts.get(k);
    if (!any) { // every block here lost its owner: free the texture
      rt?.destroy();
      this.rts.delete(k);
      this.textures.drop(k);
      return;
    }
    if (!rt) this.rts.set(k, (rt = this.scene.add.renderTexture(ox, oy, CHUNK_PX, CHUNK_PX).setOrigin(0, 0).setDepth(DEPTH.CURB)));
    rt.clear();
    rt.draw(g);
  }

  /** Strokes the block's strip ring; (ox, oy) = world px of the target's top-left (0, 0 for the on-screen pulse). */
  private trace(g: Phaser.GameObjects.Graphics, b: Block, colour: number, alpha: number, ox: number, oy: number): void {
    g.lineStyle(STRIP_WIDTH_M * PX_PER_M, colour, alpha);
    for (const ring of stripRing(b)) {
      g.beginPath();
      ring.forEach((p, i) => (i === 0 ? g.moveTo(p.x * PX_PER_M - ox, p.y * PX_PER_M - oy) : g.lineTo(p.x * PX_PER_M - ox, p.y * PX_PER_M - oy)));
      g.closePath();
      g.strokePath();
    }
  }

  /** Debug probe: how a block's strip is drawn right now (null style = nothing drawn). */
  probe(blockId: number): { owner: StripOwner | null; attacked: boolean; style: { colour: number; alpha: number } | null; layerVisible: boolean | null; pulseAlpha: number | null } {
    const owner = this.owners.get(blockId) ?? null;
    const attacked = this.attacked.has(blockId);
    const rt = this.rts.get(this.chunksOf.get(blockId)?.[0] ?? '');
    return {
      owner, attacked, style: attacked ? null : stripStyle(owner, false, 0),
      layerVisible: rt ? rt.visible : null, pulseAlpha: this.lastPulseAlpha.get(blockId) ?? null,
    };
  }

  destroy(): void {
    for (const rt of this.rts.values()) rt.destroy();
    this.rts.clear();
    this.pen.destroy();
    this.pulse.destroy();
  }
}
