import Phaser from 'phaser';
import type { BlockIndex, MapData } from '@mg/shared';
import type { BlockStyle } from '../turfUi';
import { traceBlock } from './turfMap';
import { clampToRadiusInPlace, headingRotation, worldToMinimapInto, type Pt } from '../minimapMath';

const SIZE = 180;
const MARGIN = 12;
const RADIUS_M = 600;
const PANEL_SCALE = SIZE / 2 / RADIUS_M; // panel px per meter
const TEX_SCALE = 0.25; // prerendered texture px per meter
const EDGE_PAD = 8; // markers clamp this far inside the rim
const NAVY = 0x1d3557;
const YELLOW = 0xf2b705;
const RED = 0xe63946;
const GRAY = 0x9aa0a6;
const DEPTH = 11;
const TINT_ALPHA = 0.3;
const TINT_ALPHA_MINE = 0.45;

export interface MinimapPlayer { x: number; y: number }
export interface MinimapOther extends MinimapPlayer {
  carrying: boolean;
  dropX: number;
  dropY: number;
}
export interface MinimapTarget { x: number; y: number }

/**
 * Heading-up circular minimap, bottom-left. The static road layer is prerendered once into a
 * canvas texture; each frame it is only repositioned/rotated, so there is no per-frame allocation.
 */
export class Minimap {
  private readonly img: Phaser.GameObjects.Image;
  private readonly tint: Phaser.GameObjects.Image;
  private readonly tintCtx: CanvasRenderingContext2D;
  private readonly tintTex: Phaser.Textures.CanvasTexture;
  private readonly bg: Phaser.GameObjects.Graphics;
  private readonly fg: Phaser.GameObjects.Graphics;
  private readonly maskG: Phaser.GameObjects.Graphics;
  private readonly minX: number;
  private readonly minY: number;
  private readonly texW: number;
  private readonly texH: number;
  private cx = -1;
  private cy = -1;
  private readonly tmp: Pt & { clamped: boolean } = { x: 0, y: 0, clamped: false };
  private meX = 0;
  private meY = 0;
  private meA = 0;

  constructor(private readonly scene: Phaser.Scene, data: MapData) {
    const b = data.bounds;
    this.minX = b.minX;
    this.minY = b.minY;
    this.texW = Math.ceil((b.maxX - b.minX) * TEX_SCALE) + 1;
    this.texH = Math.ceil((b.maxY - b.minY) * TEX_SCALE) + 1;
    const key = 'minimap-roads';
    if (scene.textures.exists(key)) scene.textures.remove(key);
    const tex = scene.textures.createCanvas(key, this.texW, this.texH);
    if (!tex) throw new Error('minimap: canvas texture unavailable');
    this.paint(tex.getContext(), data);
    tex.refresh();

    const tkey = 'minimap-turf';
    if (scene.textures.exists(tkey)) scene.textures.remove(tkey);
    const ttex = scene.textures.createCanvas(tkey, this.texW, this.texH);
    if (!ttex) throw new Error('minimap: turf tint texture unavailable');
    this.tintTex = ttex;
    this.tintCtx = ttex.getContext();

    this.bg = scene.add.graphics().setDepth(DEPTH);
    this.tint = scene.add.image(0, 0, tkey).setDepth(DEPTH + 0.5).setScale(PANEL_SCALE / TEX_SCALE);
    this.img = scene.add.image(0, 0, key).setDepth(DEPTH + 1).setScale(PANEL_SCALE / TEX_SCALE);
    this.fg = scene.add.graphics().setDepth(DEPTH + 2);
    this.maskG = scene.make.graphics({}, false);
    this.img.setMask(this.maskG.createGeometryMask());
    this.tint.setMask(this.maskG.createGeometryMask());
    this.setVisible(false);
  }

  setVisible(on: boolean): void {
    this.bg.setVisible(on);
    this.img.setVisible(on);
    this.tint.setVisible(on);
    this.fg.setVisible(on);
  }

  /** Owner-colour underlay: repaints only the given blocks (low alpha), so it costs nothing per frame. */
  tintBlocks(blocks: BlockIndex, ids: readonly number[], styleOf: (id: number) => BlockStyle): void {
    if (ids.length === 0) return;
    const ctx = this.tintCtx;
    const tx = (x: number): number => (x - this.minX) * TEX_SCALE;
    const ty = (y: number): number => (y - this.minY) * TEX_SCALE;
    for (const id of ids) {
      const b = blocks.byId.get(id);
      if (!b) continue;
      const st = styleOf(id);
      traceBlock(ctx, b, tx, ty);
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fill('evenodd');
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = st.mine ? TINT_ALPHA_MINE : TINT_ALPHA;
      ctx.fillStyle = st.colour;
      ctx.fill('evenodd');
      ctx.globalAlpha = 1;
    }
    this.tintTex.refresh();
  }

