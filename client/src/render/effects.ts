import type Phaser from 'phaser';
import type { GameEvent, Vec } from '@mg/shared';
import { DEPTH, PX_PER_M } from './layers';
import { FxPool, RateSmoother, fade, isSkidding } from '../effectsMath';
import { dispatchEffects, type EffectSink } from '../effectsDispatch';

export interface FxCar { id: string; x: number; y: number; angle: number; speed: number; braking: boolean }

/**
 * Proyector mundo (metros) -> pantalla. En 2D es `mundo px, s = 1` (la cámara de Phaser hace el zoom);
 * en el modo 3D (`?threed=1`) es la proyección de MapLibre con la escala local `s` (screen px por mundo px)
 * que absorbe la perspectiva del pitch.
 */
export type ScreenProj = (mx: number, my: number) => { x: number; y: number; s: number };

const flatProj: ScreenProj = (mx, my) => ({ x: mx * PX_PER_M, y: my * PX_PER_M, s: 1 });

interface Decal { x: number; y: number; r: number; a: number; t0: number; life: number; color: number }
interface Skid { ax: number; ay: number; bx: number; by: number; t0: number }
interface Part { x: number; y: number; vx: number; vy: number; t0: number; life: number; color: number; size: number; kind: number; img: Phaser.GameObjects.Image }
interface Flash { x: number; y: number; t0: number; life: number; r: number; kind: number; angle: number }

const P_BLOOD = 0, P_SPARK = 1, P_DEBRIS = 2, P_FIRE = 3, P_SMOKE = 4;
const F_MUZZLE = 0, F_BLAST = 1, F_RING = 2;
const BLOOD_LIFE = 8000, POOL_LIFE = 15000, SCORCH_LIFE = 20000, SKID_LIFE = 10000;
const MAX_BURNING = 8;
const SKID_STEP = 1.5;
/** Decals (blood, pools, scorch, skids) fade over seconds: redrawing them 10x/s is visually identical to every frame. */
const DECAL_REDRAW_MS = 100;
const SOFT_TEX = 'fx_soft';
const SOFT_R = 16;

/** Muzzle flashes, blood, sparks, skids, fire, explosions, shake. Pooled; nothing allocates per frame. */
export class EffectsLayer {
  /** Resolves a player/car id to a world position (set by the scene); used for events without coordinates. */
  locate: (id: string) => Vec | null = () => null;
  private readonly under: Phaser.GameObjects.Graphics;
  private readonly over: Phaser.GameObjects.Graphics;
  private readonly blood = new FxPool<Decal>(40, () => ({ x: 0, y: 0, r: 0, a: 0, t0: 0, life: 0, color: 0 }));
  private readonly pools = new FxPool<Decal>(10, () => ({ x: 0, y: 0, r: 0, a: 0, t0: 0, life: 0, color: 0 }));
  private readonly scorch = new FxPool<Decal>(8, () => ({ x: 0, y: 0, r: 0, a: 0, t0: 0, life: 0, color: 0 }));
  private readonly skids = new FxPool<Skid>(60, () => ({ ax: 0, ay: 0, bx: 0, by: 0, t0: 0 }));
  /** Short-lived particles are pooled Images of one pre-rendered disc texture (cheap sprite batch, no per-frame triangulation). */
  private readonly parts = new FxPool<Part>(200, () => ({
    x: 0, y: 0, vx: 0, vy: 0, t0: 0, life: 0, color: 0, size: 0, kind: 0,
    img: this.scene.add.image(0, 0, SOFT_TEX).setDepth(DEPTH.EFFECTS).setVisible(false),
  }));
  private readonly flashes = new FxPool<Flash>(24, () => ({ x: 0, y: 0, t0: 0, life: 0, r: 0, kind: 0, angle: 0 }));
  /** Last known car poses (seen[] marks presence in the latest update). */
  private readonly poses = new Map<string, { x: number; y: number; angle: number; rate: RateSmoother; mx: number; my: number; seen: number }>();
  private readonly burning = new Map<string, number>();
  private readonly lastHit = new Map<string, Vec>();
  private readonly smokeAt = new Map<string, number>();
  private now = 0;
  private decalAt = -Infinity;
  private gen = 0;
  private readonly noShake: boolean;
  private readonly debug: boolean;
  /** Last 20 camera shakes started (exposed as `window.__fx.shakes` under ?debug=1). */
  readonly shakeLog: { px: number; ms: number }[] = [];

  constructor(private readonly scene: Phaser.Scene, private readonly proj: ScreenProj = flatProj) {
    this.under = scene.add.graphics().setDepth(DEPTH.DECALS);
    this.over = scene.add.graphics().setDepth(DEPTH.EFFECTS);
    if (!scene.textures.exists(SOFT_TEX)) {
      const g = scene.add.graphics().fillStyle(0xffffff, 1).fillCircle(SOFT_R, SOFT_R, SOFT_R);
      g.generateTexture(SOFT_TEX, SOFT_R * 2, SOFT_R * 2);
      g.destroy();
    }
    const q = new URLSearchParams(location.search);
    this.noShake = q.get('noshake') === '1';
    this.debug = q.get('debug') === '1';
  }

