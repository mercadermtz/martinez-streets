import Phaser from 'phaser';
import { carTextureName, type CarModel } from '../carLook';

/** Texture resolution: pixels per metre (the on-foot zoom of 2 x PX_PER_M 4), so the art is sharp at the closest zoom. */
export const CAR_TEX_PX_PER_M = 8;
/** Texture canvas in metres: fits the longest model (4.8) + mirrors + shadow offset. */
const TEX_W_M = 6;
const TEX_H_M = 3.4;
/** World pixels per texture pixel (the Image is scaled by this). */
export const CAR_TEX_SCALE = 4 / CAR_TEX_PX_PER_M;

const DARK = 0x1c1c1e;
const GLASS = 0x3c4e60;
const HEAD = 0xfff4c8;
const TAIL = 0xc82828;
const TAXI_ROOF = 0xf0c419;
const SIGN = 0xfafaf0;
const BED = 0x46403a;

/** Body length x width in metres. */
export const carSize = (model: CarModel): { l: number; w: number } => (model === 'pickup' || model === 'van' ? { l: 4.8, w: model === 'van' ? 2.1 : 2.0 } : { l: 4.4, w: 2.0 });

export const lighten = (c: number, k: number): number => {
  const ch = (s: number): number => Math.min(255, Math.round(((c >> s) & 255) * k));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
};

/** Key of the cached texture for a model and body colour; draws it on first use only. */
export function carTextureKey(scene: Phaser.Scene, model: CarModel, body: number): string {
  const key = carTextureName(model, body);
  if (scene.textures.exists(key)) return key;
  const g = scene.make.graphics({}, false);
  const s = CAR_TEX_PX_PER_M;
  const cx = (TEX_W_M * s) / 2;
  const cy = (TEX_H_M * s) / 2;
  // Car-local metres (x forward = east, y right = south) to texture pixels.
  const X = (x: number): number => cx + x * s;
  const Y = (y: number): number => cy + y * s;
  const rect = (x0: number, y0: number, x1: number, y1: number, fill: number, alpha = 1): void => {
    g.fillStyle(fill, alpha).fillRect(X(x0), Y(y0), (x1 - x0) * s, (y1 - y0) * s);
  };
  const { l, w } = carSize(model);
  const hl = l / 2;
  const hw = w / 2;
  // Soft shadow: two offset, translucent bodies.
  rect(-hl + 0.1, -hw + 0.2, hl + 0.3, hw + 0.4, 0x000000, 0.12);
  rect(-hl + 0.2, -hw + 0.3, hl + 0.2, hw + 0.3, 0x000000, 0.18);
  // Chamfered body with a dark outline.
  const c = 0.35;
  const pts = [[-hl + c, -hw], [hl - c, -hw], [hl, -hw + c], [hl, hw - c], [hl - c, hw], [-hl + c, hw], [-hl, hw - c], [-hl, -hw + c]] as const;
  const outline = pts.map(([x, y]) => new Phaser.Geom.Point(X(x), Y(y)));
  g.fillStyle(body, 1).fillPoints(outline, true);
  g.lineStyle(Math.max(1, s * 0.06), DARK, 1).strokePoints(outline, true);
  const roof = lighten(body, 1.08);
  if (model === 'sedan' || model === 'taxi') {
    rect(0.35, -hw + 0.25, 1.15, hw - 0.25, GLASS); // windshield
    rect(-1.45, -hw + 0.3, -0.85, hw - 0.3, GLASS); // rear window
    rect(-0.85, -hw + 0.2, 0.35, hw - 0.2, model === 'taxi' ? TAXI_ROOF : roof);
    if (model === 'taxi') {
      rect(-0.4, -0.35, -0.1, 0.35, SIGN);
      g.lineStyle(1, DARK, 1).strokeRect(X(-0.4), Y(-0.35), 0.3 * s, 0.7 * s);
    }
  } else if (model === 'pickup') {
    rect(0.55, -hw + 0.25, 1.3, hw - 0.25, GLASS);
    rect(-0.2, -hw + 0.2, 0.55, hw - 0.2, roof);
    rect(-hl + 0.25, -hw + 0.25, -0.4, hw - 0.25, BED); // open bed
    rect(-hl + 0.25, -hw + 0.25, -0.4, -hw + 0.4, body);
    rect(-hl + 0.25, hw - 0.4, -0.4, hw - 0.25, body);
  } else {
    rect(1.35, -hw + 0.25, 2.0, hw - 0.25, GLASS);
    rect(-hl + 0.2, -hw + 0.2, 1.35, hw - 0.2, lighten(body, 1.06));
    for (let k = 0; k < 3; k++) {
      const x = -1.6 + k * 0.9;
      rect(x, -hw + 0.35, x + 0.45, hw - 0.35, lighten(body, 0.9)); // roof ribs
    }
  }
  rect(0.55, -hw - 0.18, 0.75, -hw, DARK); // mirrors
  rect(0.55, hw, 0.75, hw + 0.18, DARK);
  rect(hl - 0.12, -hw + 0.2, hl, -hw + 0.55, HEAD); // headlights
  rect(hl - 0.12, hw - 0.55, hl, hw - 0.2, HEAD);
  rect(-hl, -hw + 0.2, -hl + 0.1, -hw + 0.5, TAIL); // tail lights
  rect(-hl, hw - 0.5, -hl + 0.1, hw - 0.2, TAIL);
  g.generateTexture(key, Math.ceil(TEX_W_M * s), Math.ceil(TEX_H_M * s));
  g.destroy();
  return key;
}
