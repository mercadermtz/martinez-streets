import { ARMOR_HEALTH, PLAYER_HEALTH, zoneAt, type BlockIndex, type World } from '@mg/shared';
import { HIRE_DURATION, SHOP_AMMO, SHOP_PRICES } from './config';
import type { WorldData } from './store';
import type { Territory } from './territory';

export type ShopItem = keyof typeof SHOP_PRICES;
export const SHOP_ITEMS = Object.keys(SHOP_PRICES) as ShopItem[];

export type BuyError = 'money' | 'place' | 'block' | 'already';
export type BuyResult = { ok: true; bank: number } | { ok: false; error: BuyError };

export interface ShopCtx {
  data: WorldData;
  clock: { seconds(): number };
  territory: Territory;
  blocks: BlockIndex;
  world: Pick<World, 'players'>;
}

/**
 * Buys `item` for crew `crewId` as player `playerId` (the sim's player id). The player must be alive
 * and standing inside a block their crew owns, curb included (its zone, `zoneAt`) (`place`). A defender goes on `opts.blockId`, default
 * the block stood in, which must be an own-crew block (`block`). A second vest while one is worn is
 * refused (`already`) before any money moves. Every refusal leaves all state untouched.
 */
export function buy(ctx: ShopCtx, crewId: string, playerId: string, item: ShopItem, opts: { blockId?: number } = {}): BuyResult {
  const crew = ctx.data.crews.find((c) => c.id === crewId);
  const p = ctx.world.players.get(playerId);
  if (!crew || !p || !p.alive) return { ok: false, error: 'place' };
  const here = zoneAt(ctx.blocks, p);
  if (here === null || ctx.territory.owner(here) !== crewId) return { ok: false, error: 'place' };
  let target = here;
  if (item === 'defender' && opts.blockId !== undefined) {
    target = opts.blockId;
    if (!ctx.blocks.byId.has(target) || ctx.territory.owner(target) !== crewId) return { ok: false, error: 'block' };
  }
  if (item === 'vest' && p.armor) return { ok: false, error: 'already' };
  const price = SHOP_PRICES[item];
  if (crew.bank < price) return { ok: false, error: 'money' };
  crew.bank -= price;
  if (item === 'ammo') p.ammo += SHOP_AMMO;
  else if (item === 'vest') {
    p.armor = true;
    p.health = Math.min(PLAYER_HEALTH + ARMOR_HEALTH, p.health + ARMOR_HEALTH);
  } else ctx.data.hires.push({ crewId, blockId: target, until: ctx.clock.seconds() + HIRE_DURATION });
  return { ok: true, bank: crew.bank };
}

/**
 * Validates a client `buy` payload: exactly `{ item }` or, for a defender, `{ item, blockId }` with
 * blockId a non-negative integer. Anything else (unknown item, extra keys, wrong types) is null.
 */
export function parseBuy(m: unknown): { item: ShopItem; blockId?: number } | null {
  if (typeof m !== 'object' || m === null || Array.isArray(m)) return null;
  const keys = Object.keys(m);
  const r = m as Record<string, unknown>;
  const item = SHOP_ITEMS.find((i) => i === r.item);
  if (!item || !keys.every((k) => k === 'item' || k === 'blockId')) return null;
  if (!('blockId' in r)) return { item };
  if (item !== 'defender' || typeof r.blockId !== 'number' || !Number.isInteger(r.blockId) || r.blockId < 0) return null;
  return { item, blockId: r.blockId };
}