  private paint(ctx: CanvasRenderingContext2D, data: MapData): void {
    const nodes = new Map<number, { x: number; y: number }>();
    for (const n of data.roads.nodes) nodes.set(n.id, n);
    const tx = (x: number): number => (x - this.minX) * TEX_SCALE;
    const ty = (y: number): number => (y - this.minY) * TEX_SCALE;
    ctx.clearRect(0, 0, this.texW, this.texH);
    ctx.lineCap = 'round';
    // Thin roads first, main roads on top.
    for (const pass of [0, 1]) {
      ctx.strokeStyle = pass === 0 ? 'rgba(220,224,230,0.55)' : 'rgba(255,255,255,0.95)';
      ctx.lineWidth = pass === 0 ? 1 : 2;
      ctx.beginPath();
      for (const e of data.roads.edges) {
        if ((e.cls === 'primary' || e.cls === 'secondary') !== (pass === 1)) continue;
        const a = nodes.get(e.a);
        const c = nodes.get(e.b);
        if (!a || !c) continue;
        ctx.moveTo(tx(a.x), ty(a.y));
        ctx.lineTo(tx(c.x), ty(c.y));
      }
      ctx.stroke();
    }
    const hz = data.hotZone;
    ctx.strokeStyle = 'rgba(242,183,5,0.55)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.arc(tx(hz.x), ty(hz.y), hz.r * TEX_SCALE, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /** Marker position relative to the panel centre, written into the scratch object. */
  private place(rim: number, wx: number, wy: number): Pt & { clamped: boolean } {
    const t = this.tmp;
    worldToMinimapInto(wx - this.meX, wy - this.meY, this.meA, PANEL_SCALE, t);
    t.clamped = clampToRadiusInPlace(t, rim);
    return t;
  }

  /** Call once per frame while visible. `heading` is the local facing (car angle while driving). */
  update(me: MinimapPlayer & { angle: number }, target: MinimapTarget | null, others: Iterable<MinimapOther>): void {
    const h = this.scene.scale.height;
    const cx = MARGIN + SIZE / 2;
    const cy = h - MARGIN - SIZE / 2;
    const half = SIZE / 2;
    if (cx !== this.cx || cy !== this.cy) {
      this.cx = cx;
      this.cy = cy;
      this.maskG.clear().fillStyle(0xffffff, 1).fillCircle(cx, cy, half);
      this.bg.clear().fillStyle(0x1b1a17, 0.62).fillCircle(cx, cy, half).lineStyle(2, 0xffffff, 0.35).strokeCircle(cx, cy, half);
    }
    // Road layer: pin the player's texture pixel to the panel centre and rotate heading-up.
    const ox = ((me.x - this.minX) * TEX_SCALE) / this.texW;
    const oy = ((me.y - this.minY) * TEX_SCALE) / this.texH;
    for (const im of [this.tint, this.img]) im.setOrigin(ox, oy).setPosition(cx, cy).setRotation(headingRotation(me.angle));

    const g = this.fg.clear();
    const rim = half - EDGE_PAD;
    this.meX = me.x;
    this.meY = me.y;
    this.meA = me.angle;
    for (const o of others) {
      if (o.carrying) {
        const d = this.place(rim, o.dropX, o.dropY);
        g.lineStyle(2, RED, d.clamped ? 0.6 : 1).strokeCircle(cx + d.x, cy + d.y, 5);
        const p = this.place(rim, o.x, o.y);
        g.fillStyle(RED, 1).fillCircle(cx + p.x, cy + p.y, 4);
      } else {
        const p = this.place(rim, o.x, o.y);
        g.fillStyle(GRAY, 0.9).fillCircle(cx + p.x, cy + p.y, 2.5);
      }
    }
    if (target) {
      const t = this.place(rim, target.x, target.y);
      g.fillStyle(YELLOW, 1).fillCircle(cx + t.x, cy + t.y, 5).lineStyle(1.5, 0x1b1a17, 1).strokeCircle(cx + t.x, cy + t.y, 5);
    }
    // Self arrow, fixed at the centre pointing up.
    g.fillStyle(NAVY, 1).fillTriangle(cx, cy - 8, cx - 6, cy + 7, cx + 6, cy + 7);
    g.lineStyle(1.5, 0xffffff, 1).strokeTriangle(cx, cy - 8, cx - 6, cy + 7, cx + 6, cy + 7);
  }
}
