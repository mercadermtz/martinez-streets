import type { Vec } from './types';

/** Equirectangular projection to meters: x east, y south (screen-down). */
export function project(lat: number, lon: number, origin: { lat: number; lon: number }): Vec {
  const x = (lon - origin.lon) * Math.cos((origin.lat * Math.PI) / 180) * 111320;
  const y = -(lat - origin.lat) * 110540;
  return { x, y: y === 0 ? 0 : y };
}
