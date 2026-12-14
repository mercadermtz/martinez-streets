import type { MapConfig } from './buildMap';
import { HOT_ZONE_RADIUS } from '@mg/shared';

/**
 * OSM relation 1770849: boundary=administrative, admin_level=8, name=Martínez,
 * wikidata Q1840873 / es:Martínez (Buenos Aires). It was the only match inside the
 * Martínez bbox (-34.52,-58.54,-34.47,-58.48).
 */
export const MAP_CONFIG: MapConfig = {
  boundaryRelationId: 1770849,
  stationName: 'Martínez',
  hotZoneRadius: HOT_ZONE_RADIUS,
};

export const OVERPASS_URL = process.env.OVERPASS_URL ?? 'https://overpass-api.de/api/interpreter';
