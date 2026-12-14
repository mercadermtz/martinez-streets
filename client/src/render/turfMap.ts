import Phaser from 'phaser';
import type { Block, BlockIndex, MapData } from '@mg/shared';
import { hoverBlock, hoverLines, mapView, worldToScreen, type BlockStyle, type MapView } from '../turfUi';

const BACKING = '#2b2a26';
const PAD = 44;
const MAX_TEX = 2048;
const DEPTH = 22;

/** Adds the block outline (and its holes) to the current canvas path; fill it with 'evenodd'. */
export function traceBlock(ctx: CanvasRenderingContext2D, b: Block, tx: (x: number) => number, ty: (y: number) => number): void {
  ctx.beginPath();
  for (const ring of [b.poly, ...b.holes]) {
    ring.forEach((p, i) => (i === 0 ? ctx.moveTo(tx(p.x), ty(p.y)) : ctx.lineTo(tx(p.x), ty(p.y))));
    ctx.closePath();
  }
}

export interface TurfMapFrame {
  w: number;
  h: number;
  now: number;
  pointer: { x: number; y: number };
  me: { x: number; y: number; angle: number };
  attacks: Iterable<number>;
  nameOf: (blockId: number) => string;
  ownerNameOf: (blockId: number) => string | null;
}

/**
 * Full-screen turf map. All block polygons are painted once into a canvas texture; when ownership
 * changes only the changed blocks are repainted (the caller batches them per frame). Per frame only a
 * handful of overlay shapes are drawn (hover outline, attack pulses, your position).
 */
export class TurfMap {
  private readonly tex: Phaser.Textures.CanvasTexture;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly img: Phaser.GameObjects.Image;
  private readonly dim: Phaser.GameObjects.Rectangle;
  private readonly ov: Phaser.GameObjects.Graphics;
  private readonly tip: Phaser.GameObjects.Text;
  private readonly title: Phaser.GameObjects.Text;
  private readonly texScale: number;
  private readonly minX: number;
  private readonly minY: number;
  private readonly bounds: MapData['bounds'];
  private view: MapView | null = null;
  private lw = -1;
  private lh = -1;
  private shown = false;

  constructor(private readonly scene: Phaser.Scene, data: MapData, private readonly blocks: BlockIndex) {
    const b = data.bounds;
    this.bounds = b;
    this.minX = b.minX;
    this.minY = b.minY;
    this.texScale = Math.min(0.5, MAX_TEX / Math.max(b.maxX - b.minX, b.maxY - b.minY));
    const w = Math.ceil((b.maxX - b.minX) * this.texScale) + 1;
    const h = Math.ceil((b.maxY - b.minY) * this.texScale) + 1;
    const key = 'turf-map';
    if (scene.textures.exists(key)) scene.textures.remove(key);
    const tex = scene.textures.createCanvas(key, w, h);
    if (!tex) throw new Error('turf map: canvas texture unavailable');
    this.tex = tex;
    this.ctx = tex.getContext();
    this.ctx.fillStyle = BACKING;
    this.ctx.fillRect(0, 0, w, h);
    this.paintRoads(data);
    tex.refresh();
    this.dim = scene.add.rectangle(0, 0, 10, 10, 0x1b1a17, 0.96).setOrigin(0, 0).setDepth(DEPTH - 1);
    this.img = scene.add.image(0, 0, key).setOrigin(0, 0).setDepth(DEPTH);
    this.ov = scene.add.graphics().setDepth(DEPTH + 1);
    this.tip = scene.add.text(0, 0, '', { fontFamily: 'sans-serif', fontSize: '15px', color: '#ffffff', fontStyle: 'bold' })
      .setDepth(DEPTH + 2).setBackgroundColor('rgba(27,26,23,0.9)').setPadding(8, 5, 8, 5).setLineSpacing(2);
    this.title = scene.add.text(14, 10, 'Territorio · Tab o Esc para cerrar', { fontFamily: 'sans-serif', fontSize: '16px', color: '#ffffff', fontStyle: 'bold' }).setDepth(DEPTH + 2);
    this.setOpen(false);
  }

  get open(): boolean {
    return this.shown;
  }

  setOpen(on: boolean): void {
    this.shown = on;
    for (const o of [this.dim, this.img, this.ov, this.tip, this.title]) o.setVisible(on);
    if (on) this.tip.setVisible(false);
    else this.ov.clear();
  }

