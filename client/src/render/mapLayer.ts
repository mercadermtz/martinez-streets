import Phaser from 'phaser';
import { ROAD_WIDTH, type MapData, type Vec } from '@mg/shared';
import { CHUNK_M, DEPTH, PX_PER_M } from './layers';

export { PX_PER_M };
const CHUNK_PX = CHUNK_M * PX_PER_M;

const C = {
  bg: 0xe8e4da,
  road: 0xffffff,
  roadEdge: 0xc9c4b8,
  building: 0xcfc8bb,
  buildingStroke: 0xb5ad9e,
  /** 2.5D mode: the ground under a building (seen through a faded one). */
  footprint: 0xd6d0c4,
  green: 0xbcd9a8,
  water: 0xa9cbe0,
  rail: 0x8a8578,
  motorway: 0xd9c48a,
};
const EDGE_M = 1.2; // casing added to the road width
const MOTORWAY_W = 12;

type Box = { x0: number; y0: number; x1: number; y1: number };
const boxOf = (pts: Vec[], pad = 0): Box => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  return { x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad };
};

type ChunkLists = {
  areas: MapData['areas'];
  lines: MapData['lines'];
  edges: { a: Vec; b: Vec; w: number }[];
  buildings: Vec[][];
};

function buildIndex(data: MapData): Map<string, ChunkLists> {
  const index = new Map<string, ChunkLists>();
  const add = (box: Box, put: (l: ChunkLists) => void): void => {
    const cx0 = Math.floor(box.x0 / CHUNK_M), cx1 = Math.floor(box.x1 / CHUNK_M);
    const cy0 = Math.floor(box.y0 / CHUNK_M), cy1 = Math.floor(box.y1 / CHUNK_M);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const key = `${cx},${cy}`;
        let l = index.get(key);
        if (!l) index.set(key, (l = { areas: [], lines: [], edges: [], buildings: [] }));
        put(l);
      }
    }
  };
  const nodes = new Map<number, Vec>();
  for (const n of data.roads.nodes) nodes.set(n.id, n);
  for (const e of data.roads.edges) {
    const a = nodes.get(e.a), b = nodes.get(e.b);
    if (!a || !b) continue;
    const w = ROAD_WIDTH[e.cls];
    add(boxOf([a, b], w), (l) => l.edges.push({ a, b, w }));
  }
  for (const { pts } of data.buildings) add(boxOf(pts), (l) => l.buildings.push(pts));
  for (const ar of data.areas) add(boxOf(ar.poly), (l) => l.areas.push(ar));
  for (const ln of data.lines) add(boxOf(ln.pts, MOTORWAY_W), (l) => l.lines.push(ln));
  return index;
}

function strokePoly(g: Phaser.GameObjects.Graphics, pts: Vec[], ox: number, oy: number): void {
  g.beginPath();
  pts.forEach((p, i) => {
    const x = (p.x - ox) * PX_PER_M, y = (p.y - oy) * PX_PER_M;
    if (i === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  });
  g.strokePath();
}

function dashed(g: Phaser.GameObjects.Graphics, pts: Vec[], ox: number, oy: number, dash: number, gap: number): void {
  let on = true;
  let left = dash;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!, b = pts[i + 1]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len === 0) continue;
    let t = 0;
    while (t < len) {
      const step = Math.min(left, len - t);
      if (on) {
        g.beginPath();
        g.moveTo((a.x + ((b.x - a.x) * t) / len - ox) * PX_PER_M, (a.y + ((b.y - a.y) * t) / len - oy) * PX_PER_M);
        g.lineTo((a.x + ((b.x - a.x) * (t + step)) / len - ox) * PX_PER_M, (a.y + ((b.y - a.y) * (t + step)) / len - oy) * PX_PER_M);
        g.strokePath();
      }
      t += step;
      left -= step;
      if (left <= 1e-9) {
        on = !on;
        left = on ? dash : gap;
      }
    }
  }
}

