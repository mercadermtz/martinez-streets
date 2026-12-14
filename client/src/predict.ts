import { angleDiff } from './interp';

/** Beyond this error (m) the prediction is snapped by the whole error. */
export const SNAP_DIST = 3;
/** Share of the error corrected per reconcile. */
export const BLEND = 0.2;
/** Seqs kept; ~8.5 s of history at 30 Hz, far beyond any sane RTT. */
const MAX_HISTORY = 256;

/** Our own predicted pose; `speed` is the car speed while driving (0 on foot). */
export type PredPose = { x: number; y: number; angle: number; speed: number };
type Pose = { x: number; y: number; angle: number };

/**
 * Seq-acked reconciliation. `predicted` is our own pose as recorded when we sent the input the
 * server last applied (`ackSeq`); `server` is the authoritative pose after applying it. The error
 * `server − predicted` (angle on the shortest arc) is what the prediction got wrong, independent
 * of latency. If it exceeds SNAP_DIST the whole error is added to `current`, else BLEND of it.
 */
export function reconcile(current: Pose, predicted: Pose, server: Pose): { pose: Pose; snapped: boolean } {
  const ex = server.x - predicted.x;
  const ey = server.y - predicted.y;
  const ea = angleDiff(predicted.angle, server.angle);
  const snapped = Math.hypot(ex, ey) > SNAP_DIST;
  const k = snapped ? 1 : BLEND;
  return { pose: { x: current.x + ex * k, y: current.y + ey * k, angle: current.angle + ea * k }, snapped };
}

/**
 * Pushes `p` (in place) out of every circle centred at `centers` so it ends at least `minDist` from
 * each (a body exactly on a centre goes out along +x). Returns whether there was any contact. Used
 * to keep our predicted walker/car out of other cars, like the server's push-apart.
 */
export function pushOutOfCircles(p: { x: number; y: number }, minDist: number, centers: Iterable<{ x: number; y: number }>): boolean {
  let hit = false;
  for (const c of centers) {
    let dx = p.x - c.x;
    let dy = p.y - c.y;
    if (Math.abs(dx) >= minDist || Math.abs(dy) >= minDist) continue;
    const d = Math.hypot(dx, dy);
    if (d >= minDist) continue;
    if (d < 1e-6) { dx = 1; dy = 0; } else { dx /= d; dy /= d; }
    p.x = c.x + dx * minDist;
    p.y = c.y + dy * minDist;
    hit = true;
  }
  return hit;
}

/** Our predicted pose at each sent input seq (ascending). */
export class PoseHistory {
  private seqs: number[] = [];
  private poses: PredPose[] = [];

  get size(): number {
    return this.seqs.length;
  }

  record(seq: number, p: PredPose): void {
    this.seqs.push(seq);
    this.poses.push({ x: p.x, y: p.y, angle: p.angle, speed: p.speed });
    if (this.seqs.length > MAX_HISTORY) {
      this.seqs.shift();
      this.poses.shift();
    }
  }

  /** Pose recorded at the nearest seq ≤ `ack`, or null if none is left. */
  at(ack: number): PredPose | null {
    for (let i = this.seqs.length - 1; i >= 0; i--) if (this.seqs[i]! <= ack) return this.poses[i]!;
    return null;
  }

  /** Drops every entry with seq ≤ `ack` (already reconciled). */
  prune(ack: number): void {
    let n = 0;
    while (n < this.seqs.length && this.seqs[n]! <= ack) n++;
    this.seqs.splice(0, n);
    this.poses.splice(0, n);
  }

  /** Applies a correction to the not-yet-acked entries, so the next ack does not correct it twice. */
  shift(d: Pose): void {
    for (const p of this.poses) {
      p.x += d.x;
      p.y += d.y;
      p.angle += d.angle;
    }
  }

  clear(): void {
    this.seqs = [];
    this.poses = [];
  }
}
