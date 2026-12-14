import { describe, expect, it } from 'vitest';
import {
  attackBars, attackCallout, awayLines, bankLine, blockHeadline, blockHere, canTake, crewBoard, ownerDisplay, shouldShowAway, takeRefusedText,
} from '../src/turfHud';
import { loadBlocks } from '@mg/shared';

const crews = new Map([['c1', { name: 'Los Pibes', colour: '#e53935' }], ['c2', { name: 'Rivales', colour: '#43a047' }]]);
const nameOf = (id: number): string => `Manzana ${id}`;

describe('ownerDisplay', () => {
  it('resolves bot gangs from the shared roster and crews from state', () => {
    expect(ownerDisplay('gang:grises', crews)).toEqual({ name: 'Los Grises', colour: '#8d8d8d' });
    expect(ownerDisplay('gang:rulos', crews)).toEqual({ name: 'Los Rulos', colour: '#a6785b' });
    expect(ownerDisplay('c1', crews)).toEqual({ name: 'Los Pibes', colour: '#e53935', dormant: false });
  });
  it('unknown or missing owner is null', () => {
    expect(ownerDisplay('zzz', crews)).toBeNull();
    expect(ownerDisplay(undefined, crews)).toBeNull();
  });
});

describe('blockHeadline / bankLine', () => {
  it('joins the block name and owner with an em dash', () => {
    expect(blockHeadline('Alvear y Santa Fe', { name: 'Los Grises', colour: '#8d8d8d' })).toEqual({ name: 'Alvear y Santa Fe', owner: 'Los Grises' });
    expect(blockHeadline(null, null)).toEqual({ name: 'En la calle', owner: '' });
  });
  it('shows the crew bank and the turf count', () => {
    expect(bankLine(1250.4, 3)).toBe('Banda $1250 · 3 manzanas');
    expect(bankLine(0, 1)).toBe('Banda $0 · 1 manzana');
  });
});

describe('crewBoard', () => {
  it('ranks crews by turf count, top 5, ignoring gangs', () => {
    const owners = new Map<string, string>([['1', 'c2'], ['2', 'c2'], ['3', 'c1'], ['4', 'gang:grises'], ['5', 'gang:grises'], ['6', 'gang:grises']]);
    const rows = crewBoard(owners, crews, 'c1');
    expect(rows.map((r) => [r.name, r.count, r.mine])).toEqual([['Rivales', 2, false], ['Los Pibes', 1, true]]);
  });
  it('caps at 5 rows', () => {
    const many = new Map<string, { name: string; colour: string }>();
    const owners = new Map<string, string>();
    for (let i = 0; i < 8; i++) { many.set(`k${i}`, { name: `K${i}`, colour: '#fff' }); owners.set(String(i), `k${i}`); }
    expect(crewBoard(owners, many, 'k0')).toHaveLength(5);
  });
});

describe('canTake (T hint)', () => {
  const owners = new Map<string, string>([['10', 'c1'], ['11', 'gang:grises'], ['12', 'gang:grises'], ['13', 'c2']]);
  const base = { owners, attacks: new Set<number>(), myCrew: 'c1', neighbours: [10], alive: true, crewAttacking: false };
  it('true on a foreign block next to my turf', () => {
    expect(canTake({ ...base, blockId: 11 })).toBe(true);
  });
  it('false on my own block, outside blocks, dead, no crew', () => {
    expect(canTake({ ...base, blockId: 10 })).toBe(false);
    expect(canTake({ ...base, blockId: null })).toBe(false);
    expect(canTake({ ...base, blockId: 11, alive: false })).toBe(false);
    expect(canTake({ ...base, blockId: 11, myCrew: '' })).toBe(false);
  });
  it('false when the block is already attacked or my crew is already attacking', () => {
    expect(canTake({ ...base, blockId: 11, attacks: new Set([11]) })).toBe(false);
    expect(canTake({ ...base, blockId: 11, crewAttacking: true })).toBe(false);
  });
  it('false when the block does not touch my turf', () => {
    expect(canTake({ ...base, blockId: 12, neighbours: [11, 13] })).toBe(false);
  });
  it('a crew with no blocks may hit any bot-gang block, never a crew block', () => {
    const none = new Map<string, string>([['11', 'gang:grises'], ['13', 'c2']]);
    expect(canTake({ ...base, owners: none, blockId: 11, neighbours: [] })).toBe(true);
    expect(canTake({ ...base, owners: none, blockId: 13, neighbours: [] })).toBe(false);
  });
});

