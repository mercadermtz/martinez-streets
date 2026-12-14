/** Pure helpers for the turf map, minimap tint, shop and panels (no Phaser/DOM), unit-tested in test/turfUi.test.ts. All copy es-AR. */
import { BOT_GANGS, blockAt, type BlockIndex, type Vec } from '@mg/shared';

export interface BlockStyle { colour: string; alpha: number; mine: boolean }
type CrewLookup = { get(id: string): { colour: string; dormant?: boolean } | undefined };

const NEUTRAL = '#6b6b6b';

/** Fill of a block on the turf map: own crew solid + outlined, bot gangs muted at 60 %, dormant crews at 35 %, unknown owners grey. */
export function blockStyle(ownerId: string | undefined, crews: CrewLookup, myCrew: string): BlockStyle {
  if (!ownerId) return { colour: NEUTRAL, alpha: 0.5, mine: false };
  const gang = BOT_GANGS.find((g) => g.id === ownerId);
  if (gang) return { colour: gang.colour, alpha: 0.6, mine: false };
  const c = crews.get(ownerId);
  if (!c) return { colour: NEUTRAL, alpha: 0.5, mine: false };
  if (c.dormant) return { colour: c.colour, alpha: 0.35, mine: false }; // no members left: muted until its blocks revert
  const mine = myCrew !== '' && ownerId === myCrew;
  return { colour: c.colour, alpha: mine ? 1 : 0.85, mine };
}

export function styleKey(s: BlockStyle): string {
  return `${s.colour}/${s.alpha}/${s.mine ? 1 : 0}`;
}

/**
 * Compares the mirrored `owners` map with `cache` (block id -> last painted key), updates the cache and
 * returns the ids whose key changed (all of them the first time). Only these blocks are repainted.
 */
export function diffOwners(cache: Map<number, string>, owners: { forEach(cb: (owner: string, key: string) => void): void }, keyOf: (owner: string) => string): number[] {
  const changed: number[] = [];
  owners.forEach((owner, k) => {
    const id = Number(k);
    const key = keyOf(owner);
    if (cache.get(id) === key) return;
    cache.set(id, key);
    changed.push(id);
  });
  return changed;
}

export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }
/** World metres -> screen pixels: `sx = left + (x - minX) * pxPerM`. */
export interface MapView { left: number; top: number; pxPerM: number; minX: number; minY: number }

export function mapView(b: Bounds, w: number, h: number, pad: number): MapView {
  const bw = b.maxX - b.minX;
  const bh = b.maxY - b.minY;
  const pxPerM = Math.max(0.01, Math.min((w - 2 * pad) / bw, (h - 2 * pad) / bh));
  return { left: (w - bw * pxPerM) / 2, top: (h - bh * pxPerM) / 2, pxPerM, minX: b.minX, minY: b.minY };
}

export function worldToScreen(v: MapView, p: Vec): Vec {
  return { x: v.left + (p.x - v.minX) * v.pxPerM, y: v.top + (p.y - v.minY) * v.pxPerM };
}

export function screenToWorld(v: MapView, p: Vec): Vec {
  return { x: v.minX + (p.x - v.left) / v.pxPerM, y: v.minY + (p.y - v.top) / v.pxPerM };
}

/** Id of the block under a screen point, or null (street, outside). */
export function hoverBlock(idx: BlockIndex, v: MapView, sx: number, sy: number): number | null {
  return blockAt(idx, screenToWorld(v, { x: sx, y: sy }));
}

export const INCOME_PER_HOUR = 20;

export function hoverLines(blockName: string, ownerName: string | null): string[] {
  return [blockName, ownerName ?? 'Sin dueño', `$${INCOME_PER_HOUR}/h`];
}

// ---- shop ----------------------------------------------------------------------------------------

export type ShopItem = 'ammo' | 'vest' | 'defender';
/** Mirrors server/src/turf/config.ts SHOP_PRICES (the server is authoritative). */
export const SHOP_PRICES: Record<ShopItem, number> = { ammo: 150, vest: 400, defender: 600 };

export interface ShopRow { item: ShopItem; label: string; desc: string; price: number; enabled: boolean; note: string }

export function shopItems(c: { bank: number; armed: boolean }): ShopRow[] {
  const row = (item: ShopItem, label: string, desc: string, blocked = ''): ShopRow => {
    const price = SHOP_PRICES[item];
    const poor = c.bank < price;
    return { item, label, desc, price, enabled: !poor && blocked === '', note: blocked || (poor ? 'No alcanza la plata' : '') };
  };
  return [
    row('ammo', 'Caja de balas', '+24 balas, dura hasta que mueras o salgas'),
    row('vest', 'Chaleco', '+50 de vida máxima, dura hasta que mueras o salgas', c.armed ? 'Ya tenés chaleco' : ''),
    row('defender', 'Defensor extra', '+1 defensor en una manzana tuya, 24 h'),
  ];
}

export function buyErrorText(e: string): string {
  switch (e) {
    case 'money': return 'No alcanza la plata';
    case 'place': return 'Solo en tu territorio';
    case 'block': return 'Esa manzana no es tuya';
    case 'already': return 'Ya tenés chaleco';
    case 'rate': return 'Despacio';
    default: return 'No se pudo comprar';
  }
}

// ---- panels --------------------------------------------------------------------------------------

export type Panel = 'map' | 'crew' | 'shop';
export interface PanelState { panel: Panel | null; notice: string | null }
export interface PanelAction { key: string; inOwnTurf: boolean }
export const NOT_YOUR_TURF = 'Solo en tu territorio';

/** One panel at a time. Tab = map, C = crew, B = shop (own turf only), Escape closes; `tick` re-checks the shop's turf rule. */
export function nextPanel(s: PanelState, a: PanelAction): PanelState {
  const key = a.key.toLowerCase();
  const toggle = (p: Panel): PanelState => ({ panel: s.panel === p ? null : p, notice: null });
  switch (key) {
    case 'tab': return toggle('map');
    case 'c': return toggle('crew');
    case 'b':
      if (s.panel === 'shop') return { panel: null, notice: null };
      return a.inOwnTurf ? { panel: 'shop', notice: null } : { panel: s.panel, notice: NOT_YOUR_TURF };
    case 'escape': return { panel: null, notice: null };
    case 'tick': return s.panel === 'shop' && !a.inOwnTurf ? { panel: null, notice: NOT_YOUR_TURF } : s;
    default: return s;
  }
}

/** Panel key of a keyboard event (`Tab`, `c`, `b`, `Escape`), falling back to keyCode when `key` is missing; else null. */
export function panelKey(e: { key?: string; keyCode?: number }): string | null {
  const k = (e.key ?? '').toLowerCase();
  if (k === 'tab' || k === 'escape' || k === 'c' || k === 'b') return k === 'tab' ? 'Tab' : k === 'escape' ? 'Escape' : k;
  switch (e.keyCode) {
    case 9: return 'Tab';
    case 27: return 'Escape';
    case 67: return 'c';
    case 66: return 'b';
    default: return null;
  }
}
