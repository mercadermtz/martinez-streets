import { describe, expect, it } from 'vitest';
import {
  KICK_CLOSE, withTimeout, bootMode, crewErrorText, freeColours, joinFailure, kickedMessage, nextStep, parseStoredCode,
  PLAYER_KEY, PREV_KEY, adoptCode, readCodeFragment, refuseCode, stripCodeFragment, type KV,
} from '../src/screens/onboarding';

describe('bootMode', () => {
  it('a stored code logs in; none means name prompt and register', () => {
    expect(bootMode('abc_DEF-123456789012345')).toBe('login');
    expect(bootMode(null)).toBe('register');
    expect(bootMode('')).toBe('register');
  });
});

describe('parseStoredCode', () => {
  it('accepts a base64url code and rejects junk', () => {
    expect(parseStoredCode('Zm9vYmFyYmF6cXV4MTIzNA')).toBe('Zm9vYmFyYmF6cXV4MTIzNA');
    expect(parseStoredCode(' Zm9vYmFyYmF6cXV4MTIzNA ')).toBe('Zm9vYmFyYmF6cXV4MTIzNA');
    expect(parseStoredCode('has space inside')).toBeNull();
    expect(parseStoredCode('')).toBeNull();
    expect(parseStoredCode(null)).toBeNull();
    expect(parseStoredCode('x'.repeat(200))).toBeNull();
  });
});

describe('nextStep', () => {
  it('fresh registration: code box first, then crew, then world', () => {
    expect(nextStep({ code: 'abc', crew: null }, null)).toBe('code');
    expect(nextStep({ code: 'abc', crew: null }, 'abc')).toBe('crew');
    expect(nextStep({ code: 'abc', crew: { id: 'c1' } }, null)).toBe('code');
  });
  it('login without a crew goes to the crew step; with a crew straight in', () => {
    expect(nextStep({ crew: null }, null)).toBe('crew');
    expect(nextStep({ crew: { id: 'c1' } }, null)).toBe('world');
  });
});

describe('kick and failures', () => {
  it('only close 4001 (or reason otra-sesion) is the other-tab message', () => {
    expect(KICK_CLOSE).toBe(4001);
    expect(kickedMessage(4001)).toBe('Se abrió el juego en otra pestaña');
    expect(kickedMessage(1006, 'otra-sesion')).toBe('Se abrió el juego en otra pestaña');
    expect(kickedMessage(1006)).toBeNull();
    expect(kickedMessage(4000)).toBeNull();
  });
  it('a refused code is forgotten and the player registers again; other errors just fail', () => {
    expect(joinFailure({ code: 4004 }, true)).toBe('bad-code');
    expect(joinFailure({ code: 4029 }, false)).toBe('register-limit');
    expect(joinFailure({ code: 4004 }, false)).toBe('fail');
    expect(joinFailure(new Error('full'), true)).toBe('fail');
  });
});

describe('crew step helpers', () => {
  it('free colours = the 8 minus the ones crews wear', () => {
    const crews = new Map([['a', { colour: '#e53935' }], ['b', { colour: '#43a047' }]]);
    const free = freeColours(crews);
    expect(free).toHaveLength(6);
    expect(free).not.toContain('#e53935');
    expect(freeColours(crews, ['#fb8c00'])).not.toContain('#fb8c00');
  });
  it('maps server errors to es-AR text', () => {
    for (const e of ['name', 'colour', 'full', 'invite', 'cooldown', 'already']) expect(crewErrorText(e)).not.toBe('');
    expect(crewErrorText('weird')).not.toBe('');
  });
});

describe('withTimeout / crew reply', () => {
  it('passes the value through, or the fallback when nothing arrives in time', async () => {
    expect(await withTimeout(Promise.resolve(null), 50, 'timeout')).toBeNull();
    expect(await withTimeout(new Promise<string | null>(() => undefined), 20, 'timeout')).toBe('timeout');
  });
  it('has es-AR text for a timeout', () => {
    expect(crewErrorText('timeout')).toBe('Sin respuesta, probá de nuevo');
  });
});

const CODE_A = 'AAAAAAAAAAAAAAAAAAAAAA';
const CODE_B = 'BBBBBBBBBBBBBBBBBBBBBB';
function memKV(init: Record<string, string> = {}): KV & { dump(): Record<string, string> } {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => { m.set(k, v); },
    removeItem: (k) => { m.delete(k); },
    dump: () => Object.fromEntries(m),
  };
}

describe('returning players (#code= link, "Tengo un código", refused codes)', () => {
  it('reads a #code= fragment, alone or among other params; junk is ignored', () => {
    expect(readCodeFragment(`#code=${CODE_A}`)).toBe(CODE_A);
    expect(readCodeFragment(`#x=1&code=${CODE_A}`)).toBe(CODE_A);
    expect(readCodeFragment('#code=no spaces')).toBeNull();
    expect(readCodeFragment('')).toBeNull();
    expect(readCodeFragment('#other=1')).toBeNull();
  });

  it('strips only the code from the fragment', () => {
    expect(stripCodeFragment(`#code=${CODE_A}`)).toBe('');
    expect(stripCodeFragment(`#x=1&code=${CODE_A}`)).toBe('#x=1');
  });

  it('adopting a code keeps a different stored one as mg.player.prev', () => {
    const kv = memKV({ [PLAYER_KEY]: CODE_A });
    adoptCode(kv, CODE_B);
    expect(kv.dump()).toEqual({ [PLAYER_KEY]: CODE_B, [PREV_KEY]: CODE_A });
    adoptCode(kv, CODE_B); // same code again: nothing moves
    expect(kv.dump()).toEqual({ [PLAYER_KEY]: CODE_B, [PREV_KEY]: CODE_A });
    const fresh = memKV();
    adoptCode(fresh, CODE_A);
    expect(fresh.dump()).toEqual({ [PLAYER_KEY]: CODE_A });
  });

  it('a refused code moves to mg.player.prev (never deleted) and never overwrites an earlier prev', () => {
    const kv = memKV({ [PLAYER_KEY]: CODE_A });
    refuseCode(kv, CODE_A);
    expect(kv.dump()).toEqual({ [PREV_KEY]: CODE_A });
    const kept = memKV({ [PLAYER_KEY]: CODE_B, [PREV_KEY]: CODE_A });
    refuseCode(kept, CODE_B);
    expect(kept.dump()).toEqual({ [PREV_KEY]: CODE_A });
  });

  it('crew errors: rate limit and a crew that cannot be rejoined', () => {
    expect(crewErrorText('rate')).toMatch(/intentos/);
    expect(crewErrorText('gone')).toMatch(/banda/);
  });
});