describe('attackBars', () => {
  const attacks = new Map([
    [5, { attackerCrew: 'c1', ownerId: 'gang:grises', progress: 30 }],
    [6, { attackerCrew: 'c2', ownerId: 'c1', progress: 15 }],
    [7, { attackerCrew: 'c2', ownerId: 'gang:rulos', progress: 50 }],
  ]);
  it('only attacks that involve my crew, attacking first, progress 0..1', () => {
    expect(attackBars(attacks, 'c1', nameOf)).toEqual([
      { blockId: 5, name: 'Manzana 5', fraction: 0.5, role: 'attacking' },
      { blockId: 6, name: 'Manzana 6', fraction: 0.25, role: 'defending' },
    ]);
  });
  it('nothing without a crew', () => {
    expect(attackBars(attacks, '', nameOf)).toEqual([]);
  });
  it('clamps the fraction', () => {
    expect(attackBars(new Map([[1, { attackerCrew: 'c1', ownerId: 'x', progress: 99 }]]), 'c1', nameOf)[0]?.fraction).toBe(1);
  });
});

describe('attackCallout', () => {
  it('names the block for each side of the event', () => {
    expect(attackCallout({ type: 'attackStarted', blockId: 3, attackerCrew: 'c2', ownerId: 'c1' }, 'c1', nameOf)).toBe('¡Atacan Manzana 3!');
    expect(attackCallout({ type: 'attackWon', blockId: 3, attackerCrew: 'c1', ownerId: 'gang:grises' }, 'c1', nameOf)).toBe('¡Tomaste Manzana 3!');
    expect(attackCallout({ type: 'attackWon', blockId: 3, attackerCrew: 'c2', ownerId: 'c1' }, 'c1', nameOf)).toBe('¡Perdiste Manzana 3!');
  });
  it('is silent for events that do not involve my crew', () => {
    expect(attackCallout({ type: 'attackStarted', blockId: 3, attackerCrew: 'c1', ownerId: 'gang:grises' }, 'c1', nameOf)).toBeNull();
    expect(attackCallout({ type: 'attackWon', blockId: 3, attackerCrew: 'c2', ownerId: 'gang:rulos' }, 'c1', nameOf)).toBeNull();
    expect(attackCallout({ type: 'attackStarted', blockId: 3, attackerCrew: 'c2', ownerId: 'c1' }, '', nameOf)).toBeNull();
  });
});

describe('away panel', () => {
  const away = { since: 100, lost: [1], won: [2, 3], defended: [], lostCount: 1, wonCount: 2, defendedCount: 0, income: 480 };
  it('lists what happened while away, only non-empty rows', () => {
    expect(awayLines(away, nameOf)).toEqual(['Perdiste: Manzana 1', 'Tomaste: Manzana 2, Manzana 3', 'Ingresos: $480']);
  });
  it('summarises overflow by count', () => {
    const big = { ...away, won: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], wonCount: 14, lost: [], lostCount: 0, income: 0 };
    expect(awayLines(big, nameOf)).toEqual(['Tomaste 14 manzanas']);
  });
  it('shows once per away record', () => {
    expect(shouldShowAway(away, null)).toBe(true);
    expect(shouldShowAway(away, '100')).toBe(false);
    expect(shouldShowAway({ ...away, lost: [], won: [], lostCount: 0, wonCount: 0, income: 0 }, null)).toBe(false);
    expect(shouldShowAway(undefined, null)).toBe(false);
  });
});

describe('takeRefusedText', () => {
  it('maps every refusal reason', () => {
    for (const r of ['dead', 'noCrew', 'notInBlock', 'blockBusy', 'crewBusy', 'notAttackable'] as const) expect(takeRefusedText(r)).not.toBe('');
  });
});

describe('blockHere', () => {
  const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
  const idx = loadBlocks({
    blocks: [{ id: 7, poly: sq(0, 0, 100), holes: [], centroid: { x: 50, y: 50 }, interiorPoint: { x: 50, y: 50 }, anchors: [], area: 1e4, name: 'B', neighbours: [] }],
  });
  it('is the block zone: inside, and on its curb (the HUD headline and the T hint use it)', () => {
    expect(blockHere(idx, { x: 50, y: 50 })).toBe(7);
    expect(blockHere(idx, { x: 50, y: -5 })).toBe(7);
    expect(blockHere(idx, { x: 50, y: -30 })).toBeNull();
    expect(blockHere(null, { x: 50, y: 50 })).toBeNull();
  });
});

describe('dormant crews in the HUD', () => {
  it('keep their name, marked inactive, on the block headline and the board', () => {
    const crews = new Map([['c9', { name: 'Los Pibes', colour: '#e53935', dormant: true }]]);
    expect(ownerDisplay('c9', crews)?.name).toBe('Los Pibes (inactiva)');
    expect(ownerDisplay('c9', crews)?.dormant).toBe(true);
    const rows = crewBoard(new Map([['1', 'c9']]), crews, 'c1');
    expect(rows).toEqual([{ id: 'c9', name: 'Los Pibes', colour: '#e53935', count: 1, mine: false, dormant: true }]);
  });
});
