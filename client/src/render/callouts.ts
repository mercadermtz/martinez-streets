import Phaser from 'phaser';
import { DEPTH, PX_PER_M } from './layers';
import type { ScreenProj } from './effects';

export const FLOAT_MS = 1000;
export const FLOAT_RISE_M = 2;
export const FLOAT_GREEN = '#7bd88f';
export const FLOAT_YELLOW = '#f2b705';
const POOL = 8;

const flatProj: ScreenProj = (mx, my) => ({ x: mx * PX_PER_M, y: my * PX_PER_M, s: 1 });

interface Slot { text: Phaser.GameObjects.Text; t0: number; x: number; y: number; live: boolean }

/** World-space text that rises ~2 m and fades over 1 s. Fixed pool; the oldest is recycled when full. */
export class FloatingTexts {
  private slots: Slot[] = [];

  constructor(scene: Phaser.Scene, private readonly proj: ScreenProj = flatProj) {
    for (let i = 0; i < POOL; i++) {
      const text = scene.add
        .text(0, 0, '', { fontFamily: 'sans-serif', fontSize: '22px', fontStyle: 'bold', color: '#ffffff' })
        .setOrigin(0.5).setDepth(DEPTH.FLOAT_TEXT).setVisible(false).setShadow(0, 2, '#000000', 4, false, true);
      this.slots.push({ text, t0: 0, x: 0, y: 0, live: false });
    }
  }

  spawn(msg: string, color: string, x: number, y: number, now: number): void {
    let slot = this.slots.find((s) => !s.live);
    if (!slot) slot = this.slots.reduce((a, b) => (a.t0 <= b.t0 ? a : b));
    slot.live = true; slot.t0 = now; slot.x = x; slot.y = y;
    slot.text.setText(msg).setColor(color).setVisible(true);
    this.place(slot, now);
  }

  update(now: number): void {
    for (const s of this.slots) {
      if (!s.live) continue;
      if (now - s.t0 >= FLOAT_MS) { s.live = false; s.text.setVisible(false); continue; }
      this.place(s, now);
    }
  }

  /** Visible texts, for the debug handle. */
  active(): string[] {
    return this.slots.filter((s) => s.live).map((s) => s.text.text);
  }

  private place(s: Slot, now: number): void {
    const k = Math.min(1, (now - s.t0) / FLOAT_MS);
    const p = this.proj(s.x, s.y - FLOAT_RISE_M * k);
    s.text.setPosition(p.x, p.y).setScale(p.s).setAlpha(1 - k);
  }
}
