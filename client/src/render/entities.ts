import Phaser from 'phaser';
import { DEPTH, PX_PER_M } from './layers';
import type { Pose } from '../interp';
import { bob, type BodyKey, type Pose as WalkerPose } from '../walkerLook';
import { BOT_LABEL_CSS } from '../combatMath';
import { CAR_LAYERS, type CarModel } from '../carLook';
import { CAR_TEX_SCALE, carSize, carTextureKey } from './carArt';

/** Sprite size (source images face east and are ~43 px across the shoulders): 3 m, bigger than life, as in classic top-down games. */
const SPRITE_H_M = 3;
/** Ring: 1.24 x the sprite radius; 3 screen px at the on-foot zoom of 2 (1.5 world px), 4 for the local player. */
const RING_R = 1.24 * 0.5 * SPRITE_H_M * PX_PER_M;
const RING_PX = 1.5;
const RING_LOCAL_PX = 2;
const DEAD_TINT = 0x666666;
const DEAD_POOL = 0x6e1010;
const FLICKER_MS = 90;
const FLICKER = [0xff8a1f, 0xffc247];
/** Name tag height above the walker's centre, metres. */
const LABEL_UP_M = 1.7;

export interface WalkerLook { body: BodyKey; pose: WalkerPose; ring: number | null; local: boolean; dead: boolean }
interface WalkerView {
  box: Phaser.GameObjects.Container;
  pool: Phaser.GameObjects.Graphics;
  ring: Phaser.GameObjects.Graphics;
  img: Phaser.GameObjects.Image;
  label: Phaser.GameObjects.Text;
  key: string;
  tex: string;
  /** Metres walked so far (drives the bob) and the last position it was measured from. */
  dist: number;
  lx: number;
  ly: number;
}
/** What a car is drawn as: model + body colour from `carModel(id)`, `stripe` = driver's ring colour (humans with a crew only). */
export interface CarLook { model: CarModel; body: number; stripe: number | null }
interface CarView {
  box: Phaser.GameObjects.Container;
  deco: Phaser.GameObjects.Graphics;
  stripe: Phaser.GameObjects.Graphics;
  fire: Phaser.GameObjects.Graphics;
  img: Phaser.GameObjects.Image;
  key: string;
  flame: number;
}

/** Phaser texture key of a person sprite (loaded in CityScene.preload from /sprites/people/). */
export const textureKey = (body: BodyKey, pose: WalkerPose): string => `p_${body}_${pose}`;

/**
 * Pure-drawn (Graphics) visuals for networked players and cars. Everything is keyed by entity
 * id; `prune` removes views whose entity is gone.
 */
export class EntityLayer {
  private cars = new Map<string, CarView>();
  private walkers = new Map<string, WalkerView>();

  constructor(private readonly scene: Phaser.Scene) {}

  /**
   * A cached model texture rotated to the car angle (linear filtering); a human driver adds a roof stripe and a ground ring
   * in their colour. `burning` cars get today's orange flicker drawn over the body.
   */
  car(id: string, pose: Pose, look: CarLook, burning: boolean, now: number): void {
    let v = this.cars.get(id);
    if (!v) {
      const deco = this.scene.add.graphics();
      const img = this.scene.add.image(0, 0, carTextureKey(this.scene, look.model, look.body)).setScale(CAR_TEX_SCALE);
      const stripe = this.scene.add.graphics();
      const fire = this.scene.add.graphics();
      const layers = { ring: deco, body: img, stripe, fire };
      v = { box: this.scene.add.container(0, 0, CAR_LAYERS.map((k) => layers[k])).setDepth(DEPTH.CARS), deco, stripe, fire, img, key: '', flame: -1 };
      this.cars.set(id, v);
    }
    const key = `${look.model}|${look.body}|${look.stripe}`;
    if (key !== v.key) {
      v.key = key;
      v.img.setTexture(carTextureKey(this.scene, look.model, look.body));
      v.deco.clear();
      v.stripe.clear();
      if (look.stripe !== null) {
        const { l, w } = carSize(look.model);
        const pad = 0.35 * PX_PER_M;
        v.deco.lineStyle(RING_PX * 1.5, look.stripe, 0.9).strokeRoundedRect((-l * PX_PER_M) / 2 - pad, (-w * PX_PER_M) / 2 - pad, l * PX_PER_M + 2 * pad, w * PX_PER_M + 2 * pad, 1.1 * PX_PER_M);
        v.stripe.fillStyle(look.stripe, 1).fillRect(-0.6 * PX_PER_M, -0.2 * PX_PER_M, 0.9 * PX_PER_M, 0.4 * PX_PER_M);
      }
    }
    const f = burning ? Math.floor(now / FLICKER_MS) % 2 : -1;
    if (f !== v.flame) {
      v.flame = f;
      v.fire.clear();
      if (f >= 0) {
        const { l, w } = carSize(look.model);
        v.fire.fillStyle(FLICKER[f]!, 0.7).fillRoundedRect((-l * PX_PER_M) / 2, (-w * PX_PER_M) / 2, l * PX_PER_M, w * PX_PER_M, 0.6 * PX_PER_M);
      }
    }
    v.box.setPosition(pose.x * PX_PER_M, pose.y * PX_PER_M).setRotation(pose.angle).setVisible(true);
  }

