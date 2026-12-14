import { describe, expect, test } from 'vitest';
import {
  LEAN_CAM_Z, LEAN_HEIGHT_SCALE, ROOF_FADE_ALPHA, coversAny, facesCamera, heightPx, leanK, normalisedRing, pointInQuad,
  pointInRingXY, roofPoint, roofPointInto, roofRingInto, silhouetteCovers, silhouetteCoversAny, visibleWalls, wallShade,
} from '../src/render/lean';

const C = { x: 0, y: 0 };
const leanAt = (dist: number, hPx: number): number => roofPoint({ x: dist, y: 0 }, C, hPx).x - dist;
/** Height of `levels` floors before the owner's x2.5 lean scale (the geometry the spec's 6 px / 48 px figures describe). */
const unscaled = (levels: number): number => heightPx(levels) / LEAN_HEIGHT_SCALE;

describe('constants', () => {
  test('tuning values from the spec', () => {
    expect(LEAN_HEIGHT_SCALE).toBe(2.5);
    expect(LEAN_CAM_Z).toBe(1200);
    expect(ROOF_FADE_ALPHA).toBe(0.35);
  });
});

describe('heightPx', () => {
  test('levels x 3 m x 4 px/m x 2.5', () => {
    expect(heightPx(1)).toBe(30);
    expect(heightPx(2)).toBe(60);
    expect(heightPx(14)).toBe(420);
  });
});

describe('roofPoint', () => {
  test('a 2-floor house 300 px from centre shows 5-7 px of lean (unscaled height)', () => {
    const d = leanAt(300, unscaled(2));
    expect(d).toBeGreaterThanOrEqual(5);
    expect(d).toBeLessThanOrEqual(7);
  });
  test('a 14-floor tower 300 px from centre leans ~48 px (unscaled height)', () => {
    expect(Math.abs(leanAt(300, unscaled(14)) - 48)).toBeLessThanOrEqual(4);
  });
  test('with the x2.5 scale the same house leans ~15.8 px', () => {
    expect(leanAt(300, heightPx(2))).toBeCloseTo((300 * 60) / 1140, 6);
  });
  test('a point at the camera centre does not move', () => {
    expect(roofPoint({ x: 50, y: -20 }, { x: 50, y: -20 }, heightPx(14))).toEqual({ x: 50, y: -20 });
  });
  test('lean points away from the camera along v - c', () => {
    const r = roofPoint({ x: 100, y: 200 }, { x: 50, y: 100 }, heightPx(3));
    expect(r.x).toBeGreaterThan(100);
    expect(r.y).toBeGreaterThan(200);
    expect((r.y - 200) / (r.x - 100)).toBeCloseTo(2, 9);
  });
  test('height is clamped to LEAN_CAM_Z - 300', () => {
    expect(leanAt(300, 5000)).toBeCloseTo(leanAt(300, LEAN_CAM_Z - 300), 9);
    expect(Number.isFinite(leanAt(300, LEAN_CAM_Z))).toBe(true);
  });
});

describe('visibleWalls', () => {
  // A 10 x 10 square 100 px south (+y) of the camera, given clockwise-on-screen and the other way round.
  const sq = [{ x: -5, y: 100 }, { x: 5, y: 100 }, { x: 5, y: 110 }, { x: -5, y: 110 }];
  const northEdge = (pts: typeof sq, edges: number[]): boolean[] =>
    edges.map((i) => {
      const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
      return a.y === 100 && b.y === 100;
    });
  test('only the north edge faces a camera to the north', () => {
    const w = visibleWalls(sq, C, heightPx(2));
    expect(w).toHaveLength(1);
    expect(northEdge(sq, w)).toEqual([true]);
  });
  test('winding does not matter (indices refer to the given order)', () => {
    const rev = [...sq].reverse();
    const w = visibleWalls(rev, C, heightPx(2));
    expect(w).toHaveLength(1);
    expect(northEdge(rev, w)).toEqual([true]);
  });
  test('a square off to the south-east shows its north and west edges', () => {
    const se = sq.map((p) => ({ x: p.x + 200, y: p.y }));
    expect(visibleWalls(se, C, heightPx(2))).toHaveLength(2);
  });
});

describe('wallShade', () => {
  // Edges in the normalised winding: the outward normal is (dy, -dx).
  test('north-west-facing edge is lit, south-east-facing is dark', () => {
    expect(wallShade({ x: 0, y: 10 }, { x: 10, y: 0 })).toBe(0);
    expect(wallShade({ x: 10, y: 0 }, { x: 0, y: 10 })).toBe(2);
  });
  test('north-east-facing edge is mid', () => {
    expect(wallShade({ x: 0, y: 0 }, { x: 10, y: 10 })).toBe(1);
  });
});

describe('coversAny', () => {
  const roof = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }];
  test('true when a human is inside the roof polygon', () => {
    expect(coversAny(roof, [{ x: 500, y: 500 }, { x: 10, y: 10 }])).toBe(true);
  });
  test('false 1 px outside', () => {
    expect(coversAny(roof, [{ x: 21, y: 10 }, { x: 10, y: -1 }])).toBe(false);
    expect(coversAny(roof, [])).toBe(false);
  });
});

