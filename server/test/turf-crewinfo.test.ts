import { expect, test } from 'vitest';
import { agoText, buildCrewInfo } from '../src/turf/crewInfo';
import type { CrewRec, WorldData } from '../src/turf/store';

const crew = { id: 'c1', name: 'Pibes', colour: '#e53935', members: ['p1', 'p2'], bank: 1234.6, invite: 'ABC234' } as CrewRec;
const data = {
  players: [{ id: 'p1', name: 'Ana' }, { id: 'p2', name: 'Beto' }],
  raids: Array.from({ length: 12 }, (_, i) => ({ at: 1000 + i * 100, crewId: 'c1', blockId: 5, gang: 'gang:grises', won: i % 2 === 0 })).concat([{ at: 9999, crewId: 'other', blockId: 1, gang: 'gang:rulos', won: true }]),
} as unknown as WorldData;

test('agoText', () => {
  expect(agoText(5)).toBe('hace instantes');
  expect(agoText(720)).toBe('hace 12 min');
  expect(agoText(7300)).toBe('hace 2 h');
  expect(agoText(200000)).toBe('hace 2 d');
});

test('buildCrewInfo: members with online flag, last 10 own raid lines newest first', () => {
  const m = buildCrewInfo({ data, crew, turf: 3, now: 5000, online: (id) => id === 'p1', blockName: (id) => `Calle ${id}` });
  expect(m).toMatchObject({ name: 'Pibes', invite: 'ABC234', bank: 1235, turf: 3, members: [{ name: 'Ana', online: true }, { name: 'Beto', online: false }] });
  expect(m.raids).toHaveLength(10);
  expect(m.raids[0]).toBe('hace 48 min · Frenaste a Los Grises en Calle 5'); // i=11 (odd = repelled), at 2100
  expect(m.raids[1]).toBe('hace 50 min · Los Grises tomó Calle 5');
  expect(m.raids.join()).not.toContain('Rulos');
});
