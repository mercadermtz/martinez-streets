import { project } from '@mg/shared';
import type { MapBuilding, MapData, RoadClass, Vec } from '@mg/shared';

export interface OsmNode { type: 'node'; id: number; lat: number; lon: number; tags?: Record<string, string> }
export interface OsmWay { type: 'way'; id: number; nodes: number[]; tags?: Record<string, string> }
export interface OsmMember { type: string; ref: number; role: string; geometry?: { lat: number; lon: number }[] }
export interface OsmRelation { type: 'relation'; id: number; members: OsmMember[]; tags?: Record<string, string> }
export type OsmElement = OsmNode | OsmWay | OsmRelation;
export interface OverpassJson { elements: OsmElement[] }
export interface MapConfig { boundaryRelationId: number; stationName: 'Martínez'; hotZoneRadius: number }

const ROAD_CLASS: Record<string, RoadClass> = {
  primary: 'primary', primary_link: 'primary',
  secondary: 'secondary', secondary_link: 'secondary',
  tertiary: 'tertiary', tertiary_link: 'tertiary',
  residential: 'residential', unclassified: 'residential', living_street: 'residential',
  service: 'service',
};
const MOTORWAY = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link']);
const BOUNDARY_BUFFER = 50;
const POI_SNAP_MAX = 40;
const LABEL_MIN_WAY = 80;
const LABEL_SPACING = 200;
const COLLINEAR_EPS = 0.2;
/** Floors for a real building without a usable `building:levels` tag (spec Part 1 step 8). */
const DEFAULT_LEVELS = 2;
const MAX_LEVELS = 40;

const r1 = (n: number): number => {
  const v = Math.round(n * 10) / 10;
  return v === 0 ? 0 : v;
};
const rv = (p: Vec): Vec => ({ x: r1(p.x), y: r1(p.y) });

