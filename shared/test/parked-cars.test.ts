import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { createWorld } from '../src/sim/world';
import { inMissionArea } from '../src/sim/missionArea';
import { loadGameMap } from '../src/gameMap';
import { PARKED_CAR_COUNT } from '../src/constants';

test('at least 60 % of the parked cars start inside the mission area (real map)', () => {
  const data = JSON.parse(readFileSync(new URL('../data/martinez.json', import.meta.url), 'utf8'));
  const map = loadGameMap(data);
  for (const seed of [1, 7, 8, 9]) {
    const w = createWorld(map, seed);
    const parked = [...w.cars.values()].filter((c) => !c.ai);
    expect(parked.length).toBeGreaterThanOrEqual(PARKED_CAR_COUNT - 2);
    const inside = parked.filter((c) => inMissionArea(w, c)).length;
    expect(inside / parked.length).toBeGreaterThanOrEqual(0.6);
  }
});
