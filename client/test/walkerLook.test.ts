import { expect, test } from 'vitest';
import { BOT_GANGS, CAR_MAX_SPEED } from '@mg/shared';
import { BODY_KEYS, bob, bodyFor, lookKind, poseFor, ringColour, zoomTarget } from '../src/walkerLook';
import { cssColour } from '../src/curbMath';

test('same id gives the same body, every time', () => {
  expect(bodyFor('r12', 'roamer', 0)).toBe(bodyFor('r12', 'roamer', 5));
  expect(bodyFor('abc', 'human', 2)).toBe(bodyFor('abc', 'human', 2));
});

test('humans cycle Man Blue, Man Brown, Woman Green, Man Old by join index', () => {
  expect([0, 1, 2, 3, 4].map((i) => bodyFor('x', 'human', i))).toEqual(['manBlue', 'manBrown', 'womanGreen', 'manOld', 'manBlue']);
});

test('gang defenders: gang 0 Hitman, 1 Survivor, 2 Man Old', () => {
  expect(bodyFor('def:3:0', { gang: 0 }, 0)).toBe('hitman');
  expect(bodyFor('def:3:0', { gang: 1 }, 0)).toBe('survivor');
  expect(bodyFor('def:3:0', { gang: 2 }, 0)).toBe('manOld');
});

test('roamers use Man Brown or Woman Green, split by id hash', () => {
  const seen = new Set(Array.from({ length: 40 }, (_, i) => bodyFor(`bot${i}`, 'roamer', 0)));
  expect(seen).toEqual(new Set(['manBrown', 'womanGreen']));
});

test('every body key is one of the six', () => {
  expect(new Set(BODY_KEYS).size).toBe(6);
});

test('pose: armed gun, punching hold, reloading reload, else stand', () => {
  expect(poseFor({ armed: true, punching: false, reloading: false })).toBe('gun');
  expect(poseFor({ armed: false, punching: true, reloading: false })).toBe('hold');
  expect(poseFor({ armed: true, punching: false, reloading: true })).toBe('reload');
  expect(poseFor({ armed: false, punching: false, reloading: false })).toBe('stand');
  expect(poseFor({ armed: true, punching: true, reloading: false })).toBe('hold');
});

test('ring: crew colour for a human, not the old per-id colour', () => {
  expect(ringColour({ bot: false, gang: null, crewColour: 0x3366cc })).toBe(0x3366cc);
});

test('ring: gang defender takes its gang colour (Los Grises too); roamers and crewless humans draw none', () => {
  expect(ringColour({ bot: true, gang: 0, crewColour: null })).toBe(cssColour(BOT_GANGS[0].colour));
  expect(ringColour({ bot: true, gang: 2, crewColour: null })).toBe(cssColour(BOT_GANGS[2].colour));
  expect(ringColour({ bot: true, gang: null, crewColour: null })).toBeNull();
  expect(ringColour({ bot: false, gang: null, crewColour: null })).toBeNull();
});

test('lookKind: gang defender -> gang body and colour', () => {
  const k = lookKind({ bot: true, defBlock: 7 }, { gang: 1, crewColour: null }, null);
  expect(k.kind).toEqual({ gang: 1 });
  expect(ringColour({ bot: true, gang: k.gang, crewColour: k.crewColour })).toBe(cssColour(BOT_GANGS[1].colour));
});

test('lookKind: defender of a player-crew block -> roamer body, crew colour ring', () => {
  const k = lookKind({ bot: true, defBlock: 7 }, { gang: null, crewColour: 0x8e24aa }, null);
  expect(k.kind).toBe('roamer');
  expect(bodyFor('def:7:0', k.kind, 0)).not.toBe('hitman');
  expect(ringColour({ bot: true, gang: k.gang, crewColour: k.crewColour })).toBe(0x8e24aa);
});

test('lookKind: roaming bot -> roamer, no ring; human -> own crew colour; defender of unknown owner -> no ring', () => {
  const r = lookKind({ bot: true, defBlock: -1 }, { gang: null, crewColour: null }, null);
  expect(r.kind).toBe('roamer');
  expect(ringColour({ bot: true, gang: r.gang, crewColour: r.crewColour })).toBeNull();
  const h = lookKind({ bot: false, defBlock: -1 }, { gang: null, crewColour: null }, 0x3366cc);
  expect(h.kind).toBe('human');
  expect(ringColour({ bot: false, gang: h.gang, crewColour: h.crewColour })).toBe(0x3366cc);
  const u = lookKind({ bot: true, defBlock: 9 }, { gang: null, crewColour: null }, null);
  expect(ringColour({ bot: true, gang: u.gang, crewColour: u.crewColour })).toBeNull();
});

test('bob stays in range and is back at rest every 1.2 m', () => {
  for (let d = 0; d < 6; d += 0.07) {
    const b = bob(d);
    expect(b.scale).toBeGreaterThanOrEqual(1);
    expect(b.scale).toBeLessThanOrEqual(1.04 + 1e-9);
    expect(Math.abs(b.angle)).toBeLessThanOrEqual((5 * Math.PI) / 180 + 1e-9);
  }
  for (const d of [0, 1.2, 2.4, 6]) {
    expect(bob(d).scale).toBeCloseTo(1, 9);
    expect(bob(d).angle).toBeCloseTo(0, 9);
  }
  expect(bob(0.3).scale).toBeCloseTo(1.04, 9);
});

test('zoom: 2 on foot, 1 -> 0.7 with car speed', () => {
  expect(zoomTarget(true, 0)).toBe(2);
  expect(zoomTarget(true, 20)).toBe(2);
  expect(zoomTarget(false, 0)).toBe(1);
  expect(zoomTarget(false, CAR_MAX_SPEED)).toBeCloseTo(0.7, 9);
  expect(zoomTarget(false, -CAR_MAX_SPEED / 2)).toBeCloseTo(0.85, 9);
});
