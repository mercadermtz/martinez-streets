import Phaser from 'phaser';
import type { PlayerInput } from '@mg/shared';

type Keys = Record<'w' | 'a' | 's' | 'd' | 'up' | 'down' | 'left' | 'right' | 'e' | 'enter' | 'space' | 't', Phaser.Input.Keyboard.Key>;
type State = { keys: Keys; use: number; start: number; take: number };

const states = new WeakMap<Phaser.Scene, State>();

function stateFor(scene: Phaser.Scene): State {
  let s = states.get(scene);
  if (!s) {
    const kb = scene.input.keyboard!;
    const K = Phaser.Input.Keyboard.KeyCodes;
    const keys = kb.addKeys({
      w: K.W, a: K.A, s: K.S, d: K.D,
      up: K.UP, down: K.DOWN, left: K.LEFT, right: K.RIGHT,
      e: K.E, enter: K.ENTER, space: K.SPACE, t: K.T,
    }) as Keys;
    s = { keys, use: 0, start: 0, take: 0 };
    states.set(scene, s);
  }
  return s;
}

const blockedBy = new Set<string>();
/** While any reason is set (an open panel/map, an onboarding step) the game gets no input: no driving, no shooting. */
export function setInputBlocked(reason: string, on: boolean): void {
  if (on) blockedBy.add(reason); else blockedBy.delete(reason);
}
export function inputBlocked(): boolean {
  return blockedBy.size > 0;
}

/**
 * Samples the keyboard/mouse. The camera follows the player, so the player's
 * screen position is the viewport center; `aim` is the pointer angle from it.
 */
export function readInput(scene: Phaser.Scene): PlayerInput {
  const s = stateFor(scene);
  const k = s.keys;
  const JD = Phaser.Input.Keyboard.JustDown;
  if (inputBlocked()) {
    // Consume the presses so they do not fire when the panel closes; send neutral input.
    for (const key of Object.values(k)) JD(key);
    return { up: false, down: false, left: false, right: false, fire: false, aim: 0, use: s.use, start: s.start, take: s.take };
  }
  if (JD(k.e) || JD(k.enter)) s.use++;
  if (JD(k.space)) s.start++;
  if (JD(k.t)) s.take++; // Tomar (T): start an attack on the block you stand in
  const cam = scene.cameras.main;
  const p = scene.input.activePointer;
  return {
    up: k.w.isDown || k.up.isDown,
    down: k.s.isDown || k.down.isDown,
    left: k.a.isDown || k.left.isDown,
    right: k.d.isDown || k.right.isDown,
    fire: p.leftButtonDown(),
    aim: Math.atan2(p.y - cam.height / 2, p.x - cam.width / 2),
    use: s.use,
    start: s.start,
    take: s.take,
  };
}

/** Forgets every press so far (onboarding screens): the counters restart at 0 and pending JustDown flags are consumed. */
export function resetInput(scene: Phaser.Scene): void {
  const s = stateFor(scene);
  for (const k of Object.values(s.keys)) Phaser.Input.Keyboard.JustDown(k);
  s.use = 0;
  s.start = 0;
  s.take = 0;
}