function paintChunk(scene: Phaser.Scene, cx: number, cy: number, l: ChunkLists, flat: boolean): Phaser.GameObjects.RenderTexture {
  const ox = cx * CHUNK_M, oy = cy * CHUNK_M;
  const g = scene.make.graphics({}, false);
  g.fillStyle(C.bg, 1);
  g.fillRect(0, 0, CHUNK_PX, CHUNK_PX);

  const local = (poly: Vec[]): Phaser.Types.Math.Vector2Like[] =>
    poly.map((p) => ({ x: (p.x - ox) * PX_PER_M, y: (p.y - oy) * PX_PER_M }));

  for (const kind of ['green', 'water'] as const) {
    g.fillStyle(kind === 'green' ? C.green : C.water, 1);
    for (const ar of l.areas) if (ar.kind === kind) g.fillPoints(local(ar.poly), true, true);
  }
  g.lineStyle(2 * PX_PER_M, C.water, 1);
  for (const ln of l.lines) if (ln.kind === 'coast') strokePoly(g, ln.pts, ox, oy);

  g.lineStyle(MOTORWAY_W * PX_PER_M, C.motorway, 1);
  for (const ln of l.lines) if (ln.kind === 'motorway') strokePoly(g, ln.pts, ox, oy);
  g.lineStyle(2 * PX_PER_M, C.rail, 1);
  for (const ln of l.lines) if (ln.kind === 'rail') dashed(g, ln.pts, ox, oy, 6 * PX_PER_M, 4 * PX_PER_M);

  // Roads: all casings first, then all fills, so intersections merge cleanly.
  for (const pass of [0, 1] as const) {
    const color = pass === 0 ? C.roadEdge : C.road;
    const pad = pass === 0 ? EDGE_M : 0;
    g.fillStyle(color, 1);
    for (const e of l.edges) {
      const w = e.w + pad;
      g.lineStyle(w * PX_PER_M, color, 1);
      g.beginPath();
      g.moveTo((e.a.x - ox) * PX_PER_M, (e.a.y - oy) * PX_PER_M);
      g.lineTo((e.b.x - ox) * PX_PER_M, (e.b.y - oy) * PX_PER_M);
      g.strokePath();
      // Round joints.
      g.fillCircle((e.a.x - ox) * PX_PER_M, (e.a.y - oy) * PX_PER_M, (w / 2) * PX_PER_M);
      g.fillCircle((e.b.x - ox) * PX_PER_M, (e.b.y - oy) * PX_PER_M, (w / 2) * PX_PER_M);
    }
  }

  // Flat mode (?flat=1): today's footprints with an outline. 2.5D mode: only the ground footprint
  // shadow; walls and roofs are drawn per frame by BuildingLayer.
  g.fillStyle(flat ? C.building : C.footprint, 1);
  g.lineStyle(1.5, C.buildingStroke, 1);
  for (const poly of l.buildings) {
    const pts = local(poly);
    g.fillPoints(pts, true, true);
    if (flat) g.strokePoints(pts, true, true);
  }

  const rt = scene.add.renderTexture(cx * CHUNK_PX, cy * CHUNK_PX, CHUNK_PX, CHUNK_PX).setOrigin(0, 0).setDepth(DEPTH.GROUND);
  rt.draw(g);
  g.destroy();
  return rt;
}

/**
 * Draws the static map into cached textures, one per 500 m x 500 m chunk.
 * A full-map set would be ~1.5 GB of GPU memory, so chunks are painted once
 * when the camera comes near and released when it is far away.
 */
export function drawMap(scene: Phaser.Scene, data: MapData, flat = false): void {
  const index = buildIndex(data);
  const live = new Map<string, Phaser.GameObjects.RenderTexture>();

  const sync = (): void => {
    const view = scene.cameras.main.worldView;
    const x0 = Math.floor(view.x / CHUNK_PX), x1 = Math.floor(view.right / CHUNK_PX);
    const y0 = Math.floor(view.y / CHUNK_PX), y1 = Math.floor(view.bottom / CHUNK_PX);
    let spare = 1; // off-screen prefetch budget per frame
    for (let cx = x0 - 1; cx <= x1 + 1; cx++) {
      for (let cy = y0 - 1; cy <= y1 + 1; cy++) {
        const key = `${cx},${cy}`;
        const lists = index.get(key);
        if (!lists || live.has(key)) continue;
        const visible = cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1;
        if (!visible && spare-- <= 0) continue;
        live.set(key, paintChunk(scene, cx, cy, lists, flat));
      }
    }
    for (const [key, rt] of live) {
      const [cx, cy] = key.split(',').map(Number) as [number, number];
      if (cx < x0 - 2 || cx > x1 + 2 || cy < y0 - 2 || cy > y1 + 2) {
        rt.destroy();
        live.delete(key);
      }
    }
  };

  sync();
  scene.events.on(Phaser.Scenes.Events.POST_UPDATE, sync);
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
    scene.events.off(Phaser.Scenes.Events.POST_UPDATE, sync);
    live.forEach((rt) => rt.destroy());
    live.clear();
  });
}