  activeCount(): number {
    return this.blood.active() + this.pools.active() + this.scorch.active() + this.skids.active()
      + this.parts.active() + this.flashes.active();
  }

  onEvents(events: GameEvent[], meId: string, mePos: Vec, myCarId?: string): void {
    dispatchEffects(events, meId, mePos, myCarId, this.sink);
  }

  private readonly sink: EffectSink = {
    lastHit: this.lastHit,
    locate: (id) => this.locate(id),
    muzzle: (x, y, a) => this.flash(F_MUZZLE, x, y, 60, 1.2, a),
    blood: (x, y, cause) => {
      this.burst(P_BLOOD, x, y, 7, 0xb3202a, 250, 6);
      this.splat(this.blood, x, y, cause === 'pistol' ? 0.7 : 0.9, BLOOD_LIFE, 0x8f1018);
    },
    pool: (x, y) => this.splat(this.pools, x, y, 1.5, POOL_LIFE, 0x7a0d14),
    sparks: (x, y) => this.burst(P_SPARK, x, y, 5, 0xffd24a, 300, 9),
    burning: (id) => { if (this.burning.size < MAX_BURNING || this.burning.has(id)) this.burning.set(id, this.now); },
    explosion: (id, x, y) => {
      this.burning.delete(id);
      this.flash(F_BLAST, x, y, 150, 6, 0);
      this.burst(P_DEBRIS, x, y, 14, 0x3a3835, 700, 14);
      this.splat(this.scorch, x, y, 3.2, SCORCH_LIFE, 0x1a1816);
    },
    ring: (x, y) => this.flash(F_RING, x, y, 400, 4, 0),
    shake: (s) => this.shake(s),
  };

  update(now: number, cars: Iterable<FxCar>): void {
    const dt = this.now === 0 ? 0 : Math.min(0.1, (now - this.now) / 1000);
    this.now = now;
    const gen = ++this.gen;
    for (const c of cars) {
      const prev = this.poses.get(c.id);
      if (prev) {
        const ang = prev.rate.update(c.angle, dt);
        const d = Math.hypot(c.x - prev.mx, c.y - prev.my);
        if (isSkidding(c.speed, c.braking, ang) && d >= SKID_STEP) {
          const ca = Math.cos(c.angle), sa = Math.sin(c.angle);
          for (const side of [-0.9, 0.9]) {
            this.skids.spawn((s) => {
              // Puntos en metros (el proyector los lleva a pantalla al dibujar).
              s.ax = prev.mx - sa * side - ca * 1.4; s.ay = prev.my + ca * side - sa * 1.4;
              s.bx = c.x - sa * side - ca * 1.4; s.by = c.y + ca * side - sa * 1.4; s.t0 = now;
            });
          }
          prev.mx = c.x; prev.my = c.y;
        } else if (d >= SKID_STEP) { prev.mx = c.x; prev.my = c.y; }
        prev.x = c.x; prev.y = c.y; prev.angle = c.angle; prev.seen = gen;
      } else {
        this.poses.set(c.id, { x: c.x, y: c.y, angle: c.angle, rate: new RateSmoother(c.angle), mx: c.x, my: c.y, seen: gen });
      }
    }
    for (const [id, p] of this.poses) if (p.seen !== gen) { this.poses.delete(id); this.burning.delete(id); this.smokeAt.delete(id); }

    // Fire + smoke from burning cars.
    for (const [id, last] of this.burning) {
      const p = this.poses.get(id);
      if (!p || now - last < 60) continue;
      const smoke = now - (this.smokeAt.get(id) ?? 0) >= 150;
      if (smoke) this.smokeAt.set(id, now);
      this.burning.set(id, now);
      this.part(P_FIRE, p.x + (Math.random() - 0.5) * 2, p.y + (Math.random() - 0.5), 0, -2 - Math.random() * 2, 350, 0xff7a1a, 5);
      if (smoke) this.part(P_SMOKE, p.x, p.y, (Math.random() - 0.5) * 2, -1.5, 1400, 0x666666, 10);
    }

    this.decay(now, dt);
    this.draw(now);
  }

  private decay(now: number, dt: number): void {
    this.blood.sweep((d) => now - d.t0 < d.life);
    this.pools.sweep((d) => now - d.t0 < d.life);
    this.scorch.sweep((d) => now - d.t0 < d.life);
    this.skids.sweep((s) => now - s.t0 < SKID_LIFE);
    this.flashes.sweep((f) => now - f.t0 < f.life);
    this.parts.sweep((p) => { const alive = now - p.t0 < p.life; if (!alive) p.img.setVisible(false); return alive; });
    if (dt > 0) this.parts.each((p) => { p.x += p.vx * dt; p.y += p.vy * dt; if (p.kind !== P_SMOKE) { p.vx *= 0.94; p.vy *= 0.94; } });
  }

