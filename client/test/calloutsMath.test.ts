import { expect, test } from 'vitest';
import { CalloutQueue, KillStreak, wasRobbed, isSteal } from '../src/calloutsMath';

test('KillStreak: single, double, triple within 10 s', () => {
  const k = new KillStreak();
  expect(k.onKill(0)).toBe('¡Lo bajaste!');
  expect(k.onKill(5000)).toBe('¡Doble!');
  expect(k.onKill(9000)).toBe('¡Triple!');
});

test('KillStreak: not double after 11 s', () => {
  const k = new KillStreak();
  k.onKill(0);
  expect(k.onKill(11000)).toBe('¡Lo bajaste!');
});

test('KillStreak: 5th kill since death is Imparable, death resets', () => {
  const k = new KillStreak();
  const out = [0, 20000, 40000, 60000, 80000].map((t) => k.onKill(t));
  expect(out[4]).toBe('¡Imparable!');
  expect(out[3]).toBe('¡Lo bajaste!');
  k.onDeath();
  expect(k.onKill(100000)).toBe('¡Lo bajaste!');
  for (const t of [101000, 102000, 103000]) k.onKill(t);
  expect(k.onKill(104000)).toBe('¡Imparable!');
});

test('CalloutQueue: one at a time, 1.2 s each, in order', () => {
  const q = new CalloutQueue();
  expect(q.current(0)).toBeNull();
  q.push('a', 0);
  q.push('b', 0);
  expect(q.current(0)).toBe('a');
  expect(q.current(1199)).toBe('a');
  expect(q.current(1200)).toBe('b');
  expect(q.current(2399)).toBe('b');
  expect(q.current(2400)).toBeNull();
});

test('CalloutQueue: cap 4 pending, oldest pending dropped', () => {
  const q = new CalloutQueue();
  for (const t of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) q.push(t, 0);
  const seen: string[] = [];
  for (let t = 0; t < 8000; t += 100) {
    const c = q.current(t);
    if (c && seen[seen.length - 1] !== c) seen.push(c);
  }
  expect(seen).toEqual(['a', 'd', 'e', 'f', 'g']);
});

test('wasRobbed: only my own drop taken by someone else', () => {
  const from = new Map([['d1', 'me'], ['d2', 'x']]);
  expect(wasRobbed(from, { playerId: 'x', dropId: 'd1' }, 'me')).toBe(true);
  expect(wasRobbed(from, { playerId: 'me', dropId: 'd1' }, 'me')).toBe(false);
  expect(wasRobbed(from, { playerId: 'y', dropId: 'd2' }, 'me')).toBe(false);
  expect(wasRobbed(from, { playerId: 'y', dropId: 'nope' }, 'me')).toBe(false);
  expect(wasRobbed(from, { playerId: 'y' }, 'me')).toBe(false);
});

test('isSteal: stolen from someone else is a steal; re-picking my own drop is a normal pickup', () => {
  const from = new Map([['d1', 'me'], ['d2', 'x']]);
  expect(isSteal(from, { playerId: 'me', stolen: true, dropId: 'd1' }, 'me')).toBe(false);
  expect(isSteal(from, { playerId: 'me', stolen: true, dropId: 'd2' }, 'me')).toBe(true);
  expect(isSteal(from, { playerId: 'me', stolen: true }, 'me')).toBe(true);
  expect(isSteal(from, { playerId: 'me', stolen: false, dropId: 'd2' }, 'me')).toBe(false);
  expect(isSteal(from, { playerId: 'y', stolen: true, dropId: 'd1' }, 'me')).toBe(true);
});
