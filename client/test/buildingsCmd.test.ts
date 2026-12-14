import { createRequire } from 'node:module';
import { describe, expect, test } from 'vitest';
import { GRAPHICS_CMD } from '../src/render/buildings';

describe('BuildingLayer Graphics opcodes', () => {
  test('match the installed Phaser Graphics Commands (a Phaser bump must fail here)', () => {
    const Commands = createRequire(import.meta.url)('phaser/src/gameobjects/graphics/Commands.js') as Record<string, number>;
    for (const [name, code] of Object.entries(GRAPHICS_CMD)) expect(Commands[name], name).toBe(code);
  });
});
