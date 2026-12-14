/** Turf rosters shared by server and client: one source for gang names/colours and the crew palette. */

/**
 * The 8 player-crew colours: saturated hues, distinct from each other and from the muted
 * bot-gang greys/blue/brown below, readable on the dark map.
 */
export const CREW_COLOURS = [
  '#e53935', // red
  '#fb8c00', // orange
  '#fdd835', // yellow
  '#43a047', // green
  '#00acc1', // cyan
  '#3949ab', // indigo
  '#8e24aa', // purple
  '#ec407a', // pink
] as const;

/** Fictional bot gangs. */
export const BOT_GANGS = [
  { id: 'gang:grises', name: 'Los Grises', colour: '#8d8d8d' },
  { id: 'gang:puente', name: 'La Banda del Puente', colour: '#5b7fa6' },
  { id: 'gang:rulos', name: 'Los Rulos', colour: '#a6785b' },
] as const;
