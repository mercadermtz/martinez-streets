import type Phaser from 'phaser';
import earcut from 'earcut';
import type { MapData, Vec } from '@mg/shared';
import { DEPTH, PX_PER_M } from './layers';
import {
  ROOF_FADE_ALPHA, facesCamera, heightPx, leanK, normalisedRing, roofRingInto, silhouetteCovers, wallShade,
} from './lean';

export interface Rect { x: number; y: number; width: number; height: number }

/** Footprints within this many px of the view are drawn (roofs lean outward, so off-screen ones never lean in). */
const VIEW_MARGIN = 60;
/** Spatial index cell = the 500 m map chunk. */
const CELL_PX = 500 * PX_PER_M;

const REAL_ROOF = 0xcfc8bb;
const REAL_WALLS = [0xb5ad9e, 0xa39a89, 0x8f8676] as const;
const REAL_OUTLINE = 0x7f7766;
const GEN_ROOFS = [0xd8d0c2, 0xd2c9ba, 0xdcd3c6] as const;
const TERRACOTTA = 0xc9a58f;
const SHED_ROOF = 0xc4c7c9;
const WALL_DARKEN = [0.85, 0.75, 0.65] as const;
/** Phaser Graphics command opcodes (phaser/src/gameobjects/graphics/Commands.js, 3.90; pinned by a test). */
export const GRAPHICS_CMD = {
  BEGIN_PATH: 1, CLOSE_PATH: 2, LINE_TO: 4, MOVE_TO: 5, LINE_STYLE: 6, FILL_STYLE: 7, STROKE_PATH: 9, FILL_TRIANGLE: 10,
} as const;
const {
  BEGIN_PATH: CMD_BEGIN_PATH, CLOSE_PATH: CMD_CLOSE_PATH, LINE_TO: CMD_LINE_TO, MOVE_TO: CMD_MOVE_TO,
  LINE_STYLE: CMD_LINE_STYLE, FILL_STYLE: CMD_FILL_STYLE, STROKE_PATH: CMD_STROKE_PATH, FILL_TRIANGLE: CMD_FILL_TRIANGLE,
} = GRAPHICS_CMD;

const darken = (c: number, f: number): number =>
  (Math.round(((c >> 16) & 0xff) * f) << 16) | (Math.round(((c >> 8) & 0xff) * f) << 8) | Math.round((c & 0xff) * f);

/** Deterministic per-building hash of its first vertex (same colours on every client, load and map reorder). */
const hash = (p: Vec): number => {
  let h = (Math.round(p.x * 10) * 73856093) ^ (Math.round(p.y * 10) * 19349663);
  h = (h + 0x9e3779b9) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
};

/** One building, precomputed at load: ground ring in world px (normalised winding), roof triangles, colours. */
interface Bld {
  /** Interleaved x,y of the footprint ring in world px. */
  xy: Float64Array;
  n: number;
  k: number;
  cx: number; cy: number;
  x0: number; y0: number; x1: number; y1: number;
  /** Wall colour per edge (edge i = vertex i -> i+1), from its shade bucket. */
  wall: Uint32Array;
  roof: number;
  outline: number;
  tris: Uint32Array;
}

/**
 * Classic top-down 2.5D buildings: walls and roofs leaning away from the camera centre, redrawn every
 * frame into one Graphics. Only footprints in the view are drawn, far-to-near (painter's order per
 * building: walls, then roof). A building whose roof covers any human is drawn at ROOF_FADE_ALPHA.
 *
 * The Graphics command stream is written into a reused Float64Array (same opcodes Graphics.fillStyle /
 * fillTriangle push) instead of clear() + push, which reallocated the ~15k-entry array every frame
 * (draw() CPU 0.45 -> 0.2-0.3 ms). Phaser's own Graphics renderer still allocates ~7-19 MB/s for these
 * triangles (measured 2026-11-04, docs/playtest-notes.md); a custom WebGL renderable is the next step
 * if those GC pauses show up on the owner's machine.
 */
export class BuildingLayer {
  private readonly g: Phaser.GameObjects.Graphics;
  private readonly blds: Bld[] = [];
  private readonly cells = new Map<number, Uint32Array>();
  private readonly stamp: Uint32Array;
  private frame = 0;
  private readonly vis: number[] = [];
  private readonly dist: Float64Array;
  /** Graphics command stream, written in place; the Graphics reads a subarray view of it. */
  private buf: Float64Array = new Float64Array(1 << 16);
  /** Roof ring scratch (interleaved x,y), sized for the largest footprint. */
  private rxy = new Float64Array(128);
  private readonly byDist = (a: number, b: number): number => this.dist[b]! - this.dist[a]!;
  /** CPU ms spent in the last draw() (read by the offline probe). */
  lastMs = 0;
  /** Buildings drawn in the last draw(). */
  lastCount = 0;
  /** Of those, drawn at ROOF_FADE_ALPHA because they cover a human (probe). */
  lastFaded = 0;

