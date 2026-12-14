import { expect, test } from 'vitest';
import { KillFeed, killFeedLine, respawnSeconds } from '../src/combatMath';

test('killFeedLine', () => {
  const names: Record<string, string> = { k: 'Ana', v: 'Beto' };
  const n = (id: string): string => names[id] ?? '';
  expect(killFeedLine({ killerId: 'k', victimId: 'v' }, n)).toBe('Ana → Beto');
  expect(killFeedLine({ killerId: null, victimId: 'v' }, n)).toBe('💥 → Beto');
  expect(killFeedLine({ killerId: 'gone', victimId: 'v' }, n)).toBe('alguien → Beto');
});

test('KillFeed keeps 4 lines for 5 s each', () => {
  const f = new KillFeed();
  for (let i = 0; i < 6; i++) f.push(`l${i}`, i * 100);
  expect(f.lines(600)).toEqual(['l2', 'l3', 'l4', 'l5']);
  expect(f.lines(5250)).toEqual(['l3', 'l4', 'l5']);
  expect(f.lines(6000)).toEqual([]);
});

test('respawnSeconds', () => {
  expect(respawnSeconds(5)).toBe(5);
  expect(respawnSeconds(4.2)).toBe(5);
  expect(respawnSeconds(0.1)).toBe(1);
  expect(respawnSeconds(0)).toBe(1);
});

