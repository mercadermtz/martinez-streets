import {
  CAR_RADIUS, PATCH_MS, WALKER_RADIUS, inputToCarControl, inputToMove, resolveCircle, stepCar, stepWalker,
  type CarBody, type GameEvent, type GameMap, type PlayerInput,
} from '@mg/shared';
import { SnapshotBuffer, type Pose } from './interp';
import { PoseHistory, pushOutOfCircles, reconcile, type PredPose } from './predict';
import { InputSender, type CityRoom } from './net';
import { KICK_CLOSE } from './screens/onboarding';

const MAX_QUEUED_EVENTS = 256;
/** colyseus close code of a consented leave (CloseCode.CONSENTED); anything else is a drop. */
const CONSENTED_CLOSE = 4000;
/** Our car's speed is scaled by this on contact with another car (the server halves/exchanges speeds). */
const CAR_CONTACT_SPEED_SCALE = 0.5;

export type SessionStatus = 'reconnecting' | 'online' | 'closed';
export interface SessionOptions {
  /** Rejoins with `room.reconnectionToken`; without it a drop simply closes the session. */
  reconnect?: (token: string) => Promise<CityRoom>;
  onStatus?: (s: SessionStatus) => void;
}

/**
 * Client view of the authoritative room: interpolation buffers for everyone else, a locally
 * predicted pose for our own avatar (walker, or the car we drive). Rendering lives in the scene.
 */
export class OnlineSession {
  readonly players = new Map<string, SnapshotBuffer>();
  readonly cars = new Map<string, SnapshotBuffer>();
  /** Our predicted pose; while driving it is the car's pose. */
  readonly me: Pose = { x: 0, y: 0, angle: 0 };
  /** Our predicted car while driving, else null. */
  myCar: (CarBody & { id: string }) | null = null;
  /** Set once the first state with our player has arrived. */
  ready = false;
  /** Received events not yet consumed (bounded; the HUD drains it via `drainEvents`). */
  private events: GameEvent[] = [];
  /** Set once the room is left for good: no more sending or predicting. */
  closed = false;
  /** Connection dropped; trying to rejoin within the server's grace. Nothing is sent meanwhile. */
  reconnecting = false;
  /** The room we are in; replaced by the reconnected room after a drop. */
  room: CityRoom;
  /** Adopt the server pose on the next patch (after a reconnection). */
  private resync = false;
  /** Our `alive` in the previous patch, to catch the respawn transition. */
  private wasAlive = true;
  /** Last input sampled by `update` (debug/HUD). */
  lastInput: PlayerInput | null = null;
  private sender: InputSender;
  /** Last authoritative pose of our avatar (car pose while driving) and the input seq it reflects. */
  private target: (PredPose & { ack: number }) | null = null;
  /** Our predicted pose at each sent seq; cleared whenever we snap to a new avatar (car change). */
  readonly history = new PoseHistory();
  private lastReconcile = 0;
  /** Reconcile diagnostics (read via `window.__net.stats` under ?debug=1). */
  readonly stats = { reconciles: 0, snaps: [] as { local: number; server: number; err: number }[], maxBlend: 0, minAlong: 0 };

  constructor(room: CityRoom, private readonly map: GameMap, private readonly opts: SessionOptions = {}) {
    this.room = room;
    this.sender = new InputSender(room);
    this.attach(room);
  }

  /**
   * Listens to `room`. The first room is current at once; a reconnected room becomes current only
   * when its first full state (with the maps) has arrived, so the scene and HUD never read an empty
   * state; until then we stay `reconnecting` on the old room's last state.
   */
  private attach(room: CityRoom): void {
    if (this.room === room) this.sender.setRoom(room);
    room.onStateChange(() => {
      if (room !== this.room) {
        if (this.closed || !room.state.players || !room.state.cars) return;
        this.room = room;
        this.sender.setRoom(room);
        this.reconnecting = false;
        this.resync = true;
        this.target = null;
        this.history.clear();
        this.opts.onStatus?.('online');
      }
      this.onPatch(performance.now());
    });
    room.onMessage('events', (ev: GameEvent[]) => {
      if (room !== this.room) return;
      this.events.push(...ev);
      if (this.events.length > MAX_QUEUED_EVENTS) this.events.splice(0, this.events.length - MAX_QUEUED_EVENTS);
    });
    room.onLeave((code: number) => this.onLeave(room, code));
  }

  /** A consented leave closes; a drop rejoins via `opts.reconnect` (same session id), else closes. */
  private onLeave(room: CityRoom, code: number): void {
    if (room !== this.room || this.closed || this.reconnecting) return;
    const reconnect = this.opts.reconnect;
    if (code === CONSENTED_CLOSE || code === KICK_CLOSE || !reconnect) {
      this.close();
      return;
    }
    this.reconnecting = true;
    this.opts.onStatus?.('reconnecting');
    reconnect(room.reconnectionToken).then((r) => this.attach(r), () => this.close());
  }

  private close(): void {
    this.reconnecting = false;
    this.closed = true;
    this.opts.onStatus?.('closed');
  }