  private paintRoads(data: MapData): void {
    const ctx = this.ctx;
    const nodes = new Map<number, { x: number; y: number }>();
    for (const n of data.roads.nodes) nodes.set(n.id, n);
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const e of data.roads.edges) {
      const a = nodes.get(e.a);
      const c = nodes.get(e.b);
      if (!a || !c) continue;
      ctx.moveTo(this.tx(a.x), this.ty(a.y));
      ctx.lineTo(this.tx(c.x), this.ty(c.y));
    }
    ctx.stroke();
  }

  private readonly tx = (x: number): number => (x - this.minX) * this.texScale;
  private readonly ty = (y: number): number => (y - this.minY) * this.texScale;

  /** Repaints just these blocks (opaque backing first, so a translucent fill never accumulates). */
  repaint(ids: readonly number[], styleOf: (id: number) => BlockStyle): void {
    if (ids.length === 0) return;
    const ctx = this.ctx;
    for (const id of ids) {
      const b = this.blocks.byId.get(id);
      if (!b) continue;
      const st = styleOf(id);
      traceBlock(ctx, b, this.tx, this.ty);
      ctx.fillStyle = BACKING;
      ctx.fill('evenodd');
      // The old 2 px "mine" outline straddles the edge: wipe it whole with a wider backing stroke (4 px > 2 px).
      ctx.strokeStyle = BACKING;
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.globalAlpha = st.alpha;
      ctx.fillStyle = st.colour;
      ctx.fill('evenodd');
      ctx.globalAlpha = 1;
      if (st.mine) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    this.tex.refresh();
  }

  /** The block under the pointer for the current layout (null off the map or on a street). */
  hover(px: number, py: number): number | null {
    return this.view ? hoverBlock(this.blocks, this.view, px, py) : null;
  }

  /** Per-frame overlay; call only while open. */
  frame(f: TurfMapFrame): void {
    if (!this.shown) return;
    if (f.w !== this.lw || f.h !== this.lh || !this.view) {
      this.lw = f.w;
      this.lh = f.h;
      this.view = mapView(this.bounds, f.w, f.h, PAD);
      this.img.setScale(this.view.pxPerM / this.texScale).setPosition(this.view.left, this.view.top);
      this.dim.setSize(f.w, f.h);
    }
    const v = this.view;
    const g = this.ov.clear();
    const hov = this.hover(f.pointer.x, f.pointer.y);
    if (hov !== null) {
      const b = this.blocks.byId.get(hov);
      if (b) {
        g.lineStyle(3, 0xffffff, 1).beginPath();
        b.poly.forEach((p, i) => {
          const s = worldToScreen(v, p);
          if (i === 0) g.moveTo(s.x, s.y); else g.lineTo(s.x, s.y);
        });
        g.closePath().strokePath();
      }
      this.tip.setVisible(true).setText(hoverLines(f.nameOf(hov), f.ownerNameOf(hov)));
      this.tip.setPosition(Math.min(f.pointer.x + 16, f.w - this.tip.width - 6), Math.min(f.pointer.y + 16, f.h - this.tip.height - 6));
    } else this.tip.setVisible(false);
    const pulse = 0.5 + 0.5 * Math.sin(f.now / 160);
    for (const id of f.attacks) {
      const b = this.blocks.byId.get(id);
      if (!b) continue;
      const s = worldToScreen(v, b.interiorPoint);
      g.fillStyle(0xe63946, 0.25 + 0.4 * pulse).fillCircle(s.x, s.y, 9 + 9 * pulse);
      g.lineStyle(2, 0xe63946, 1).strokeCircle(s.x, s.y, 9 + 9 * pulse);
    }
    const m = worldToScreen(v, f.me);
    const c = Math.cos(f.me.angle);
    const sn = Math.sin(f.me.angle);
    const pt = (fw: number, side: number): [number, number] => [m.x + c * fw - sn * side, m.y + sn * fw + c * side];
    const [ax, ay] = pt(11, 0);
    const [bx, by] = pt(-7, 7);
    const [cx, cy] = pt(-7, -7);
    g.fillStyle(0xf2b705, 1).fillTriangle(ax, ay, bx, by, cx, cy);
    g.lineStyle(2, 0x1b1a17, 1).strokeTriangle(ax, ay, bx, by, cx, cy);
  }
}
