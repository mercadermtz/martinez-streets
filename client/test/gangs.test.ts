import { expect, it } from 'vitest';
import { BOT_GANGS, CREW_COLOURS } from '@mg/shared';

it('gang names and crew colours come from the shared roster', () => {
  expect(BOT_GANGS.map((g) => g.name)).toEqual(['Los Grises', 'La Banda del Puente', 'Los Rulos']);
  expect(CREW_COLOURS).toHaveLength(8);
});
