import type { Vec } from '@mg/shared';
import { PX_PER_M } from './layers';

/**
 * Classic top-down 2.5D lean (similar triangles about the camera centre). All values in world px.
 *
 * The allocation-free kernels (interleaved x,y rings in typed arrays) are what BuildingLayer.draw
 * runs every frame; the Vec functions are thin wrappers over the same kernels.
 */

/** Building heights are exaggerated x2.5 (owner pick from the 2026-10-29 mock-ups). */
export const LEAN_HEIGHT_SCALE = 2.5;
/** Camera height above the ground, world px. */
export const LEAN_CAM_Z = 1200;
/** Walls and roofs covering any human player draw at this opacity. */
export const ROOF_FADE_ALPHA = 0.35;
const MAX_H = LEAN_CAM_Z - 300;
const LEVEL_M = 3;
/** Light from the north-west (y down): unit vector pointing toward the light. */
const LX = -Math.SQRT1_2, LY = -Math.SQRT1_2;

export function heightPx(levels: number): number {
  return levels * LEVEL_M * PX_PER_M * LEAN_HEIGHT_SCALE;
}

/** Lean factor k for a height: roof = v + (v - c) * k. 0 (no walls) for a zero or negative height. */
export function leanK(hPx: number): number {
  const h = Math.min(hPx, MAX_H);
  return h > 0 ? h / (LEAN_CAM_Z - h) : 0;
}

// ---- allocation-free kernels ---------------------------------------------------------------

/** Writes the roof ring of the interleaved footprint `xy` (n vertices) into `out` (interleaved). */
export function roofRingInto(out: Float64Array, xy: ArrayLike<number>, n: number, cx: number, cy: number, k: number): void {
  for (let j = 0; j < 2 * n; j += 2) {
    const x = xy[j]!, y = xy[j + 1]!;
    out[j] = x + (x - cx) * k;
    out[j + 1] = y + (y - cy) * k;
  }
}

/** Edge a -> b of a normalised (positive signed area) ring faces the camera at (cx, cy). */
export function facesCamera(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
  // cross(edge, lift); the lift a -> roof(a) is (a - c) * k with k > 0.
  return (bx - ax) * (ay - cy) - (by - ay) * (ax - cx) > 0;
}

/** Even-odd point-in-polygon on an interleaved ring of n vertices. */
export function pointInRingXY(xy: ArrayLike<number>, n: number, x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const px = xy[j * 2]!, py = xy[j * 2 + 1]!, qx = xy[i * 2]!, qy = xy[i * 2 + 1]!;
    if ((qy > y) !== (py > y) && x < ((px - qx) * (y - qy)) / (py - qy) + qx) inside = !inside;
  }
  return inside;
}

const cross3 = (ax: number, ay: number, bx: number, by: number, x: number, y: number): number =>
  (bx - ax) * (y - ay) - (by - ay) * (x - ax);

/** Inside the convex quad a, b, c, d (either orientation, boundary counts as inside). */
export function pointInQuad(
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number, x: number, y: number,
): boolean {
  const s0 = cross3(ax, ay, bx, by, x, y), s1 = cross3(bx, by, cx, cy, x, y);
  const s2 = cross3(cx, cy, dx, dy, x, y), s3 = cross3(dx, dy, ax, ay, x, y);
  return (s0 >= 0 && s1 >= 0 && s2 >= 0 && s3 >= 0) || (s0 <= 0 && s1 <= 0 && s2 <= 0 && s3 <= 0);
}

/**
 * True when (x, y) is inside the building's drawn silhouette: the roof, any camera-facing wall
 * quad [a, b, r_b, r_a], or the footprint. `xy` = normalised footprint, `rxy` = its roof ring
 * (roofRingInto with the same camera and k), both interleaved, n vertices.
 */
export function silhouetteCovers(
  xy: ArrayLike<number>, rxy: ArrayLike<number>, n: number, k: number, cx: number, cy: number, x: number, y: number,
): boolean {
  if (pointInRingXY(rxy, n, x, y) || pointInRingXY(xy, n, x, y)) return true;
  if (k <= 0) return false;
  for (let j = 0; j < n; j++) {
    const j2 = j + 1 === n ? 0 : j + 1;
    const ax = xy[j * 2]!, ay = xy[j * 2 + 1]!, bx = xy[j2 * 2]!, by = xy[j2 * 2 + 1]!;
    if (!facesCamera(ax, ay, bx, by, cx, cy)) continue;
    if (pointInQuad(ax, ay, bx, by, rxy[j2 * 2]!, rxy[j2 * 2 + 1]!, rxy[j * 2]!, rxy[j * 2 + 1]!, x, y)) return true;
  }
  return false;
}

