import type { PlayerInput, Vec } from '../../types';
import type { CarBody } from '../../physics';
import type { CollisionIndex } from '../../collision';
import { isSolid, segmentHitsBuilding } from '../../collision';
import { neighborsIgnoringOneWay, nearestNode, nodePos, outEdges, type RoadGraph } from '../../roadGraph';
import { BOT_START_NODE_RANGE, BOT_START_NODE_TRIES, BOT_TURN_SPEED_MID_FACTOR, BOT_TURN_SPEED_SLOW_FACTOR, BOT_CORNER_SPEED, BOT_CORNER_TURN_DEG, BOT_LOOKAHEAD_M, BOT_WALK_MAX, CAR_BRAKE, BOT_MAX_SPEED_FACTOR, CAR_MAX_SPEED } from '../../constants';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Binary min-heap of [f, id] ordered by f, then id (deterministic). Stale entries are skipped on pop. */
function heapPush(h: [number, number][], f: number, id: number): void {
  h.push([f, id]);
  let i = h.length - 1;
  while (i > 0) {
    const up = (i - 1) >> 1;
    const a = h[i] as [number, number];
    const b = h[up] as [number, number];
    if (a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])) { h[i] = b; h[up] = a; i = up; } else break;
  }
}

function heapPop(h: [number, number][]): [number, number] {
  const top = h[0] as [number, number];
  const last = h.pop() as [number, number];
  if (h.length > 0) {
    h[0] = last;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      const lt = (x: [number, number], y: [number, number]): boolean => x[0] < y[0] || (x[0] === y[0] && x[1] < y[1]);
      if (l < h.length && lt(h[l] as [number, number], h[m] as [number, number])) m = l;
      if (r < h.length && lt(h[r] as [number, number], h[m] as [number, number])) m = r;
      if (m === i) break;
      const t = h[i] as [number, number];
      h[i] = h[m] as [number, number];
      h[m] = t;
      i = m;
    }
  }
  return top;
}

function astar(g: RoadGraph, start: number, goal: number, ignoreOneWay: boolean): number[] | null {
  if (g.ids.length === 0) return null;
  const goalPos = nodePos(g, goal);
  const h = (id: number): number => {
    const p = nodePos(g, id);
    return Math.hypot(p.x - goalPos.x, p.y - goalPos.y);
  };
  const gScore = new Map<number, number>([[start, 0]]);
  const came = new Map<number, number>();
  const open: [number, number][] = [];
  heapPush(open, h(start), start);
  const closed = new Set<number>();
  while (open.length > 0) {
    const cur = heapPop(open)[1];
    if (closed.has(cur)) continue;
    if (cur === goal) {
      const out = [cur];
      let c = cur;
      while (came.has(c)) { c = came.get(c) as number; out.push(c); }
      return out.reverse();
    }
    closed.add(cur);
    const here = nodePos(g, cur);
    const next = ignoreOneWay ? neighborsIgnoringOneWay(g, cur) : outEdges(g, cur).map((e) => e.to);
    for (const to of next) {
      if (closed.has(to)) continue;
      const p = nodePos(g, to);
      const tg = (gScore.get(cur) as number) + Math.hypot(p.x - here.x, p.y - here.y);
      if (tg < (gScore.get(to) ?? Infinity)) {
        gScore.set(to, tg);
        came.set(to, cur);
        heapPush(open, tg + h(to), to);
      }
    }
  }
  return null;
}

/** Nearest node with no building between it and `from` (a car must not start its path on the far side of a wall); falls back to the nearest. */
function nearestVisibleNode(g: RoadGraph, from: Vec, ci: CollisionIndex): number {
  const near: { d: number; i: number }[] = [];
  for (let i = 0; i < g.xs.length; i++) {
    const d = Math.hypot((g.xs[i] as number) - from.x, (g.ys[i] as number) - from.y);
    if (d <= BOT_START_NODE_RANGE) near.push({ d, i });
  }
  near.sort((a, b) => a.d - b.d || a.i - b.i);
  for (const { i } of near.slice(0, BOT_START_NODE_TRIES)) {
    if (!segmentHitsBuilding(ci, from, { x: g.xs[i] as number, y: g.ys[i] as number })) return g.ids[i] as number;
  }
  return nearestNode(g, from);
}

