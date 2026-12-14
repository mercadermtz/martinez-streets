import type { MapData, Vec } from './types';
import type { Rng } from './rng';

export interface RoadGraph {
  xs: Float64Array;
  ys: Float64Array;
  /** data node id -> graph index */
  idToIndex: Map<number, number>;
  /** index -> node id */
  ids: number[];
  /** indexed by internal index; `to` is a node id */
  adj: { edgeId: number; to: number }[][];
}

export function buildRoadGraph(data: MapData): RoadGraph {
  const n = data.roads.nodes.length;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const idToIndex = new Map<number, number>();
  data.roads.nodes.forEach((nd, i) => {
    xs[i] = nd.x;
    ys[i] = nd.y;
    idToIndex.set(nd.id, i);
  });
  const adj: { edgeId: number; to: number }[][] = Array.from({ length: n }, () => []);
  for (const e of data.roads.edges) {
    const a = idToIndex.get(e.a);
    const b = idToIndex.get(e.b);
    if (a === undefined || b === undefined) continue;
    adj[a]!.push({ edgeId: e.id, to: e.b });
    if (!e.oneway) adj[b]!.push({ edgeId: e.id, to: e.a });
  }
  return { xs, ys, idToIndex, ids: data.roads.nodes.map((n) => n.id), adj };
}

function idx(g: RoadGraph, id: number): number {
  const i = g.idToIndex.get(id);
  if (i === undefined) throw new Error(`unknown road node id ${id}`);
  return i;
}

/** Position of a node, by node id (as in MapData). */
export function nodePos(g: RoadGraph, id: number): Vec {
  const i = idx(g, id);
  return { x: g.xs[i] as number, y: g.ys[i] as number };
}

const NN_CELL = 100;
const nnGrids = new WeakMap<RoadGraph, { cells: Map<number, number[]>; minCx: number; maxCx: number; minCy: number; maxCy: number }>();
const nnKey = (cx: number, cy: number): number => cx * 100003 + cy;

function nnGrid(g: RoadGraph) {
  let gr = nnGrids.get(g);
  if (gr) return gr;
  gr = { cells: new Map(), minCx: Infinity, maxCx: -Infinity, minCy: Infinity, maxCy: -Infinity };
  for (let i = 0; i < g.xs.length; i++) {
    const cx = Math.floor((g.xs[i] as number) / NN_CELL);
    const cy = Math.floor((g.ys[i] as number) / NN_CELL);
    const k = nnKey(cx, cy);
    const a = gr.cells.get(k);
    if (a) a.push(i);
    else gr.cells.set(k, [i]);
    gr.minCx = Math.min(gr.minCx, cx);
    gr.maxCx = Math.max(gr.maxCx, cx);
    gr.minCy = Math.min(gr.minCy, cy);
    gr.maxCy = Math.max(gr.maxCy, cy);
  }
  nnGrids.set(g, gr);
  return gr;
}

/** Returns a node id: the nearest to `p` (ties: lowest index). Grid-accelerated; same result as a linear scan. */
export function nearestNode(g: RoadGraph, p: Vec): number {
  // A linear scan finds nothing for a non-finite point (ids[-1]); keep that and never loop.
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return g.ids[-1] as number;
  const gr = nnGrid(g);
  const pcx = Math.floor(p.x / NN_CELL);
  const pcy = Math.floor(p.y / NN_CELL);
  const maxR = Math.max(gr.maxCx - gr.minCx, gr.maxCy - gr.minCy) + Math.abs(pcx - gr.minCx) + Math.abs(pcy - gr.minCy) + 2;
  let best = -1;
  let bd = Infinity;
  for (let r = 0; r <= maxR; r++) {
    // Anything in ring r is at least (r - 1) * cell away; stop once the best beats that.
    if (best >= 0 && (r - 1) * NN_CELL > Math.sqrt(bd)) break;
    for (let cx = pcx - r; cx <= pcx + r; cx++) {
      for (let cy = pcy - r; cy <= pcy + r; cy++) {
        if (Math.max(Math.abs(cx - pcx), Math.abs(cy - pcy)) !== r) continue;
        const a = gr.cells.get(nnKey(cx, cy));
        if (!a) continue;
        for (const i of a) {
          const dx = (g.xs[i] as number) - p.x;
          const dy = (g.ys[i] as number) - p.y;
          const d = dx * dx + dy * dy;
          if (d < bd || (d === bd && i < best)) {
            bd = d;
            best = i;
          }
        }
      }
    }
  }
  return g.ids[best] as number;
}

/** Out edges of a node id; `to` is a node id, `edgeId` the MapData edge id. */
export function outEdges(g: RoadGraph, nodeId: number): { edgeId: number; to: number }[] {
  return g.adj[idx(g, nodeId)] as { edgeId: number; to: number }[];
}

/** Returns a node id; `filter` receives node ids. */
export function randomNode(g: RoadGraph, rng: Rng, filter?: (id: number) => boolean): number {
  const ok = filter ? g.ids.filter(filter) : g.ids;
  if (ok.length === 0) throw new Error('randomNode: no node matches filter');
  return rng.pick(ok);
}

const undirectedCache = new WeakMap<RoadGraph, number[][]>();

/** Neighbour node ids of a node ignoring one-way restrictions (forward + reverse edges). */
export function neighborsIgnoringOneWay(g: RoadGraph, nodeId: number): number[] {
  let u = undirectedCache.get(g);
  if (!u) {
    u = Array.from({ length: g.ids.length }, () => [] as number[]);
    for (let i = 0; i < g.adj.length; i++) {
      for (const e of g.adj[i]!) {
        const j = g.idToIndex.get(e.to);
        if (j === undefined) continue;
        u[i]!.push(e.to);
        u[j]!.push(g.ids[i] as number);
      }
    }
    undirectedCache.set(g, u);
  }
  return u[idx(g, nodeId)] as number[];
}
