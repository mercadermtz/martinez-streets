import { Client, type Room } from 'colyseus.js';
import { SIM_HZ, type PlayerInput } from '@mg/shared';
import type { CityState } from '../../server/src/schema';
import { joinFailure } from './screens/onboarding';
import type { AwayData } from './turfHud';

export type { CityState };
export type CityRoom = Room<CityState>;

/**
 * Same origin as the page. In Vite dev the `/colyseus` prefix is proxied to the game server on
 * localhost:2567 (see vite.config.ts); in production the game server serves the page itself.
 */
export function endpoint(): string {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return import.meta.env.DEV ? `${proto}://${location.host}/colyseus` : `${proto}://${location.host}`;
}

/** Join options: a stored login `code`, or a `name` to register a new player. */
export interface JoinOptions { code?: string; name?: string }

/** Joins the single "city" room (a fifth player is refused). A refused code is final: no retry. */
export function connect(opts: JoinOptions): Promise<CityRoom> {
  return withRetry(() => new Client(endpoint()).join<CityState>('city', { ...opts }), 1000, (err) => joinFailure(err, true) !== 'fail');
}

/** What the server tells a client after it joins (`welcome`), and again on `hello`. */
export interface Welcome {
  playerId: string;
  /** Only right after registering. */
  code?: string;
  crew: CrewInfo | null;
  away?: AwayData;
  /** The dormant crew this (crewless) player was last in: offered as "Volver a <banda>". */
  prev?: { id: string; name: string; colour: string };
}
export interface CrewInfo { id: string; name: string; colour: string; bank: number; invite: string }

/** Listens for the welcome and asks for it again (the join-time one may have arrived before the handler). */
export function awaitWelcome(room: CityRoom): Promise<Welcome> {
  return new Promise((resolve) => {
    let done = false;
    room.onMessage('welcome', (w: Welcome) => { if (!done) { done = true; resolve(w); } });
    room.send('hello');
  });
}

/** Runs `attempt`; if it rejects, waits `delayMs` and tries once more (slow devices can lose their seat). */
export async function withRetry<T>(attempt: () => Promise<T>, delayMs = 1000, final: (err: unknown) => boolean = () => false): Promise<T> {
  try {
    return await attempt();
  } catch (err) {
    if (final(err)) throw err;
    await new Promise((r) => setTimeout(r, delayMs));
    return attempt();
  }
}

/** Matches the server's reconnection grace (RECONNECT_SECONDS). */
export const RECONNECT_WINDOW_MS = 30_000;
export const RECONNECT_EVERY_MS = 2_000;

/**
 * Runs `attempt` now and then every `everyMs` until it resolves, or rejects with the last error once
 * `windowMs` has passed since the first try.
 */
export async function retryFor<T>(attempt: () => Promise<T>, windowMs = RECONNECT_WINDOW_MS, everyMs = RECONNECT_EVERY_MS): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    try {
      return await attempt();
    } catch (err) {
      if (Date.now() - t0 + everyMs > windowMs) throw err;
      await new Promise((r) => setTimeout(r, everyMs));
    }
  }
}

/** Rejoins the room we dropped out of (same session, same player) within the server's grace. */
export function reconnect(token: string): Promise<CityRoom> {
  return retryFor(() => new Client(endpoint()).reconnect<CityState>(token));
}

/** Where the current room's reconnection token lives, so a page reload can rejoin as the same player. */
export interface TokenStore {
  get(): string | null;
  set(token: string): void;
  clear(): void;
}

const TOKEN_KEY = 'mg.reconnectionToken';

/** sessionStorage is per tab, so two tabs stay two players; storage errors (private mode) just disable resume. */
export const sessionTokenStore: TokenStore = {
  get: () => { try { return sessionStorage.getItem(TOKEN_KEY); } catch { return null; } },
  set: (t) => { try { sessionStorage.setItem(TOKEN_KEY, t); } catch { /* resume disabled */ } },
  clear: () => { try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* resume disabled */ } },
};

/**
 * After a reload the old socket's seat is held by the server's reconnection grace, so in a full room a
 * fresh join is refused. Reconnect with the stored token first; if that fails (grace over, server
 * restarted), forget the token and join normally.
 */
export async function resumeOrJoin<T>(store: TokenStore, tryReconnect: (token: string) => Promise<T>, join: () => Promise<T>): Promise<T> {
  const token = store.get();
  if (token) {
    try {
      return await tryReconnect(token);
    } catch {
      store.clear();
    }
  }
  return join();
}

/** Short window: right after a reload the server may not have registered the drop (and the grace seat) yet. */
export function resume(token: string): Promise<CityRoom> {
  return retryFor(() => new Client(endpoint()).reconnect<CityState>(token), 3_000, 500);
}

const SEND_INTERVAL_MS = 1000 / SIM_HZ;

/** Wire form of "input": the shared PlayerInput plus an incrementing sequence number. */
export type InputMessage = PlayerInput & { seq: number };

/** Rate-limits "input" messages to at most SIM_HZ (30 Hz) and stamps each with `seq`. Call `tick` every frame. */
export class InputSender {
  private last = -Infinity;
  private seq = 0;

  constructor(private room: CityRoom) {}

  /** After a reconnection: keep the seq running on the new room (the server's ack survives the drop). */
  setRoom(room: CityRoom): void {
    this.room = room;
  }

  /** Sends if due; returns the seq sent, or null when rate-limited. */
  tick(input: PlayerInput, now: number): number | null {
    // 1 ms of slack so a 60 fps loop lands on every other frame instead of drifting to 20 Hz.
    if (now - this.last < SEND_INTERVAL_MS - 1) return null;
    this.last = now;
    const msg: InputMessage = { ...input, seq: ++this.seq };
    this.room.send('input', msg);
    return msg.seq;
  }
}
