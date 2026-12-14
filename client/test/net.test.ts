import { describe, expect, it } from 'vitest';
import { resumeOrJoin, retryFor, withRetry } from '../src/net';

describe('withRetry', () => {
  it('retries once after a failure', async () => {
    let calls = 0;
    const r = await withRetry(async () => { if (++calls === 1) throw new Error('seat reservation expired'); return 'ok'; }, 1);
    expect(r).toBe('ok');
    expect(calls).toBe(2);
  });
  it('gives up after the second failure', async () => {
    let calls = 0;
    await expect(withRetry(async () => { calls++; throw new Error('full'); }, 1)).rejects.toThrow('full');
    expect(calls).toBe(2);
  });
  it('does not retry on success', async () => {
    let calls = 0;
    await withRetry(async () => { calls++; return 1; }, 1);
    expect(calls).toBe(1);
  });
});

describe('retryFor', () => {
  it('retries every everyMs until it succeeds', async () => {
    let calls = 0;
    const r = await retryFor(async () => { if (++calls < 3) throw new Error('not yet'); return 'back'; }, 1000, 1);
    expect(r).toBe('back');
    expect(calls).toBe(3);
  });
  it('gives up once the window has passed', async () => {
    let calls = 0;
    await expect(retryFor(async () => { calls++; throw new Error('gone'); }, 30, 10)).rejects.toThrow('gone');
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(calls).toBeLessThanOrEqual(5);
  });
});

describe('resumeOrJoin', () => {
  const memStore = (initial: string | null) => {
    let v = initial;
    return { get: () => v, set: (t: string) => { v = t; }, clear: () => { v = null; }, peek: () => v };
  };

  it('reconnects with a stored token and does not join', async () => {
    const store = memStore('room:tok');
    const calls: string[] = [];
    const r = await resumeOrJoin(store, async (t) => { calls.push(`re:${t}`); return 'resumed'; }, async () => { calls.push('join'); return 'joined'; });
    expect(r).toBe('resumed');
    expect(calls).toEqual(['re:room:tok']);
  });

  it('falls back to a fresh join and clears the token when the reconnect fails', async () => {
    const store = memStore('room:stale');
    const r = await resumeOrJoin(store, async () => { throw new Error('expired'); }, async () => 'joined');
    expect(r).toBe('joined');
    expect(store.peek()).toBeNull();
  });

  it('joins directly when there is no stored token', async () => {
    const store = memStore(null);
    let reconnects = 0;
    const r = await resumeOrJoin(store, async () => { reconnects++; return 'resumed'; }, async () => 'joined');
    expect(r).toBe('joined');
    expect(reconnects).toBe(0);
  });
});