/** A* over road nodes (walkers ignore one-way at once); falls back to ignoring one-way, then null. `to` is appended as the last point. */
export function findPath(g: RoadGraph, from: Vec, to: Vec, onFoot = false, ci?: CollisionIndex): Vec[] | null {
  if (g.ids.length === 0) return null;
  const s = ci ? nearestVisibleNode(g, from, ci) : nearestNode(g, from);
  const e = nearestNode(g, to);
  const ids = (onFoot ? null : astar(g, s, e, false)) ?? astar(g, s, e, true);
  if (!ids) return null;
  return [...ids.map((id) => nodePos(g, id)), { x: to.x, y: to.y }];
}

function wrap(a: number): number {
  let r = a;
  while (r > Math.PI) r -= 2 * Math.PI;
  while (r < -Math.PI) r += 2 * Math.PI;
  return r;
}

/** Bots never accelerate past BOT_MAX_SPEED_FACTOR x CAR_MAX_SPEED: positive throttle becomes 0 above it. */
export function capThrottle(speed: number, throttle: number): number {
  return speed > BOT_MAX_SPEED_FACTOR * CAR_MAX_SPEED && throttle > 0 ? 0 : throttle;
}

/** Pure pursuit: the point BOT_LOOKAHEAD_M metres along the path from the body's projection onto it (never a far vertex). */
function lookaheadPoint(body: CarBody, path: Vec[], from: number): Vec {
  const lastIdx = path.length - 1;
  if (lastIdx < 1) return path[lastIdx] as Vec;
  let bestJ = Math.min(Math.max(from - 1, 0), lastIdx - 1);
  let bestD = Infinity;
  let bestT = 0;
  for (let j = Math.max(from - 1, 0); j <= Math.min(from + 2, lastIdx - 1); j++) {
    const a = path[j]!, b = path[j + 1]!;
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 < 1e-9 ? 0 : clamp(((body.x - a.x) * dx + (body.y - a.y) * dy) / len2, 0, 1);
    const d = Math.hypot(a.x + dx * t - body.x, a.y + dy * t - body.y);
    if (d < bestD - 1e-9) { bestD = d; bestJ = j; bestT = t; }
  }
  let a = path[bestJ]!;
  let b = path[bestJ + 1]!;
  let px = a.x + (b.x - a.x) * bestT;
  let py = a.y + (b.y - a.y) * bestT;
  let left = BOT_LOOKAHEAD_M;
  for (let j = bestJ; ; ) {
    const seg = Math.hypot(b.x - px, b.y - py);
    if (seg >= left || j >= lastIdx - 1) {
      const f = seg < 1e-9 ? 1 : Math.min(1, left / seg);
      return { x: px + (b.x - px) * f, y: py + (b.y - py) * f };
    }
    left -= seg;
    j++;
    a = path[j]!;
    b = path[j + 1]!;
    px = a.x;
    py = a.y;
  }
}

