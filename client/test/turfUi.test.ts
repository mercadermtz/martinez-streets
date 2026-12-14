import { describe, expect, it } from 'vitest';
import { loadBlocks } from '@mg/shared';
import {
  blockStyle, buyErrorText, panelKey, diffOwners, hoverBlock, hoverLines, mapView, nextPanel, screenToWorld, shopItems, styleKey, worldToScreen,
  type PanelState,
} from '../src/turfUi';

const crews = new Map([['c1', { name: 'Pibes', colour: '#e53935' }], ['c2', { name: 'Rivales', colour: '#43a047' }]]);

describe('dormant crews (still holding blocks)', () => {
  it('are drawn muted, below any active crew', () => {
    const crews = new Map([['c9', { colour: '#e53935', dormant: true }]]);
    expect(blockStyle('c9', crews, 'c1')).toEqual({ colour: '#e53935', alpha: 0.35, mine: false });
  });
});

describe('shopItems copy: vest and ammo last until death or leaving', () => {
  it('says so', () => {
    const rows = shopItems({ bank: 1000, armed: false });
    expect(rows.find((r) => r.item === 'vest')?.desc).toMatch(/dura hasta que mueras o salgas/);
    expect(rows.find((r) => r.item === 'ammo')?.desc).toMatch(/dura hasta que mueras o salgas/);
  });
});

describe('blockStyle (colour by owner)', () => {
  it('own crew: full alpha, outlined', () => {
    expect(blockStyle('c1', crews, 'c1')).toEqual({ colour: '#e53935', alpha: 1, mine: true });
  });
  it('other crews: slightly muted, not outlined', () => {
    expect(blockStyle('c2', crews, 'c1')).toEqual({ colour: '#43a047', alpha: 0.85, mine: false });
  });
  it('bot gangs at 60 % alpha in the roster colour', () => {
    expect(blockStyle('gang:grises', crews, 'c1')).toEqual({ colour: '#8d8d8d', alpha: 0.6, mine: false });
    expect(blockStyle('gang:puente', crews, '')).toEqual({ colour: '#5b7fa6', alpha: 0.6, mine: false });
  });
  it('unknown owner (a dormant crew, no longer in state) is neutral grey', () => {
    expect(blockStyle('zzz', crews, 'c1')).toEqual({ colour: '#6b6b6b', alpha: 0.5, mine: false });
    expect(blockStyle(undefined, crews, 'c1')).toEqual({ colour: '#6b6b6b', alpha: 0.5, mine: false });
  });
  it('styleKey differs when anything visible differs', () => {
    expect(styleKey(blockStyle('c1', crews, 'c1'))).not.toBe(styleKey(blockStyle('c1', crews, 'c2')));
  });
});

describe('diffOwners (recolour only changed blocks)', () => {
  const owners = (o: Record<string, string>) => ({ forEach: (cb: (v: string, k: string) => void) => Object.entries(o).forEach(([k, v]) => cb(v, k)) });
  it('reports everything the first time, then only what changed', () => {
    const cache = new Map<number, string>();
    expect(diffOwners(cache, owners({ 1: 'a', 2: 'b', 3: 'a' }), (o) => o).sort()).toEqual([1, 2, 3]);
    expect(diffOwners(cache, owners({ 1: 'a', 2: 'b', 3: 'a' }), (o) => o)).toEqual([]);
    expect(diffOwners(cache, owners({ 1: 'a', 2: 'c', 3: 'a' }), (o) => o)).toEqual([2]);
  });
  it('a changed key (e.g. the crew colour arrived) counts as a change', () => {
    const cache = new Map<number, string>();
    diffOwners(cache, owners({ 1: 'a' }), () => 'grey');
    expect(diffOwners(cache, owners({ 1: 'a' }), () => 'red')).toEqual([1]);
  });
});

describe('map view and hover hit-test', () => {
  const bounds = { minX: 0, minY: 0, maxX: 1000, maxY: 500 };
  const v = mapView(bounds, 1200, 800, 100);
  it('fits the bounds into the screen minus padding, centred', () => {
    expect(v.pxPerM).toBeCloseTo(1, 5); // 1000 m into 1000 px
    expect(worldToScreen(v, { x: 0, y: 0 })).toEqual({ x: 100, y: 150 });
    expect(worldToScreen(v, { x: 1000, y: 500 })).toEqual({ x: 1100, y: 650 });
  });
  it('screenToWorld inverts worldToScreen', () => {
    const p = screenToWorld(v, worldToScreen(v, { x: 321, y: 123 }));
    expect(p.x).toBeCloseTo(321, 6);
    expect(p.y).toBeCloseTo(123, 6);
  });
  const sq = (id: number, x: number, y: number, name: string) => ({
    id, poly: [{ x, y }, { x: x + 100, y }, { x: x + 100, y: y + 100 }, { x, y: y + 100 }], centroid: { x: x + 50, y: y + 50 }, area: 10000,
    holes: [], interiorPoint: { x: x + 50, y: y + 50 }, anchors: [], name, neighbours: [],
  });
  const idx = loadBlocks({ blocks: [sq(1, 100, 100, 'A y B'), sq(2, 300, 100, 'C y D')] });
  it('hoverBlock returns the block under the pointer, null on a street', () => {
    const at = (x: number, y: number) => worldToScreen(v, { x, y });
    const a = at(150, 150);
    expect(hoverBlock(idx, v, a.x, a.y)).toBe(1);
    const c = at(350, 150);
    expect(hoverBlock(idx, v, c.x, c.y)).toBe(2);
    const street = at(250, 150);
    expect(hoverBlock(idx, v, street.x, street.y)).toBeNull();
    expect(hoverBlock(idx, v, -50, -50)).toBeNull();
  });
  it('hoverLines: name, owner and income', () => {
    expect(hoverLines('A y B', 'Los Grises')).toEqual(['A y B', 'Los Grises', '$20/h']);
    expect(hoverLines('A y B', null)).toEqual(['A y B', 'Sin dueño', '$20/h']);
  });
});

