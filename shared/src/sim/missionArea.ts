import type { Vec, World } from '../types';
import { MISSION_RADIUS } from '../constants';

/** Centre of the mission area: the hot-zone centre. */
export function missionCentre(w: World): Vec {
  const hz = w.map.data.hotZone;
  return { x: hz.x, y: hz.y };
}

/** True when `p` is within MISSION_RADIUS of the mission centre. */
export function inMissionArea(w: World, p: Vec): boolean {
  const c = missionCentre(w);
  return Math.hypot(p.x - c.x, p.y - c.y) <= MISSION_RADIUS;
}