function pointInPoly(p: Vec, poly: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function distToSegment(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function distToRing(p: Vec, ring: Vec[]): number {
  let d = Infinity;
  for (let i = 0; i < ring.length; i++) d = Math.min(d, distToSegment(p, ring[i]!, ring[(i + 1) % ring.length]!));
  return d;
}

function centroid(poly: Vec[]): Vec {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    const cr = p.x * q.y - q.x * p.y;
    a += cr; cx += (p.x + q.x) * cr; cy += (p.y + q.y) * cr;
  }
  if (Math.abs(a) < 1e-9) {
    return { x: poly.reduce((s, p) => s + p.x, 0) / poly.length, y: poly.reduce((s, p) => s + p.y, 0) / poly.length };
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

/** Drop the closing duplicate and points within COLLINEAR_EPS of the line through their neighbours. */
function simplifyRing(ring: Vec[]): Vec[] {
  let pts = ring.slice(0, -1);
  let changed = true;
  while (changed && pts.length > 3) {
    changed = false;
    for (let i = 0; i < pts.length && pts.length > 3; i++) {
      const prev = pts[(i - 1 + pts.length) % pts.length]!, next = pts[(i + 1) % pts.length]!;
      if (distToSegment(pts[i]!, prev, next) < COLLINEAR_EPS) {
        pts.splice(i, 1);
        i--;
        changed = true;
      }
    }
  }
  return pts;
}

/** `building:levels` as a whole number of floors ("2", "2.5", "3;4" -> first value), DEFAULT_LEVELS when absent or junk. */
function levelsOf(tag: string | undefined): number {
  const v = Math.round(Number.parseFloat(tag ?? ''));
  return Number.isFinite(v) && v >= 1 ? Math.min(v, MAX_LEVELS) : DEFAULT_LEVELS;
}

type LL = { lat: number; lon: number };
const key = (p: LL) => `${p.lat},${p.lon}`;

/** Stitch unordered, possibly reversed outer segments into one closed ring (longest ring if several). */
function stitchRings(segs: LL[][]): LL[] {
  const rest = segs.filter((s) => s.length >= 2).map((s) => s.slice());
  const rings: LL[][] = [];
  while (rest.length) {
    const ring = rest.shift()!;
    let grew = true;
    while (grew && key(ring[0]!) !== key(ring[ring.length - 1]!)) {
      grew = false;
      for (let i = 0; i < rest.length; i++) {
        const s = rest[i]!;
        const end = key(ring[ring.length - 1]!);
        if (key(s[0]!) === end) ring.push(...s.slice(1));
        else if (key(s[s.length - 1]!) === end) ring.push(...s.slice(0, -1).reverse());
        else continue;
        rest.splice(i, 1);
        grew = true;
        break;
      }
    }
    rings.push(ring);
  }
  if (!rings.length) throw new Error('boundary relation has no outer ways');
  rings.sort((a, b) => b.length - a.length);
  const best = rings[0]!;
  return key(best[0]!) === key(best[best.length - 1]!) ? best.slice(0, -1) : best;
}

export function buildMap(osm: OverpassJson, cfg: MapConfig): MapData {
  const nodes = new Map<number, OsmNode>();
  const ways: OsmWay[] = [];
  let rel: OsmRelation | undefined;
  for (const el of osm.elements) {
    if (el.type === 'node') nodes.set(el.id, el);
    else if (el.type === 'way') ways.push(el);
    else if (el.id === cfg.boundaryRelationId && el.members?.some((m) => m.geometry)) rel = el;
  }
  if (!rel) throw new Error(`boundary relation ${cfg.boundaryRelationId} (with geometry) not found`);

  // Boundary + origin
  const ringLL = stitchRings(rel.members.filter((m) => m.role === 'outer' && m.type === 'way' && m.geometry).map((m) => m.geometry!));
  const flat = ringLL.map((p) => ({ x: p.lon, y: p.lat }));
  const c = centroid(flat);
  const origin = { lat: c.y, lon: c.x };
  const boundary = ringLL.map((p) => rv(project(p.lat, p.lon, origin)));
  const xs = boundary.map((p) => p.x), ys = boundary.map((p) => p.y);
  const bounds = { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  const inBoundary = (p: Vec) => pointInPoly(p, boundary);
  const inBuffered = (p: Vec) => inBoundary(p) || distToRing(p, boundary) <= BOUNDARY_BUFFER;

  const pos = new Map<number, Vec>();
  const at = (id: number): Vec | undefined => {
    let p = pos.get(id);
    if (!p) {
      const n = nodes.get(id);
      if (!n) return undefined;
      p = rv(project(n.lat, n.lon, origin));
      pos.set(id, p);
    }
    return p;
  };
  const wayPts = (w: OsmWay): Vec[] => w.nodes.map(at).filter((p): p is Vec => !!p);

  // Roads
  type RawEdge = { a: number; b: number; oneway: boolean; cls: RoadClass; name?: string };
  const raw: RawEdge[] = [];
  const roadWays: { w: OsmWay; cls: RoadClass; name: string }[] = [];
  const lines: MapData['lines'] = [];
  const buildingsRaw: { w: OsmWay; ring: Vec[] }[] = [];
  const areas: MapData['areas'] = [];

  for (const w of ways) {
    const t = w.tags ?? {};
    const hw = t.highway;
    if (hw && MOTORWAY.has(hw)) {
      const pts = wayPts(w);
      if (pts.some(inBuffered)) lines.push({ kind: 'motorway', pts });
      continue;
    }
    if (hw && ROAD_CLASS[hw]) {
      const cls = ROAD_CLASS[hw]!;
      let ids = w.nodes.filter((id) => at(id));
      let oneway = t.oneway === 'yes' || t.oneway === '1' || t.oneway === 'true' || t.junction === 'roundabout';
      if (t.oneway === '-1') { ids = ids.slice().reverse(); oneway = true; }
      for (let i = 0; i + 1 < ids.length; i++) {
        const a = ids[i]!, b = ids[i + 1]!;
        if (a === b) continue;
        if (inBuffered(at(a)!) && inBuffered(at(b)!)) raw.push({ a, b, oneway, cls, ...(t.name ? { name: t.name } : {}) });
      }
      if (t.name) roadWays.push({ w: { ...w, nodes: t.oneway === '-1' ? w.nodes.slice().reverse() : w.nodes }, cls, name: t.name });
      continue;
    }
    if (t.railway === 'rail' || t.natural === 'coastline') {
      const pts = wayPts(w);
      if (pts.some(inBuffered)) lines.push({ kind: t.natural === 'coastline' ? 'coast' : 'rail', pts });
      continue;
    }
    const closed = w.nodes.length >= 4 && w.nodes[0] === w.nodes[w.nodes.length - 1];
    if (!closed) continue;
    const ring = wayPts(w);
    if (ring.length < 4) continue;
    if (t.building) {
      if (inBoundary(centroid(ring.slice(0, -1)))) buildingsRaw.push({ w, ring });
    } else {
      const kind = t.leisure === 'park' || t.leisure === 'garden' || t.landuse === 'grass' || t.landuse === 'recreation_ground'
        ? 'green' : t.natural === 'water' || t.water ? 'water' : null;
      if (kind && inBoundary(centroid(ring.slice(0, -1)))) areas.push({ kind, poly: ring.slice(0, -1) });
    }
  }

  // Largest undirected component
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    while (parent.get(x) !== r) { const n = parent.get(x)!; parent.set(x, r); x = n; }
    return r;
  };
  for (const e of raw) { if (!parent.has(e.a)) parent.set(e.a, e.a); if (!parent.has(e.b)) parent.set(e.b, e.b); }
  for (const e of raw) parent.set(find(e.a), find(e.b));
  const size = new Map<number, number>();
  for (const id of parent.keys()) { const r = find(id); size.set(r, (size.get(r) ?? 0) + 1); }
  let bestRoot = -1, bestSize = 0;
  for (const [r, s] of size) if (s > bestSize || (s === bestSize && r < bestRoot)) { bestRoot = r; bestSize = s; }
  const kept = raw.filter((e) => find(e.a) === bestRoot);
  const nodeIds = new Set<number>();
  for (const e of kept) { nodeIds.add(e.a); nodeIds.add(e.b); }
  const roads: MapData['roads'] = {
    nodes: [...nodeIds].map((id) => ({ id, ...at(id)! })),
    edges: kept.map((e, i) => ({ id: i + 1, ...e })),
  };

  // Buildings
  const buildings: MapBuilding[] = [];
  for (const { w, ring } of buildingsRaw) {
    const s = simplifyRing(ring);
    if (s.length >= 3) buildings.push({ pts: s, levels: levelsOf(w.tags?.['building:levels']), kind: 'real' });
  }

  // Labels
  const labels: MapData['labels'] = [];
  for (const { w, name } of roadWays) {
    if (!w.nodes.some((id) => nodeIds.has(id))) continue;
    const pts = wayPts(w);
    let total = 0;
    for (let i = 0; i + 1 < pts.length; i++) total += Math.hypot(pts[i + 1]!.x - pts[i]!.x, pts[i + 1]!.y - pts[i]!.y);
    if (total < LABEL_MIN_WAY) continue;
    let acc = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const p = pts[i]!, q = pts[i + 1]!;
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      if (acc + len >= total / 2) {
        const f = len === 0 ? 0 : (total / 2 - acc) / len;
        const x = r1(p.x + (q.x - p.x) * f), y = r1(p.y + (q.y - p.y) * f);
        if (!inBoundary({ x, y })) break;
        let angle = Math.atan2(q.y - p.y, q.x - p.x);
        if (angle > Math.PI / 2) angle -= Math.PI;
        else if (angle <= -Math.PI / 2) angle += Math.PI;
        if (!labels.some((l) => l.name === name && Math.hypot(l.x - x, l.y - y) < LABEL_SPACING)) {
          labels.push({ name, x, y, angle: Math.round(angle * 1000) / 1000 });
        }
        break;
      }
      acc += len;
    }
  }

  // POIs
  const pois: MapData['pois'] = [];
  const seen = new Set<string>();
  const snap = (p: Vec): number | null => {
    let best: number | null = null, bd = POI_SNAP_MAX;
    for (const n of roads.nodes) {
      const d = Math.hypot(n.x - p.x, n.y - p.y);
      if (d <= bd) { bd = d; best = n.id; }
    }
    return best;
  };
  const addPoi = (id: string, name: string, p: Vec) => {
    if (seen.has(name)) return;
    const node = snap(p);
    if (node === null) return;
    seen.add(name);
    pois.push({ id, name, x: p.x, y: p.y, node });
  };
  for (const n of nodes.values()) {
    const t = n.tags;
    if (t?.name && (t.amenity || t.shop || t.tourism || t.leisure)) addPoi(`n${n.id}`, t.name, at(n.id)!);
  }
  for (const { w, ring } of buildingsRaw) {
    const t = w.tags!;
    if (t['addr:street'] && t['addr:housenumber']) {
      addPoi(`w${w.id}`, `${t['addr:street']} ${t['addr:housenumber']}`, rv(centroid(ring.slice(0, -1))));
    }
  }

  // Hot zone
  const norm = (s: string) => s.normalize('NFC').toLowerCase();
  const want = norm(cfg.stationName);
  const stations = [...nodes.values()].filter((n) => n.tags?.railway === 'station' && n.tags.name && norm(n.tags.name).includes(want));
  stations.sort((a, b) => Number(norm(b.tags!.name!) === want) - Number(norm(a.tags!.name!) === want));
  const st = stations.find((n) => inBuffered(at(n.id)!));
  if (!st) throw new Error(`no railway=station node containing "${cfg.stationName}" found`);
  const sp = at(st.id)!;

  return {
    version: 2, origin, bounds, boundary, roads, buildings, areas, lines,
    labels, pois, hotZone: { x: sp.x, y: sp.y, r: cfg.hotZoneRadius },
  };
}