describe('shopItems', () => {
  it('lists the 3 items at the contract prices', () => {
    expect(shopItems({ bank: 10000, armed: false }).map((i) => [i.item, i.price])).toEqual([['ammo', 150], ['vest', 400], ['defender', 600]]);
  });
  it('disables what the bank cannot pay', () => {
    expect(shopItems({ bank: 399, armed: false }).map((i) => i.enabled)).toEqual([true, false, false]);
    expect(shopItems({ bank: 600, armed: false }).map((i) => i.enabled)).toEqual([true, true, true]);
    expect(shopItems({ bank: 149, armed: false }).every((i) => !i.enabled)).toBe(true);
  });
  it('a worn vest disables the vest even with money', () => {
    const items = shopItems({ bank: 5000, armed: true });
    expect(items.find((i) => i.item === 'vest')).toMatchObject({ enabled: false, note: 'Ya tenés chaleco' });
    expect(items.find((i) => i.item === 'ammo')?.enabled).toBe(true);
  });
});

describe('buyErrorText (es-AR)', () => {
  it('maps every server error', () => {
    expect(buyErrorText('money')).toBe('No alcanza la plata');
    expect(buyErrorText('place')).toBe('Solo en tu territorio');
    expect(buyErrorText('block')).toBe('Esa manzana no es tuya');
    expect(buyErrorText('already')).toBe('Ya tenés chaleco');
    expect(buyErrorText('rate')).toBe('Despacio');
    expect(buyErrorText('item')).toBe('No se pudo comprar');
    expect(buyErrorText('crew')).toBe('No se pudo comprar');
    expect(buyErrorText('???')).toBe('No se pudo comprar');
  });
});

describe('panel state machine', () => {
  const closed: PanelState = { panel: null, notice: null };
  const own = { inOwnTurf: true };
  const away = { inOwnTurf: false };
  it('Tab / C / B open their panel; the same key closes it', () => {
    expect(nextPanel(closed, { key: 'Tab', ...own }).panel).toBe('map');
    expect(nextPanel(closed, { key: 'c', ...own }).panel).toBe('crew');
    expect(nextPanel(closed, { key: 'b', ...own }).panel).toBe('shop');
    expect(nextPanel({ panel: 'map', notice: null }, { key: 'Tab', ...own }).panel).toBeNull();
    expect(nextPanel({ panel: 'crew', notice: null }, { key: 'C', ...own }).panel).toBeNull();
  });
  it('only one panel at a time: another key switches', () => {
    expect(nextPanel({ panel: 'map', notice: null }, { key: 'c', ...own }).panel).toBe('crew');
    expect(nextPanel({ panel: 'crew', notice: null }, { key: 'Tab', ...own }).panel).toBe('map');
  });
  it('Escape closes any panel', () => {
    for (const p of ['map', 'crew', 'shop'] as const) expect(nextPanel({ panel: p, notice: null }, { key: 'Escape', ...own }).panel).toBeNull();
    expect(nextPanel(closed, { key: 'Escape', ...own }).panel).toBeNull();
  });
  it('B outside own turf opens nothing and says why; an open panel stays', () => {
    expect(nextPanel(closed, { key: 'b', ...away })).toEqual({ panel: null, notice: 'Solo en tu territorio' });
    expect(nextPanel({ panel: 'crew', notice: null }, { key: 'b', ...away })).toEqual({ panel: 'crew', notice: 'Solo en tu territorio' });
  });
  it('the shop closes by itself when you are no longer in your turf', () => {
    expect(nextPanel({ panel: 'shop', notice: null }, { key: 'tick', ...away })).toEqual({ panel: null, notice: 'Solo en tu territorio' });
    expect(nextPanel({ panel: 'shop', notice: null }, { key: 'tick', ...own }).panel).toBe('shop');
    expect(nextPanel({ panel: 'map', notice: null }, { key: 'tick', ...away }).panel).toBe('map');
  });
  it('unrelated keys change nothing', () => {
    const s = { panel: 'map', notice: null } as const;
    expect(nextPanel(s, { key: 'w', ...own })).toEqual(s);
  });
});

describe('panelKey', () => {
  it('reads key, falling back to keyCode (synthetic events)', () => {
    expect(panelKey({ key: 'Tab' })).toBe('Tab');
    expect(panelKey({ key: 'C' })).toBe('c');
    expect(panelKey({ key: 'Escape' })).toBe('Escape');
    expect(panelKey({ key: '', keyCode: 66 })).toBe('b');
    expect(panelKey({ keyCode: 9 })).toBe('Tab');
    expect(panelKey({ key: 'w', keyCode: 87 })).toBeNull();
  });
});