export function carControl(
  body: CarBody,
  path: Vec[],
  idx: number,
): { throttle: number; steer: number; idx: number } {
  const last = path[path.length - 1];
  if (!last) return { throttle: 0, steer: 0, idx };
  let i = idx;
  while (i < path.length - 1 && Math.hypot(path[i]!.x - body.x, path[i]!.y - body.y) < 6) i++;
  const target = lookaheadPoint(body, path, i);
  const err = wrap(Math.atan2(target.y - body.y, target.x - body.x) - body.angle);
  const steer = clamp(err * 2, -1, 1);
  const abs = Math.abs(err);
  let throttle = abs < 0.5 ? 1 : abs < 1.2 ? 0.4 : 0.3;
  // A target well off the nose (tight turn or turning round) is taken slowly, never at full speed in circles.
  const turnSpeed = abs < 0.5 ? Infinity : abs < 1.2 ? BOT_TURN_SPEED_MID_FACTOR * BOT_CORNER_SPEED : BOT_TURN_SPEED_SLOW_FACTOR * BOT_CORNER_SPEED;
  if (body.speed > turnSpeed) throttle = body.speed > turnSpeed + 3 ? -1 : 0;
  if (i >= path.length - 2 && Math.hypot(last.x - body.x, last.y - body.y) < 8) throttle = body.speed > 1 ? -1 : 0;
  if (body.speed > BOT_CORNER_SPEED && cornerAhead(body, path, i)) throttle = body.speed > BOT_CORNER_SPEED + 3 ? -1 : Math.min(throttle, 0);
  return { throttle: capThrottle(body.speed, throttle), steer, idx: i };
}

/** True when a path vertex ahead turns more than BOT_CORNER_TURN_DEG and is within the distance needed to slow down to BOT_CORNER_SPEED. */
function cornerAhead(body: CarBody, path: Vec[], from: number): boolean {
  const need = 6 + (body.speed * body.speed - BOT_CORNER_SPEED * BOT_CORNER_SPEED) / (2 * CAR_BRAKE) + body.speed * 0.3;
  let along = Math.hypot(path[from]!.x - body.x, path[from]!.y - body.y);
  for (let k = from; k < path.length - 1 && along <= need; k++) {
    // The incoming direction at the first vertex is the car's own line to it (the previous node may be behind or absent).
    const a = k === from ? { x: body.x, y: body.y } : path[k - 1]!;
    const b = path[k]!, c = path[k + 1]!;
    const turn = Math.abs(wrap(Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x)));
    if (turn > (BOT_CORNER_TURN_DEG * Math.PI) / 180 && k < path.length - 2) return true;
    along += Math.hypot(c.x - b.x, c.y - b.y);
  }
  return false;
}

/** True when the segment misses buildings and every 4 m sample is walkable (off-road raster, boundary). */
export function clearLine(ci: CollisionIndex, a: Vec, b: Vec): boolean {
  if (segmentHitsBuilding(ci, a, b)) return false;
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.ceil(d / 4);
  for (let k = 1; k <= n; k++) {
    const t = k / n;
    if (isSolid(ci, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })) return false;
  }
  return true;
}

export function walkMove(
  from: Vec,
  path: Vec[],
  idx: number,
  ci: CollisionIndex,
): { move: Vec; idx: number } {
  const last = path[path.length - 1];
  if (!last) return { move: { x: 0, y: 0 }, idx };
  let i = idx;
  while (i < path.length - 1 && Math.hypot(path[i]!.x - from.x, path[i]!.y - from.y) < 2) i++;
  const dir = (p: Vec): Vec => {
    const d = Math.hypot(p.x - from.x, p.y - from.y);
    return d < 1e-6 ? { x: 0, y: 0 } : { x: (p.x - from.x) / d, y: (p.y - from.y) / d };
  };
  // Straight-line shortcut only for a short hop: sampling a long line every tick dominated the bot cost.
  if (Math.hypot(last.x - from.x, last.y - from.y) <= BOT_WALK_MAX && clearLine(ci, from, last)) return { move: dir(last), idx: i };
  return { move: dir(path[i] as Vec), idx: i };
}

export function toInput(c: { throttle: number; steer: number } | { move: Vec }, aim: number): PlayerInput {
  const base = { fire: false, aim, use: 0, start: 0, take: 0 };
  if ('move' in c) {
    return { up: c.move.y < -0.2, down: c.move.y > 0.2, left: c.move.x < -0.2, right: c.move.x > 0.2, ...base };
  }
  return { up: c.throttle > 0.1, down: c.throttle < -0.1, left: c.steer < -0.2, right: c.steer > 0.2, ...base };
}