  hideCar(id: string): void {
    this.cars.get(id)?.box.setVisible(false);
  }

  /**
   * On foot: a Kenney sprite (3 m tall, rotated to the facing angle, linear filtering) in a crew/gang ring, with walk bob
   * and a name tag. Dead = the stand sprite at 40 % brightness and 70 % opacity over a dark-red pool.
   */
  walker(id: string, pose: Pose, name: string, look: WalkerLook, bot = false): void {
    let v = this.walkers.get(id);
    if (!v) {
      const pool = this.scene.add.graphics();
      const ring = this.scene.add.graphics();
      const img = this.scene.add.image(0, 0, textureKey(look.body, 'stand'));
      // The name tag is its own object so it draws above buildings (the body may sit under a roof).
      const label = this.scene.add
        .text(0, 0, name, { fontFamily: 'sans-serif', fontSize: '12px', color: '#222' })
        .setOrigin(0.5)
        .setDepth(DEPTH.NAME_TAGS);
      v = { box: this.scene.add.container(0, 0, [pool, ring, img]).setDepth(DEPTH.WALKERS), pool, ring, img, label, key: '', tex: '', dist: 0, lx: pose.x, ly: pose.y };
      this.walkers.set(id, v);
    }
    // setColor re-rasterizes the text every call; only touch it on change (setText already checks).
    v.label.setText(name);
    const labelColor = look.dead ? '#777' : bot ? BOT_LABEL_CSS : '#222';
    if (v.label.style.color !== labelColor) v.label.setColor(labelColor);
    const key = `${look.dead ? 'x' : 'a'}${look.ring}${look.local ? 'L' : ''}`;
    if (key !== v.key) {
      v.key = key;
      v.pool.clear();
      v.ring.clear();
      if (look.dead) {
        v.pool.fillStyle(DEAD_POOL, 0.55).fillEllipse(0, 0, 1.9 * PX_PER_M, 1.4 * PX_PER_M);
      } else {
        if (look.ring !== null) v.ring.lineStyle(look.local ? RING_LOCAL_PX : RING_PX, look.ring, 1).strokeCircle(0, 0, RING_R);
      }
    }
    const tex = textureKey(look.body, look.dead ? 'stand' : look.pose);
    if (tex !== v.tex) { v.tex = tex; v.img.setTexture(tex); }
    // Distance walked drives the bob; a jump (respawn, teleport) is not walking.
    const step = Math.hypot(pose.x - v.lx, pose.y - v.ly);
    if (step < 3) v.dist += step;
    v.lx = pose.x;
    v.ly = pose.y;
    const b = look.dead ? { scale: 1, angle: 0 } : bob(v.dist);
    const k = (SPRITE_H_M * PX_PER_M) / v.img.height;
    v.img.setScale(k * b.scale).setRotation(pose.angle + b.angle);
    if (look.dead) v.img.setTint(DEAD_TINT).setAlpha(0.7);
    else v.img.clearTint().setAlpha(1);
    v.box.setPosition(pose.x * PX_PER_M, pose.y * PX_PER_M).setVisible(true);
    v.label.setPosition(pose.x * PX_PER_M, (pose.y - LABEL_UP_M) * PX_PER_M).setVisible(true);
  }

  /** Debug probe: what a walker is drawn as right now (null = no view). */
  probeWalker(id: string): { tex: string; tint: number; alpha: number; ring: string; visible: boolean } | null {
    const v = this.walkers.get(id);
    return v ? { tex: v.tex, tint: v.img.tintTopLeft, alpha: v.img.alpha, ring: v.key, visible: v.box.visible } : null;
  }

  hideWalker(id: string): void {
    const v = this.walkers.get(id);
    v?.box.setVisible(false);
    v?.label.setVisible(false);
  }

  prune(carIds: Set<string>, playerIds: Set<string>): void {
    for (const [id, v] of this.cars) if (!carIds.has(id)) { v.box.destroy(); this.cars.delete(id); }
    for (const [id, v] of this.walkers) if (!playerIds.has(id)) { v.box.destroy(); v.label.destroy(); this.walkers.delete(id); }
  }
}