  /** Returns and clears the events received since the last call. */
  drainEvents(): GameEvent[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  get sessionId(): string {
    return this.room.sessionId;
  }

  private onPatch(now: number): void {
    const s = this.room.state;
    if (!s.players || !s.cars) return;
    const seenP = new Set<string>();
    const seenC = new Set<string>();
    s.players.forEach((p, id) => {
      seenP.add(id);
      let b = this.players.get(id);
      if (!b) this.players.set(id, (b = new SnapshotBuffer()));
      b.push(now, p);
    });
    s.cars.forEach((c, id) => {
      seenC.add(id);
      let b = this.cars.get(id);
      if (!b) this.cars.set(id, (b = new SnapshotBuffer()));
      b.push(now, c);
    });
    for (const id of this.players.keys()) if (!seenP.has(id)) this.players.delete(id);
    for (const id of this.cars.keys()) if (!seenC.has(id)) this.cars.delete(id);

    const sp = s.players.get(this.sessionId);
    if (!sp) {
      this.resync = true; // the avatar left the sim (crew left): adopt the server pose when it is back
      return;
    }
    const car = sp.carId === '' ? undefined : s.cars.get(sp.carId);
    const carChanged = (this.myCar?.id ?? '') !== (car ? sp.carId : '');
    const respawned = sp.alive && !this.wasAlive;
    this.wasAlive = sp.alive;
    if (!this.ready || carChanged || !sp.alive || respawned || this.resync) {
      // Enter / exit / jacked / dead / respawned / reconnected / first state: adopt the server's pose outright.
      this.resync = false;
      this.myCar = car ? { id: sp.carId, x: car.x, y: car.y, angle: car.angle, speed: car.speed } : null;
      this.setMe(car ?? sp);
      this.target = null;
      this.history.clear();
      this.ready = true;
      return;
    }
    this.target = car
      ? { x: car.x, y: car.y, angle: car.angle, speed: car.speed, ack: sp.ackSeq }
      : { x: sp.x, y: sp.y, angle: sp.angle, speed: 0, ack: sp.ackSeq };
  }

  /**
   * Seq-acked reconciliation, run every PATCH_MS (Colyseus sends nothing while state is unchanged):
   * compares the server pose for `ackSeq` with what we predicted when we sent that seq, corrects the
   * current pose by that error (whole if > 3 m, else 20 %), shifts the pending history by the same
   * amount and drops history ≤ ackSeq. Latency alone produces no correction.
   */
  private reconcileNow(): void {
    const t = this.target;
    if (!t) return;
    const pred = this.history.at(t.ack);
    if (!pred) return; // nothing recorded for this ack (or already reconciled)
    const cur: PredPose = this.myCar ?? { ...this.me, speed: 0 };
    // Walkers face the local aim; their angle is not reconciled.
    const server = this.myCar ? t : { ...t, angle: pred.angle };
    const r = reconcile(cur, pred, server);
    const d = { x: r.pose.x - cur.x, y: r.pose.y - cur.y, angle: r.pose.angle - cur.angle };
    const st = this.stats;
    const mag = Math.hypot(d.x, d.y);
    st.reconciles++;
    if (r.snapped) st.snaps.push({ local: cur.speed, server: t.speed, err: mag });
    else st.maxBlend = Math.max(st.maxBlend, mag);
    st.minAlong = Math.min(st.minAlong, d.x * Math.cos(cur.angle) + d.y * Math.sin(cur.angle));
    if (this.myCar) {
      this.myCar.x = r.pose.x;
      this.myCar.y = r.pose.y;
      this.myCar.angle = r.pose.angle;
      if (r.snapped) this.myCar.speed = t.speed;
      this.setMe(this.myCar);
    } else {
      this.me.x = r.pose.x;
      this.me.y = r.pose.y;
    }
    this.history.prune(t.ack);
    this.history.shift(d);
  }

  /** Interpolated poses of every car but our own (what we see is what we collide with). */
  private otherCarPoses(now: number): Pose[] {
    const out: Pose[] = [];
    const mine = this.myCar?.id;
    for (const [id, b] of this.cars) if (id !== mine && b.size > 0) out.push(b.sample(now));
    return out;
  }

  private setMe(p: Pose): void {
    this.me.x = p.x;
    this.me.y = p.y;
    this.me.angle = p.angle;
  }

  /** Per frame: advance our own avatar with the shared physics, then send input (rate-limited) and record the pose for its seq. */
  update(input: PlayerInput, dt: number, now: number): void {
    if (this.closed || this.reconnecting) return;
    this.lastInput = input;
    const sp = this.ready ? this.room.state.players.get(this.sessionId) : undefined;
    const predicting = this.ready && !(sp && !sp.alive);
    if (predicting) {
      if (now - this.lastReconcile >= PATCH_MS) {
        this.lastReconcile = now;
        this.reconcileNow();
      }
      const others = this.otherCarPoses(now);
      if (this.myCar) {
        stepCar(this.myCar, inputToCarControl(input), dt, this.map.collision);
        if (pushOutOfCircles(this.myCar, 2 * CAR_RADIUS, others)) this.myCar.speed *= CAR_CONTACT_SPEED_SCALE;
        this.setMe(this.myCar);
      } else {
        stepWalker(this.me, inputToMove(input), dt, this.map.collision);
        if (pushOutOfCircles(this.me, CAR_RADIUS + WALKER_RADIUS, others)) {
          const out = resolveCircle(this.map.collision, this.me, WALKER_RADIUS);
          this.me.x = out.x;
          this.me.y = out.y;
        }
        this.me.angle = input.aim;
      }
    }
    const seq = this.sender.tick(input, now);
    if (seq !== null && predicting) this.history.record(seq, this.myCar ?? { ...this.me, speed: 0 });
  }
}