describe('kernels (what BuildingLayer.draw runs)', () => {
  test('roofRingInto matches roofPoint per vertex; roofPointInto writes into out', () => {
    const xy = new Float64Array([10, 20, 30, 20, 30, 50]);
    const out = new Float64Array(6);
    const c = { x: 5, y: -7 }, h = heightPx(4);
    roofRingInto(out, xy, 3, c.x, c.y, leanK(h));
    for (let j = 0; j < 3; j++) {
      const r = roofPoint({ x: xy[j * 2]!, y: xy[j * 2 + 1]! }, c, h);
      expect(out[j * 2]).toBeCloseTo(r.x, 9);
      expect(out[j * 2 + 1]).toBeCloseTo(r.y, 9);
    }
    const o = { x: 0, y: 0 };
    expect(roofPointInto(o, { x: 10, y: 0 }, { x: 0, y: 0 }, h)).toBe(o);
  });
  test('leanK is 0 for a zero height, and then no walls are visible', () => {
    expect(leanK(0)).toBe(0);
    expect(visibleWalls([{ x: -5, y: 100 }, { x: 5, y: 100 }, { x: 5, y: 110 }, { x: -5, y: 110 }], C, 0)).toEqual([]);
  });
  test('facesCamera: north edge of a normalised square south of the camera', () => {
    expect(facesCamera(-5, 100, 5, 100, 0, 0)).toBe(true);
    expect(facesCamera(5, 110, -5, 110, 0, 0)).toBe(false);
  });
  test('pointInRingXY and pointInQuad', () => {
    const sq = new Float64Array([0, 0, 20, 0, 20, 20, 0, 20]);
    expect(pointInRingXY(sq, 4, 10, 10)).toBe(true);
    expect(pointInRingXY(sq, 4, 21, 10)).toBe(false);
    expect(pointInQuad(0, 0, 20, 0, 20, 20, 0, 20, 10, 10)).toBe(true);
    expect(pointInQuad(0, 20, 20, 20, 20, 0, 0, 0, 10, 10)).toBe(true);
    expect(pointInQuad(0, 0, 20, 0, 20, 20, 0, 20, 10, -1)).toBe(false);
  });
  test('normalisedRing gives a positive winding whatever the input order', () => {
    const cw = [{ x: 0, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 0 }];
    const xy = normalisedRing(cw);
    // Reversed to (10,0) (10,10) (0,10) (0,0): the closing edge (0,0) -> (10,0) is the north wall.
    expect(Array.from(xy)).toEqual([10, 0, 10, 10, 0, 10, 0, 0]);
    expect(facesCamera(xy[6]!, xy[7]!, xy[0]!, xy[1]!, 5, -100)).toBe(true);
    expect(facesCamera(xy[0]!, xy[1]!, xy[2]!, xy[3]!, 5, -100)).toBe(false);
  });
});

describe('silhouette fade', () => {
  // A 14-floor tower 40 px deep, 100 px south of the camera: k = 0.54 so the roof starts ~154 px,
  // past the footprint's far edge (140): the band 140..154 is covered by the north wall only.
  const tower = [{ x: -20, y: 100 }, { x: 20, y: 100 }, { x: 20, y: 140 }, { x: -20, y: 140 }];
  const h = heightPx(14);
  test('human in the wall band beyond the far side is covered (the roof alone misses it)', () => {
    const human = { x: 0, y: 145 };
    const roof = tower.map((v) => roofPoint(v, C, h));
    expect(coversAny(roof, [human])).toBe(false);
    expect(silhouetteCoversAny(tower, C, h, [human])).toBe(true);
    expect(silhouetteCoversAny([...tower].reverse(), C, h, [human])).toBe(true);
  });
  test('1 px outside the silhouette is not covered', () => {
    // The wall's west side runs from (-20, 100) to the roof corner (-30.77, 153.85); at y 145 it is at x ~ -29.0.
    expect(silhouetteCoversAny(tower, C, h, [{ x: -30, y: 145 }])).toBe(false);
    expect(silhouetteCoversAny(tower, C, h, [{ x: -28, y: 145 }])).toBe(true);
    expect(silhouetteCoversAny(tower, C, h, [{ x: 0, y: 99 }])).toBe(false);
  });
  test('roof and footprint count; zero height = footprint only', () => {
    expect(silhouetteCoversAny(tower, C, h, [{ x: 0, y: 200 }])).toBe(true);
    expect(silhouetteCoversAny(tower, C, h, [{ x: 0, y: 120 }])).toBe(true);
    const xy = normalisedRing(tower), rxy = new Float64Array(8);
    roofRingInto(rxy, xy, 4, 0, 0, 0);
    expect(silhouetteCovers(xy, rxy, 4, 0, 0, 0, 0, 145)).toBe(false);
  });
});
