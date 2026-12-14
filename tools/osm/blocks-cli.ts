import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MapData } from '@mg/shared';
import { buildBlocks } from './blocks';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '../../shared/data/martinez.json');
const out = resolve(here, '../../shared/data/blocks.json');

const map = JSON.parse(readFileSync(src, 'utf8')) as MapData;
const blocks = buildBlocks(map);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({ version: 1, blocks }));

const areas = blocks.map((b) => b.area).sort((a, b) => a - b);
console.log(`blocks:           ${blocks.length}`);
console.log(`median area:      ${Math.round(areas[Math.floor(areas.length / 2)] ?? 0)} m2`);
console.log(`isolated:         ${blocks.filter((b) => b.neighbours.length === 0).length}`);
const anchors = blocks.reduce((n, b) => n + b.anchors.length, 0);
console.log(`anchors:          ${anchors} (${blocks.filter((b) => b.anchors.length === 0).length} blocks with none, ${blocks.filter((b) => b.anchors.length === 1).length} with one)`);
console.log(`file size:        ${(statSync(out).size / 1e6).toFixed(2)} MB -> ${out}`);
// The server fingerprints exactly these bytes (WorldData.blocksHash): a changed hash makes it refuse an
// existing world until it is started once with MG_REMAP_BLOCKS=1.
console.log(`sha256:           ${createHash('sha256').update(readFileSync(out)).digest('hex')}`);
