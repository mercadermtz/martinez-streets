import { createHash } from 'node:crypto';
import type { Block } from '@mg/shared';
import { isGang } from './territory';
import type { WorldData } from './store';

/** SHA-256 (hex) of the exact blocks.json bytes the server loads. */
export const blocksHash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const centroidsOf = (blocks: readonly Block[]): Record<number, [number, number]> => {
  const out: Record<number, [number, number]> = {};
  for (const b of blocks) out[b.id] = [b.centroid.x, b.centroid.y];
  return out;
};

export interface ReconcileOptions {
  /** MG_REMAP_BLOCKS=1: remap a world saved against another blocks.json instead of refusing it. */
  remap: boolean;
  log: (msg: string) => void;
}

/**
 * Block ids are positions in blocks.json, so a regenerated file silently scrambles a saved world.
 * The world keeps the hash (and centroids) of the file it was saved against:
 * - no hash yet (new or older world): adopt the current file;
 * - same hash: nothing to do;
 * - different hash: throw (the server refuses to start), unless `remap`, in which case owners, crew
 *   home blocks, hires, the raid log and away summaries move old id -> the new block with the nearest
 *   centroid (a player crew beats a bot gang when two old blocks land on one), then the hash updates.
 * Blocks nobody maps to stay unowned here; Territory.initGangs gives them to the nearest gang.
 */
export function reconcileBlocks(data: WorldData, blocks: readonly Block[], hash: string, opts: ReconcileOptions): void {
  if (data.blocksHash === null || data.blocksHash === hash) {
    data.blocksHash = hash;
    data.blockCentroids ??= centroidsOf(blocks);
    return;
  }
  if (!opts.remap) {
    throw new Error(
      `blocks.json changed since this world was saved (world ${data.blocksHash.slice(0, 12)}…, file ${hash.slice(0, 12)}…): block ids would point at other blocks. `
      + 'Restore the old blocks.json, or start once with MG_REMAP_BLOCKS=1 to remap the world by nearest block.',
    );
  }
  const old = data.blockCentroids;
  if (!old || Object.keys(old).length === 0) {
    throw new Error('blocks.json changed and the world file has no saved block centroids to remap from; restore the old blocks.json');
  }
  const map = new Map<number, number>();
  for (const [id, [x, y]] of Object.entries(old)) {
    let best: number | null = null;
    let bd = Infinity;
    for (const b of blocks) {
      const d = Math.hypot(b.centroid.x - x, b.centroid.y - y);
      if (d < bd) { bd = d; best = b.id; }
    }
    if (best !== null) map.set(Number(id), best);
  }
  const to = (id: number): number | undefined => map.get(id);
  const owners: Record<number, string> = {};
  for (const [id, o] of Object.entries(data.owners)) {
    const n = to(Number(id));
    if (n === undefined) continue;
    const cur = owners[n];
    if (cur === undefined || (isGang(cur) && !isGang(o))) owners[n] = o;
  }
  data.owners = owners;
  for (const c of data.crews) if (c.home !== null) c.home = to(c.home) ?? null;
  data.hires = data.hires.flatMap((h) => { const n = to(h.blockId); return n === undefined ? [] : [{ ...h, blockId: n }]; });
  data.raids = data.raids.flatMap((r) => { const n = to(r.blockId); return n === undefined ? [] : [{ ...r, blockId: n }]; });
  const ids = (a: number[]): number[] => a.flatMap((id) => { const n = to(id); return n === undefined ? [] : [n]; });
  for (const a of Object.values(data.away)) {
    a.lost = ids(a.lost);
    a.won = ids(a.won);
    a.defended = ids(a.defended);
  }
  opts.log(`blocks.json changed: remapped ${map.size} old blocks to ${blocks.length} new ones by nearest centroid (MG_REMAP_BLOCKS=1)`);
  data.blocksHash = hash;
  data.blockCentroids = centroidsOf(blocks);
}
