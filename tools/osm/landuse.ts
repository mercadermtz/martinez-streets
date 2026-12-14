import { project } from '@mg/shared';
import type { Vec } from '@mg/shared';

/** Generator input only (never shipped in martinez.json): landuse zones and the open spaces the fill must leave empty. */
export type ZoneKind = 'residential' | 'commercial' | 'retail' | 'industrial';
export interface LanduseData {
  zones: { kind: ZoneKind; poly: Vec[] }[];
  open: Vec[][];
}

type LL = { lat: number; lon: number };
interface LuWay { type: 'way'; id: number; geometry?: LL[]; tags?: Record<string, string> }
interface LuRelation { type: 'relation'; id: number; members?: { type: string; role: string; geometry?: LL[] }[]; tags?: Record<string, string> }
export interface LanduseJson { elements: (LuWay | LuRelation | { type: 'node' })[] }

const ZONES: ReadonlySet<string> = new Set(['residential', 'commercial', 'retail', 'industrial']);
const OPEN_LANDUSE = 'railway|cemetery|construction|brownfield|grass|recreation_ground';
const OPEN_AMENITY = 'parking|school|hospital|place_of_worship';
const OPEN_LEISURE = 'pitch|playground|park|garden';
/** A waterway drawn as a line (stream, ditch, canal) blocks this far either side of it. */
const WATERWAY_HALF_M = 3;

/** Landuse zones + open spaces inside the boundary relation, with full geometry (`out geom`): one query, own cache file. */
export function landuseQuery(relationId: number): string {
  const sel = (f: string) => `way${f}(area.a); rel${f}(area.a);`;
  return `[out:json][timeout:180];
rel(${relationId}); map_to_area->.a;
( ${sel('["landuse"~"^(residential|commercial|retail|industrial)$"]')}
  ${sel(`["landuse"~"^(${OPEN_LANDUSE})$"]`)}
  ${sel(`["amenity"~"^(${OPEN_AMENITY})$"]`)}
  ${sel(`["leisure"~"^(${OPEN_LEISURE})$"]`)}
  ${sel('["natural"="water"]')}
  ${sel('["waterway"]')} );
out geom;`;
}

const r1 = (n: number): number => {
  const v = Math.round(n * 10) / 10;
  return v === 0 ? 0 : v;
};
const k = (p: LL) => `${p.lat},${p.lon}`;

/** Stitch member ways into every closed ring they form (unclosed leftovers are dropped). */
function closedRings(segs: LL[][]): LL[][] {
  const rest = segs.filter((s) => s.length >= 2).map((s) => s.slice());
  const out: LL[][] = [];
  while (rest.length) {
    const ring = rest.shift()!;
    let grew = true;
    while (grew && k(ring[0]!) !== k(ring[ring.length - 1]!)) {
      grew = false;
      for (let i = 0; i < rest.length; i++) {
        const s = rest[i]!;
        const end = k(ring[ring.length - 1]!);
        if (k(s[0]!) === end) ring.push(...s.slice(1));
        else if (k(s[s.length - 1]!) === end) ring.push(...s.slice(0, -1).reverse());
        else continue;
        rest.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (ring.length >= 4 && k(ring[0]!) === k(ring[ring.length - 1]!)) out.push(ring);
  }
  return out;
}

const OPEN_LANDUSE_RE = new RegExp(`^(${OPEN_LANDUSE})$`);
const OPEN_AMENITY_RE = new RegExp(`^(${OPEN_AMENITY})$`);
const OPEN_LEISURE_RE = new RegExp(`^(${OPEN_LEISURE})$`);

function isOpen(t: Record<string, string>): boolean {
  return (
    OPEN_LANDUSE_RE.test(t.landuse ?? '') ||
    OPEN_AMENITY_RE.test(t.amenity ?? '') ||
    OPEN_LEISURE_RE.test(t.leisure ?? '') ||
    t.natural === 'water' || t.waterway !== undefined
  );
}

/** One quad per segment of an open waterway line, WATERWAY_HALF_M either side. */
function bufferLine(pts: Vec[]): Vec[][] {
  const out: Vec[][] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!, b = pts[i + 1]!;
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L === 0) continue;
    const nx = (-(b.y - a.y) / L) * WATERWAY_HALF_M, ny = ((b.x - a.x) / L) * WATERWAY_HALF_M;
    const ux = ((b.x - a.x) / L) * WATERWAY_HALF_M, uy = ((b.y - a.y) / L) * WATERWAY_HALF_M;
    out.push([
      { x: r1(a.x - ux + nx), y: r1(a.y - uy + ny) }, { x: r1(b.x + ux + nx), y: r1(b.y + uy + ny) },
      { x: r1(b.x + ux - nx), y: r1(b.y + uy - ny) }, { x: r1(a.x - ux - nx), y: r1(a.y - uy - ny) },
    ]);
  }
  return out;
}

/**
 * Projects the landuse extract with the map's origin. Zones: closed ways and multipolygon outer rings (inner rings
 * ignored: a zone only picks a block's type). Open spaces: same rings, plus open waterway lines as buffered quads.
 * Output order follows the extract, so it is deterministic for a given cache file.
 */
export function parseLanduse(json: LanduseJson, origin: { lat: number; lon: number }): LanduseData {
  const pt = (p: LL): Vec => {
    const v = project(p.lat, p.lon, origin);
    return { x: r1(v.x), y: r1(v.y) };
  };
  const proj = (ring: LL[]): Vec[] => ring.slice(0, -1).map(pt);
  const zones: LanduseData['zones'] = [];
  const open: Vec[][] = [];
  for (const el of json.elements) {
    if (el.type !== 'way' && el.type !== 'relation') continue;
    const t = el.tags ?? {};
    let rings: LL[][] = [];
    let line: LL[] | null = null;
    if (el.type === 'way') {
      const g = el.geometry ?? [];
      if (g.length >= 4 && k(g[0]!) === k(g[g.length - 1]!)) rings = [g];
      else if (g.length >= 2) line = g;
    } else {
      rings = closedRings((el.members ?? []).filter((m) => m.type === 'way' && m.role !== 'inner' && m.geometry).map((m) => m.geometry!));
    }
    const polys = rings.map(proj).filter((p) => p.length >= 3);
    // both on purpose: e.g. landuse=residential + amenity=school is a zone and also blocked
    if (t.landuse && ZONES.has(t.landuse)) for (const poly of polys) zones.push({ kind: t.landuse as ZoneKind, poly });
    if (isOpen(t)) {
      open.push(...polys);
      if (line && t.waterway) open.push(...bufferLine(line.map(pt)));
    }
  }
  return { zones, open };
}
