import type { GameEvent, Vec } from '@mg/shared';
import { shakeFor, type Shake } from './effectsMath';

/** What the layer can do; the dispatcher maps events onto these (pure, testable). */
export interface EffectSink {
  muzzle(x: number, y: number, angle: number): void;
  blood(x: number, y: number, cause: string): void;
  pool(x: number, y: number): void;
  sparks(x: number, y: number): void;
  burning(carId: string): void;
  explosion(carId: string, x: number, y: number): void;
  ring(x: number, y: number): void;
  shake(s: Shake | null): void;
  lastHit: Map<string, Vec>;
  locate(id: string): Vec | null;
}

/** Events for vanished entities use their own coordinates, else `locate`, else are skipped; never throws. */
export function dispatchEffects(events: GameEvent[], meId: string, mePos: Vec, myCarId: string | undefined, sink: EffectSink): void {
  for (const e of events) {
    switch (e.type) {
      case 'shot':
        sink.muzzle(e.from.x, e.from.y, Math.atan2(e.to.y - e.from.y, e.to.x - e.from.x));
        break;
      case 'hit':
        if (sink.lastHit.size >= 32 && !sink.lastHit.has(e.victimId)) {
          const first = sink.lastHit.keys().next().value;
          if (first !== undefined) sink.lastHit.delete(first);
        }
        sink.lastHit.set(e.victimId, { x: e.x, y: e.y });
        sink.blood(e.x, e.y, e.cause);
        break;
      case 'killed': {
        const at = sink.lastHit.get(e.victimId) ?? sink.locate(e.victimId) ?? (e.victimId === meId ? mePos : null);
        sink.lastHit.delete(e.victimId);
        if (at) sink.pool(at.x, at.y);
        if (e.victimId === meId) sink.shake(shakeFor('death', { own: true }));
        break;
      }
      case 'crash':
        sink.sparks(e.x, e.y);
        sink.shake(shakeFor('crash', { speed: e.speed, own: e.carId === myCarId }));
        break;
      case 'carBurning':
        sink.burning(e.carId);
        break;
      case 'carExploded':
        sink.explosion(e.carId, e.x, e.y);
        sink.shake(shakeFor('explosion', { dist: Math.hypot(e.x - mePos.x, e.y - mePos.y), own: false }));
        break;
      case 'pickedUp':
      case 'delivered': {
        const at = e.playerId === meId ? mePos : sink.locate(e.playerId);
        if (at) sink.ring(at.x, at.y);
        break;
      }
      default:
        break;
    }
  }
}