// ---- Vec wrappers (load time and tests) ----------------------------------------------------

/** Twice the signed area; > 0 means the normalised winding (outward normal of edge a->b is (dy, -dx)). */
export function signedArea2(pts: readonly Vec[]): number {
  let s = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[j]!, b = pts[i]!;
    s += a.x * b.y - b.x * a.y;
  }
  return s;
}

/** Interleaved copy of `pts`, reversed if needed so the winding is the normalised one. */
export function normalisedRing(pts: readonly Vec[]): Float64Array {
  const n = pts.length, rev = signedArea2(pts) < 0;
  const xy = new Float64Array(n * 2);
  for (let j = 0; j < n; j++) {
    const p = pts[rev ? n - 1 - j : j]!;
    xy[j * 2] = p.x; xy[j * 2 + 1] = p.y;
  }
  return xy;
}

const interleave = (pts: readonly Vec[]): Float64Array => {
  const xy = new Float64Array(pts.length * 2);
  pts.forEach((p, j) => { xy[j * 2] = p.x; xy[j * 2 + 1] = p.y; });
  return xy;
};

export function roofPointInto(out: Vec, v: Vec, c: Vec, hPx: number): Vec {
  const k = leanK(hPx);
  out.x = v.x + (v.x - c.x) * k;
  out.y = v.y + (v.y - c.y) * k;
  return out;
}

export function roofPoint(v: Vec, c: Vec, hPx: number): Vec {
  return roofPointInto({ x: 0, y: 0 }, v, c, hPx);
}

/**
 * Indices i of the edges pts[i] -> pts[i+1] whose wall faces the camera. The footprint is treated
 * as normalised whatever order it comes in; indices refer to the given order.
 */
export function visibleWalls(pts: readonly Vec[], c: Vec, hPx: number): number[] {
  const out: number[] = [];
  const n = pts.length;
  if (n < 3 || leanK(hPx) <= 0) return out;
  const rev = signedArea2(pts) < 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i]!, b = pts[(i + 1) % n]!;
    // In the normalised ring a reversed edge runs b -> a.
    const f = rev ? facesCamera(b.x, b.y, a.x, a.y, c.x, c.y) : facesCamera(a.x, a.y, b.x, b.y, c.x, c.y);
    if (f) out.push(i);
  }
  return out;
}

/** Shade bucket of the wall a -> b (normalised winding): 0 lit, 1 mid, 2 dark, light from the north-west. */
export function wallShade(a: Vec, b: Vec): 0 | 1 | 2 {
  const ex = b.x - a.x, ey = b.y - a.y;
  const len = Math.hypot(ex, ey) || 1;
  const lit = (ey * LX - ex * LY) / len;
  return lit > 0.3 ? 0 : lit > -0.3 ? 1 : 2;
}

export function pointInPoly(poly: readonly Vec[], x: number, y: number): boolean {
  return pointInRingXY(interleave(poly), poly.length, x, y);
}

/** True when any of `humans` stands inside the roof polygon. */
export function coversAny(roof: readonly Vec[], humans: readonly Vec[]): boolean {
  const xy = interleave(roof);
  for (const h of humans) if (pointInRingXY(xy, roof.length, h.x, h.y)) return true;
  return false;
}

/** True when any of `humans` is inside the drawn silhouette (roof, facing walls, footprint) of `pts`. */
export function silhouetteCoversAny(pts: readonly Vec[], c: Vec, hPx: number, humans: readonly Vec[]): boolean {
  const n = pts.length;
  if (n < 3) return false;
  const xy = normalisedRing(pts), rxy = new Float64Array(n * 2), k = leanK(hPx);
  roofRingInto(rxy, xy, n, c.x, c.y, k);
  for (const h of humans) if (silhouetteCovers(xy, rxy, n, k, c.x, c.y, h.x, h.y)) return true;
  return false;
}
