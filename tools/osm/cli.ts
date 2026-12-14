import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Block } from '@mg/shared';
import { buildMap } from './buildMap';
import type { OverpassJson } from './buildMap';
import { MAP_CONFIG, OVERPASS_URL } from './config';
import { fetchOverpass } from './fetch';
import { centroid, fillBlocksWithStats } from './fill';
import { landuseQuery, parseLanduse } from './landuse';
import type { LanduseJson } from './landuse';

const here = dirname(fileURLToPath(import.meta.url));
const cache = resolve(here, 'cache/martinez-osm.json');
const landuseCache = resolve(here, 'cache/martinez-landuse.json');
const blocksFile = resolve(here, '../../shared/data/blocks.json');
const out = resolve(here, '../../shared/data/martinez.json');

// Both caches are fetched once and committed; an existing file is never re-fetched (node/edge ids must not move).
if (!existsSync(cache)) {
  console.log(`fetching OSM extract from ${OVERPASS_URL} ...`);
  await fetchOverpass(OVERPASS_URL, MAP_CONFIG.boundaryRelationId, cache);
}
if (!existsSync(landuseCache)) {
  console.log(`fetching landuse/open spaces from ${OVERPASS_URL} ...`);
  await fetchOverpass(OVERPASS_URL, MAP_CONFIG.boundaryRelationId, landuseCache, landuseQuery(MAP_CONFIG.boundaryRelationId));
}
const osm = JSON.parse(readFileSync(cache, 'utf8')) as OverpassJson;
const map = buildMap(osm, MAP_CONFIG);
// Turf blocks come from blocks.json (built from real buildings only, so this file stays byte-identical).
const { blocks } = JSON.parse(readFileSync(blocksFile, 'utf8')) as { blocks: Block[] };
const landuse = parseLanduse(JSON.parse(readFileSync(landuseCache, 'utf8')) as LanduseJson, map.origin);
const { buildings: generated, stats } = fillBlocksWithStats(map, blocks, landuse);
const real = map.buildings.length;
map.buildings.push(...generated);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(map));

const kinds = new Map<string, number>();
for (const b of map.buildings) kinds.set(b.kind, (kinds.get(b.kind) ?? 0) + 1);
const inHot = map.pois.filter((p) => Math.hypot(p.x - map.hotZone.x, p.y - map.hotZone.y) <= map.hotZone.r).length;
const inSquare = generated.filter((b) => {
  const c = centroid(b.pts);
  return Math.abs(c.x - map.hotZone.x) <= 260 && Math.abs(c.y - map.hotZone.y) <= 260;
}).length;
console.log(`buildings:        ${map.buildings.length} (${real} real + ${generated.length} generated)`);
console.log(`  per kind:       ${[...kinds].map(([k, n]) => `${k} ${n}`).join(', ')}`);
console.log(`  station square: ${inSquare} generated (centroid in the 520 m square round the station; mock-up 557)`);
console.log(`  blocks:         ${stats.filled}/${stats.blocks} filled, ${stats.dense} dense; zones ${JSON.stringify(stats.byZone)}; clip fallbacks ${stats.clipFallbacks}`);
console.log(`landuse:          ${landuse.zones.length} zones, ${landuse.open.length} open spaces`);
console.log(`road nodes:       ${map.roads.nodes.length}`);
console.log(`road edges:       ${map.roads.edges.length}`);
console.log(`areas:            ${map.areas.length}`);
console.log(`lines:            ${map.lines.length}`);
console.log(`labels:           ${map.labels.length}`);
console.log(`POIs:             ${map.pois.length}`);
console.log(`POIs in hot zone: ${inHot}`);
console.log(`file size:        ${(statSync(out).size / 1e6).toFixed(2)} MB -> ${out}`);
