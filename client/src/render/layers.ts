/** Phaser-free render constants shared by the world layers (and their pure-math tests). */

/** Screen pixels per world meter at zoom 1. Everything on screen converts through this. */
export const PX_PER_M = 4;

/** Side of a map chunk in world metres (ground textures, 2.5D index, curb strip). */
export const CHUNK_M = 500;

/**
 * Draw order of everything in the city scene's world, bottom to top. The single place depths
 * are set; the HUD scene draws above all of it.
 *
 * Walls and roofs share one depth: buildings are painted far-to-near, each one walls then roof,
 * so a nearer building's walls cover a farther one's roof (one display object, painter's order).
 */
export const DEPTH = {
  /** Static chunk textures: ground, green, water, rail, roads, flat footprint shadows. */
  GROUND: 0,
  /** Turf curb strip along owned blocks' sidewalks (Task 4). */
  CURB: 3,
  /** Street name labels (ground text). */
  STREET_LABELS: 5,
  /** Ground decals: blood, pools, scorch, skid marks. */
  DECALS: 8,
  CARS: 10,
  /** People on foot (body + dead marker). */
  WALKERS: 11,
  /** 2.5D walls and roofs (BuildingLayer). */
  BUILDINGS: 12,
  /** Pickups, packages and delivery markers: above the roofs, so they stay visible under a building's lean. */
  PICKUPS: 12.5,
  /** Shot tracers and punch arcs. */
  TRACERS: 13,
  /** Muzzle flashes, sparks, blood bursts, fire, smoke, explosions. */
  EFFECTS: 14,
  /** Player name tags. */
  NAME_TAGS: 15,
  /** World-space floating text and callouts. */
  FLOAT_TEXT: 40,
} as const;