  private draw(now: number): void {
    if (now - this.decalAt >= DECAL_REDRAW_MS) {
      this.decalAt = now;
      this.drawDecals(now);
    }
    this.drawOver(now);
  }

  private drawDecals(now: number): void {
    const u = this.under.clear();
    this.scorch.each((d) => {
      const p = this.proj(d.x, d.y);
      u.fillStyle(d.color, 0.55 * fade(now, d.t0, d.life)).fillCircle(p.x, p.y, d.r * PX_PER_M * p.s);
    });
    this.skids.each((s) => {
      const a = this.proj(s.ax, s.ay), b = this.proj(s.bx, s.by);
      u.lineStyle(Math.max(1, 2 * Math.min(a.s, b.s)), 0x1c1b19, 0.5 * fade(now, s.t0, SKID_LIFE)).lineBetween(a.x, a.y, b.x, b.y);
    });
    this.blood.each((d) => this.drawSplat(u, d, now));
    this.pools.each((d) => this.drawSplat(u, d, now));
  }

  private drawOver(now: number): void {
    const o = this.over.clear();
    this.flashes.each((f) => {
      const k = (now - f.t0) / f.life;
      if (f.kind === F_MUZZLE) {
        // Vértices en metros, proyectados por separado (el pitch los comprime).
        const tip = this.proj(f.x + Math.cos(f.angle) * 2.2, f.y + Math.sin(f.angle) * 2.2);
        const l = this.proj(f.x + Math.cos(f.angle + 1.6) * 0.5, f.y + Math.sin(f.angle + 1.6) * 0.5);
        const r = this.proj(f.x + Math.cos(f.angle - 1.6) * 0.5, f.y + Math.sin(f.angle - 1.6) * 0.5);
        o.fillStyle(0xfff2a8, 1 - k).fillTriangle(tip.x, tip.y, l.x, l.y, r.x, r.y);
      } else if (f.kind === F_BLAST) {
        const p = this.proj(f.x, f.y);
        o.fillStyle(0xfff0c0, 0.9 * (1 - k)).fillCircle(p.x, p.y, f.r * PX_PER_M * p.s * (0.5 + 0.5 * k));
      } else {
        const p = this.proj(f.x, f.y);
        o.lineStyle(Math.max(1, 3 * p.s), 0xf2b705, 1 - k).strokeCircle(p.x, p.y, f.r * PX_PER_M * p.s * (0.2 + 0.8 * k));
      }
    });
    this.parts.each((p) => {
      const k = (now - p.t0) / p.life;
      const r = p.kind === P_SMOKE ? p.size * (1 + k) : p.size * (p.kind === P_FIRE ? 1 - 0.5 * k : 1);
      const s = this.proj(p.x, p.y);
      p.img.setPosition(s.x, s.y).setScale((r * s.s) / SOFT_R).setAlpha(p.kind === P_SMOKE ? 0.12 * (1 - k) : 1 - k);
    });
  }

  private drawSplat(g: Phaser.GameObjects.Graphics, d: Decal, now: number): void {
    const al = 0.8 * fade(now, d.t0, d.life);
    const p = this.proj(d.x, d.y);
    const r = d.r * PX_PER_M * p.s;
    g.fillStyle(d.color, al).fillCircle(p.x, p.y, r);
    for (let i = 0; i < 3; i++) {
      const a = d.a + i * 2.1;
      g.fillCircle(p.x + Math.cos(a) * r * 1.1, p.y + Math.sin(a) * r * 1.1, r * 0.45);
    }
  }

  private splat(pool: FxPool<Decal>, x: number, y: number, r: number, life: number, color: number): void {
    pool.spawn((d) => { d.x = x; d.y = y; d.r = r; d.a = (x * 7 + y * 13) % 6.28; d.t0 = this.now; d.life = life; d.color = color; });
  }

  private flash(kind: number, x: number, y: number, life: number, r: number, angle: number): void {
    this.flashes.spawn((f) => { f.x = x; f.y = y; f.t0 = this.now; f.life = life; f.r = r; f.kind = kind; f.angle = angle; });
  }

  private part(kind: number, x: number, y: number, vx: number, vy: number, life: number, color: number, size: number): void {
    this.parts.spawn((p) => { p.kind = kind; p.x = x; p.y = y; p.vx = vx; p.vy = vy; p.t0 = this.now; p.life = life; p.color = color; p.size = size; p.img.setTint(color).setVisible(true); });
  }

  private burst(kind: number, x: number, y: number, n: number, color: number, life: number, speed: number): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = speed * (0.4 + Math.random() * 0.6);
      this.part(kind, x, y, Math.cos(a) * v, Math.sin(a) * v, life, color, kind === P_DEBRIS ? 3 : 2);
    }
  }

  private shake(s: { px: number; ms: number } | null): void {
    if (!s || this.noShake) return;
    if (this.debug) {
      this.shakeLog.push({ px: s.px, ms: s.ms });
      if (this.shakeLog.length > 20) this.shakeLog.shift();
    }
    const cam = this.scene.cameras.main;
    cam.shake(s.ms, s.px / cam.width);
  }
}