  constructor(scene: Phaser.Scene, data: MapData) {
    this.g = scene.add.graphics().setDepth(DEPTH.BUILDINGS);
    const cellLists = new Map<number, number[]>();
    data.buildings.forEach((b) => {
      const n = b.pts.length;
      if (n < 3) return;
      const xy = normalisedRing(b.pts);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let j = 0; j < 2 * n; j += 2) {
        const x = (xy[j] = xy[j]! * PX_PER_M), y = (xy[j + 1] = xy[j + 1]! * PX_PER_M);
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      const h = hash(b.pts[0]!);
      let roof: number;
      if (b.kind === 'real') roof = REAL_ROOF;
      else if (b.kind === 'shed') roof = SHED_ROOF;
      else if (b.kind === 'house' && h % 6 === 0) roof = TERRACOTTA;
      else roof = GEN_ROOFS[(h >>> 8) % GEN_ROOFS.length]!;
      const shades = b.kind === 'real' ? REAL_WALLS : WALL_DARKEN.map((f) => darken(roof, f));
      const wall = new Uint32Array(n);
      for (let j = 0; j < n; j++) {
        const j2 = (j + 1) % n;
        wall[j] = shades[wallShade({ x: xy[j * 2]!, y: xy[j * 2 + 1]! }, { x: xy[j2 * 2]!, y: xy[j2 * 2 + 1]! })]!;
      }
      // The roof is the footprint scaled about the camera point, so the footprint's triangulation holds.
      const tris = Uint32Array.from(earcut(Array.from(xy)));
      const idx = this.blds.length;
      this.blds.push({
        xy, n, k: leanK(heightPx(b.levels)), cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, x0, y0, x1, y1,
        wall, roof, outline: b.kind === 'real' ? REAL_OUTLINE : -1, tris,
      });
      if (2 * n > this.rxy.length) this.rxy = new Float64Array(2 * n);
      for (let gx = Math.floor(x0 / CELL_PX); gx <= Math.floor(x1 / CELL_PX); gx++) {
        for (let gy = Math.floor(y0 / CELL_PX); gy <= Math.floor(y1 / CELL_PX); gy++) {
          const key = cellKey(gx, gy);
          let l = cellLists.get(key);
          if (!l) cellLists.set(key, (l = []));
          l.push(idx);
        }
      }
    });
    for (const [k, l] of cellLists) this.cells.set(k, Uint32Array.from(l));
    this.stamp = new Uint32Array(this.blds.length);
    this.dist = new Float64Array(this.blds.length);
  }

  private grow(min: number): Float64Array {
    let size = this.buf.length;
    while (size < min) size *= 2;
    const next = new Float64Array(size);
    next.set(this.buf);
    this.buf = next;
    return next;
  }

  get count(): number {
    return this.blds.length;
  }

  destroy(): void {
    this.g.destroy();
  }

