export type Pose = { x: number; y: number; angle: number };

/** Remote entities are drawn this far in the past, so two snapshots usually bracket the render time. */
export const INTERP_DELAY_MS = 75;
const MAX_SNAPSHOTS = 32;

/** Wraps an angle difference into (-π, π]. */
export function angleDiff(from: number, to: number): number {
  let d = (to - from) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  else if (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

/** Timestamped poses of one remote entity; samples them `INTERP_DELAY_MS` in the past. */
export class SnapshotBuffer {
  private times: number[] = [];
  private poses: Pose[] = [];

  get size(): number {
    return this.times.length;
  }

  push(t: number, s: Pose): void {
    // Out-of-order or duplicate timestamps would break the bracketing search.
    const last = this.times[this.times.length - 1];
    if (last !== undefined && t <= last) {
      this.poses[this.poses.length - 1] = { x: s.x, y: s.y, angle: s.angle };
      return;
    }
    this.times.push(t);
    this.poses.push({ x: s.x, y: s.y, angle: s.angle });
    if (this.times.length > MAX_SNAPSHOTS) {
      this.times.shift();
      this.poses.shift();
    }
  }

  /** Pose at render time `t - INTERP_DELAY_MS`: linear position, shortest-arc angle, clamped to the buffered range. */
  sample(t: number): Pose {
    const rt = t - INTERP_DELAY_MS;
    const n = this.times.length;
    const first = this.poses[0];
    if (!first) return { x: 0, y: 0, angle: 0 };
    if (rt <= this.times[0]!) return { ...first };
    for (let i = n - 1; i > 0; i--) {
      const t0 = this.times[i - 1]!;
      const t1 = this.times[i]!;
      if (rt >= t0 && rt <= t1) {
        const a = this.poses[i - 1]!;
        const b = this.poses[i]!;
        const k = (rt - t0) / (t1 - t0);
        return {
          x: a.x + (b.x - a.x) * k,
          y: a.y + (b.y - a.y) * k,
          angle: a.angle + angleDiff(a.angle, b.angle) * k,
        };
      }
    }
    return { ...this.poses[n - 1]! };
  }
}
