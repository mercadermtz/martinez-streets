import { expect, test } from 'vitest';
import { PoseHistory, reconcile, type PredPose } from '../src/predict';

const P = (x: number, y = 0, angle = 0, speed = 0): PredPose => ({ x, y, angle, speed });

// Brief semantics on the error term (server − predicted-at-ack): snap > 3 m, else blend 20 %.
test('snaps when far', () => expect(reconcile(P(0), P(0), P(5)).pose.x).toBe(5));

test('blends when close', () => {
  const r = reconcile(P(0), P(0), P(1));
  expect(r.pose.x).toBeCloseTo(0.2);
  expect(r.snapped).toBe(false);
});

test('blends angle the short way', () => {
  const r = reconcile(P(0, 0, 3.1), P(0, 0, 3.1), P(0, 0, -3.1));
  expect(r.pose.angle).toBeGreaterThan(3.1);
});

test('the error is measured against the predicted pose at the ack, not the current pose', () => {
  // We are 10 m ahead of the server, but that is exactly where we were at the acked seq: no correction.
  const r = reconcile(P(10), P(0), P(0));
  expect(r.pose.x).toBe(10);
  expect(r.snapped).toBe(false);
});

test('steady motion under a constant 150 ms lag yields ~zero correction', () => {
  const v = 22; // max car speed, m/s
  const h = new PoseHistory();
  let cur = P(0, 0, 0, v);
  let seq = 0;
  let maxCorr = 0;
  // 60 fps client, input sent every other frame (30 Hz); the server echoes the pose it reached for
  // the input sent 150 ms ago (pure lag, same physics).
  const sent: { t: number; seq: number; pose: PredPose }[] = [];
  for (let f = 1; f <= 600; f++) {
    const t = f / 60;
    cur = { ...cur, x: cur.x + v / 60 };
    if (f % 2 === 0) {
      seq++;
      h.record(seq, cur);
      sent.push({ t, seq, pose: { ...cur } });
    }
    if (f % 3 === 0) {
      const acked = [...sent].reverse().find((s) => s.t <= t - 0.15);
      const pred = acked ? h.at(acked.seq) : null;
      if (acked && pred) {
        const r = reconcile(cur, pred, acked.pose);
        maxCorr = Math.max(maxCorr, Math.abs(r.pose.x - cur.x));
        cur = { ...cur, ...r.pose, speed: cur.speed };
        h.prune(acked.seq);
      }
    }
  }
  expect(maxCorr).toBeLessThan(1e-9);
  expect(cur.x).toBeCloseTo(v * 10, 6);
});

test('a real 5 m divergence snaps (and the caller adopts the server speed)', () => {
  const h = new PoseHistory();
  h.record(7, P(100, 0, 0, 20));
  const r = reconcile(P(103, 0, 0, 20), h.at(7)!, P(95, 0, 0, 0));
  expect(r.snapped).toBe(true);
  expect(r.pose.x).toBeCloseTo(98); // current + error, keeping the 3 m we predicted since the ack
});

test('history: nearest recorded seq ≤ ack, pruning, and shifting', () => {
  const h = new PoseHistory();
  h.record(2, P(2));
  h.record(4, P(4));
  h.record(6, P(6));
  expect(h.at(1)).toBeNull();
  expect(h.at(5)?.x).toBe(4);
  h.prune(4);
  expect(h.size).toBe(1);
  expect(h.at(5)).toBeNull();
  h.shift({ x: 1, y: 2, angle: 0.5 });
  expect(h.at(6)).toEqual({ x: 7, y: 2, angle: 0.5, speed: 0 });
  for (let s = 10; s < 1000; s++) h.record(s, P(s));
  expect(h.size).toBeLessThanOrEqual(256);
  h.clear();
  expect(h.size).toBe(0);
});
