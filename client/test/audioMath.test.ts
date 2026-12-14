import { describe, expect, it } from 'vitest';
import { VoiceLimiter, spatialGain, stereoPan, dedupeCrashes } from '../src/audioMath';

describe('spatialGain', () => {
  it('is 1 up to 20 m, linear to 0 at 120 m, 0 beyond', () => {
    expect(spatialGain(0)).toBe(1);
    expect(spatialGain(20)).toBe(1);
    expect(spatialGain(70)).toBeCloseTo(0.5);
    expect(spatialGain(120)).toBe(0);
    expect(spatialGain(200)).toBe(0);
  });
});

describe('stereoPan', () => {
  it('clamps to [-1, 1]', () => {
    expect(stereoPan(0, 400)).toBe(0);
    expect(stereoPan(200, 400)).toBeCloseTo(0.5);
    expect(stereoPan(-900, 400)).toBe(-1);
    expect(stereoPan(900, 400)).toBe(1);
    expect(stereoPan(5, 0)).toBe(0);
  });
});

describe('VoiceLimiter', () => {
  it('admits 6 loud voices, refuses a 7th that is not louder than the quietest', () => {
    const l = new VoiceLimiter();
    for (let i = 0; i < 6; i++) expect(l.request(`a:${i}`, 0.5, 0)).not.toBe(false);
    expect(l.request('a:6', 0.5, 0)).toBe(false);
    expect(l.request('a:7', 0.3, 0)).toBe(false);
  });
  it('evicts the quietest when the new one is louder', () => {
    const l = new VoiceLimiter();
    const ids: number[] = [];
    for (let i = 0; i < 6; i++) ids.push(l.request(`a:${i}`, 0.2 + i * 0.1, 0) as number);
    const evicted: number[] = [];
    l.onEvict = (id) => evicted.push(id);
    expect(l.request('b:0', 0.9, 0)).not.toBe(false);
    expect(evicted).toEqual([ids[0]]);
    expect(l.active).toBe(6);
  });
  it('refuses the same key within 80 ms, admits after', () => {
    const l = new VoiceLimiter();
    expect(l.request('shot:p1', 1, 1000)).not.toBe(false);
    expect(l.request('shot:p1', 1, 1050)).toBe(false);
    expect(l.request('shot:p1', 1, 1080)).not.toBe(false);
  });
  it('release frees a slot', () => {
    const l = new VoiceLimiter();
    const ids = [0, 1, 2, 3, 4, 5].map((i) => l.request(`k:${i}`, 1, 0) as number);
    l.release(ids[2] as number);
    expect(l.request('k:9', 1, 0)).not.toBe(false);
  });
  it('a burst of 30 shots from 6 sources in one tick admits at most 6', () => {
    const l = new VoiceLimiter();
    let admitted = 0;
    for (let i = 0; i < 30; i++) if (l.request(`shot:s${i % 6}`, 1, 500) !== false) admitted++;
    expect(admitted).toBeLessThanOrEqual(6);
    expect(l.active).toBeLessThanOrEqual(6);
  });
  it('own sounds (higher rank) evict a tied full-gain voice; a tied non-own sound does not', () => {
    const l = new VoiceLimiter();
    for (let i = 0; i < 6; i++) l.request(`k:${i}`, 1, 0);
    expect(l.request('other', 1, 0)).toBe(false);
    expect(l.request('own', 1, 0, 1.001)).not.toBe(false);
    expect(l.active).toBe(6);
  });
});

it('dedupeCrashes: crashes within 5 m collapse to one, own car preferred', () => {
  const a = { x: 0, y: 0, own: false }, b = { x: 3, y: 0, own: true }, c = { x: 50, y: 0, own: false };
  expect(dedupeCrashes([a, b, c])).toEqual([b, c]);
  expect(dedupeCrashes([a, c])).toEqual([a, c]);
  expect(dedupeCrashes([])).toEqual([]);
  const d = { x: 1, y: 1, own: false };
  expect(dedupeCrashes([a, d])).toEqual([a]);
});
