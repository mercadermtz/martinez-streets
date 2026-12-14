import { expect, test } from 'vitest';
import type { Block } from '@mg/shared';
import { blocksHash, reconcileBlocks } from '../src/turf/blocksCheck';
import { emptyWorld, type WorldData } from '../src/turf/store';

/** A tiny block set: just ids and centroids matter here. */
function blocks(pts: [number, number][], firstId = 0): Block[] {
  return pts.map(([x, y], i) => ({ id: firstId + i, centroid: { x, y } }) as unknown as Block);
}
const quiet = (): void => {};

test('blocksHash is the SHA-256 of the exact bytes', () => {
  expect(blocksHash(Buffer.from('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  expect(blocksHash(Buffer.from('abc '))).not.toBe(blocksHash(Buffer.from('abc')));
});

test('a world without a fingerprint adopts the current blocks (hash + centroids)', () => {
  const w = emptyWorld();
  reconcileBlocks(w, blocks([[0, 0], [10, 0]]), 'h1', { remap: false, log: quiet });
  expect(w.blocksHash).toBe('h1');
  expect(w.blockCentroids).toEqual({ 0: [0, 0], 1: [10, 0] });
});

test('same fingerprint: nothing changes', () => {
  const w = emptyWorld();
  reconcileBlocks(w, blocks([[0, 0], [10, 0]]), 'h1', { remap: false, log: quiet });
  w.owners[1] = 'c_1';
  reconcileBlocks(w, blocks([[0, 0], [10, 0]]), 'h1', { remap: false, log: quiet });
  expect(w.owners).toEqual({ 1: 'c_1' });
});

test('a changed blocks.json refuses to start unless MG_REMAP_BLOCKS', () => {
  const w = emptyWorld();
  reconcileBlocks(w, blocks([[0, 0], [10, 0]]), 'h1', { remap: false, log: quiet });
  expect(() => reconcileBlocks(w, blocks([[10, 0], [0, 0]]), 'h2', { remap: false, log: quiet })).toThrow(/MG_REMAP_BLOCKS=1/);
  expect(w.blocksHash).toBe('h1');
});

test('MG_REMAP_BLOCKS remaps owners, home, hires, raids and away by nearest centroid', () => {
  const w: WorldData = emptyWorld();
  reconcileBlocks(w, blocks([[0, 0], [100, 0], [200, 0]]), 'h1', { remap: false, log: quiet });
  w.owners = { 0: 'gang:grises', 1: 'c_1', 2: 'c_1' };
  w.crews.push({ id: 'c_1', name: 'X', colour: '#e53935', members: [], bank: 0, created: 0, invite: 'ABCDEF', founder: 'p', starter: true, protectedUntil: 0, dormantSince: null, home: 2 });
  w.hires.push({ crewId: 'c_1', blockId: 1, until: 99 });
  w.raids.push({ at: 1, crewId: 'c_1', blockId: 2, gang: 'gang:grises', won: false });
  w.away.p = { since: 0, lost: [1], won: [2], defended: [], lostCount: 1, wonCount: 1, defendedCount: 0, income: 0 };
  // regenerated: same places, shuffled ids, plus a new block far away
  const now = blocks([[201, 1], [99, 2], [-1, 0], [500, 500]], 10);
  reconcileBlocks(w, now, 'h2', { remap: true, log: quiet });
  expect(w.owners).toEqual({ 12: 'gang:grises', 11: 'c_1', 10: 'c_1' });
  expect(w.crews[0]!.home).toBe(10);
  expect(w.hires[0]!.blockId).toBe(11);
  expect(w.raids[0]!.blockId).toBe(10);
  expect(w.away.p).toMatchObject({ lost: [11], won: [10] });
  expect(w.blocksHash).toBe('h2');
  expect(w.blockCentroids).toEqual({ 10: [201, 1], 11: [99, 2], 12: [-1, 0], 13: [500, 500] });
});

test('two old blocks landing on one new block: a player crew wins over a bot gang', () => {
  const w = emptyWorld();
  reconcileBlocks(w, blocks([[0, 0], [2, 0]]), 'h1', { remap: false, log: quiet });
  w.owners = { 0: 'c_1', 1: 'gang:grises' };
  reconcileBlocks(w, blocks([[1, 0]]), 'h2', { remap: true, log: quiet });
  expect(w.owners).toEqual({ 0: 'c_1' });
});

test('remap needs the old centroids: a world with a hash but none refuses', () => {
  const w = emptyWorld();
  w.blocksHash = 'h1';
  w.owners = { 0: 'c_1' };
  expect(() => reconcileBlocks(w, blocks([[0, 0]]), 'h2', { remap: true, log: quiet })).toThrow(/centroids/);
});