  /**
   * `cam` = camera centre, `view` = camera world view, `humans` = every human player, all in world px;
   * only the first `humanCount` entries of `humans` are read (lets callers keep a pooled array).
   */
  draw(cam: Vec, view: Rect, humans: readonly Vec[], humanCount = humans.length): void {
    const t0 = performance.now();
    let cb: Float64Array = this.buf;
    let w = 0;
    const vx0 = view.x - VIEW_MARGIN, vy0 = view.y - VIEW_MARGIN;
    const vx1 = view.x + view.width + VIEW_MARGIN, vy1 = view.y + view.height + VIEW_MARGIN;
    const stamp = ++this.frame;
    const vis = this.vis;
    vis.length = 0;
    const dist = this.dist;
    for (let gx = Math.floor(vx0 / CELL_PX); gx <= Math.floor(vx1 / CELL_PX); gx++) {
      for (let gy = Math.floor(vy0 / CELL_PX); gy <= Math.floor(vy1 / CELL_PX); gy++) {
        const list = this.cells.get(cellKey(gx, gy));
        if (!list) continue;
        for (let li = 0; li < list.length; li++) {
          const i = list[li]!;
          if (this.stamp[i] === stamp) continue;
          this.stamp[i] = stamp;
          const b = this.blds[i]!;
          if (b.x1 < vx0 || b.x0 > vx1 || b.y1 < vy0 || b.y0 > vy1) continue;
          const dx = b.cx - cam.x, dy = b.cy - cam.y;
          dist[i] = dx * dx + dy * dy;
          vis.push(i);
        }
      }
    }
    vis.sort(this.byDist);

    const cx = cam.x, cy = cam.y;
    const rxy = this.rxy;
    const nh = Math.min(humanCount, humans.length);
    let faded = 0;
    for (let vi = 0; vi < vis.length; vi++) {
      const b = this.blds[vis[vi]!]!;
      const { xy, n, k } = b;
      if (w + 32 * n + 32 > cb.length) cb = this.grow(w + 32 * n + 32);
      roofRingInto(rxy, xy, n, cx, cy, k);
      let alpha = 1;
      if (nh > 0) {
        // Silhouette bbox = footprint bbox united with the roof bbox (walls lie between the two).
        let sx0 = b.x0, sy0 = b.y0, sx1 = b.x1, sy1 = b.y1;
        for (let j = 0; j < 2 * n; j += 2) {
          const X = rxy[j]!, Y = rxy[j + 1]!;
          if (X < sx0) sx0 = X; if (X > sx1) sx1 = X;
          if (Y < sy0) sy0 = Y; if (Y > sy1) sy1 = Y;
        }
        for (let hi = 0; hi < nh; hi++) {
          const h = humans[hi]!;
          if (h.x < sx0 || h.x > sx1 || h.y < sy0 || h.y > sy1) continue;
          if (silhouetteCovers(xy, rxy, n, k, cx, cy, h.x, h.y)) { alpha = ROOF_FADE_ALPHA; faded++; break; }
        }
      }
      // Walls facing the camera (none for a zero height: the roof is the footprint).
      let last = -1;
      for (let j = 0; k > 0 && j < n; j++) {
        const j2 = j + 1 === n ? 0 : j + 1;
        const ax = xy[j * 2]!, ay = xy[j * 2 + 1]!, bx = xy[j2 * 2]!, by = xy[j2 * 2 + 1]!;
        if (!facesCamera(ax, ay, bx, by, cx, cy)) continue;
        const col = b.wall[j]!;
        if (col !== last) { cb[w++] = CMD_FILL_STYLE; cb[w++] = col; cb[w++] = alpha; last = col; }
        const rax = rxy[j * 2]!, ray = rxy[j * 2 + 1]!, rbx = rxy[j2 * 2]!, rby = rxy[j2 * 2 + 1]!;
        cb[w++] = CMD_FILL_TRIANGLE; cb[w++] = ax; cb[w++] = ay; cb[w++] = bx; cb[w++] = by; cb[w++] = rbx; cb[w++] = rby;
        cb[w++] = CMD_FILL_TRIANGLE; cb[w++] = ax; cb[w++] = ay; cb[w++] = rbx; cb[w++] = rby; cb[w++] = rax; cb[w++] = ray;
      }
      cb[w++] = CMD_FILL_STYLE; cb[w++] = b.roof; cb[w++] = alpha;
      const tris = b.tris;
      for (let t = 0; t < tris.length; t += 3) {
        const p = tris[t]!, q = tris[t + 1]!, r = tris[t + 2]!;
        cb[w++] = CMD_FILL_TRIANGLE;
        cb[w++] = rxy[p * 2]!; cb[w++] = rxy[p * 2 + 1]!; cb[w++] = rxy[q * 2]!; cb[w++] = rxy[q * 2 + 1]!;
        cb[w++] = rxy[r * 2]!; cb[w++] = rxy[r * 2 + 1]!;
      }
      if (b.outline >= 0) {
        cb[w++] = CMD_LINE_STYLE; cb[w++] = 1; cb[w++] = b.outline; cb[w++] = alpha;
        cb[w++] = CMD_BEGIN_PATH;
        cb[w++] = CMD_MOVE_TO; cb[w++] = rxy[0]!; cb[w++] = rxy[1]!;
        for (let j = 1; j < n; j++) { cb[w++] = CMD_LINE_TO; cb[w++] = rxy[j * 2]!; cb[w++] = rxy[j * 2 + 1]!; }
        cb[w++] = CMD_CLOSE_PATH;
        cb[w++] = CMD_STROKE_PATH;
      }
    }
    // Phaser's Graphics renderer only reads `.length` and indices, so a typed view works.
    (this.g as unknown as { commandBuffer: ArrayLike<number> }).commandBuffer = cb.subarray(0, w);
    this.lastCount = vis.length;
    this.lastFaded = faded;
    this.lastMs = performance.now() - t0;
  }
}

const cellKey = (gx: number, gy: number): number => (gx + 4096) * 8192 + (gy + 4096);

