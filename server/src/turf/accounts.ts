import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  CREW_COLOURS, CREW_CREATE_COOLDOWN, CREW_INACTIVE, CREW_MAX_MEMBERS, CREW_NAME_MAX, INVITE_ALPHABET, INVITE_LENGTH, NEW_CREW_PROTECTION,
} from './config';
import type { CrewRec, PlayerRec, WorldData } from './store';

export type Err = { error: 'name' | 'colour' | 'full' | 'invite' | 'cooldown' | 'already' | 'gone' };

/** What the crew step shows as "Volver a <banda>": the dormant crew a crewless player was last in. */
export interface PrevCrew { id: string; name: string; colour: string }
export const isErr = (v: unknown): v is Err => typeof v === 'object' && v !== null && 'error' in v;

export const hashCode = (code: string): string => createHash('sha256').update(code).digest('hex');

/** Raw input caps, applied before any normalising (a megabyte of spaces is not a name). */
export const CREW_NAME_RAW_MAX = 64;
export const INVITE_RAW_MAX = 32;

/**
 * Crew display name: control and format characters (bidi overrides, zero-width joiners) removed,
 * trimmed, whitespace collapsed; null when empty, longer than CREW_NAME_MAX, or the raw input is
 * longer than CREW_NAME_RAW_MAX.
 */
function cleanCrewName(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > CREW_NAME_RAW_MAX) return null;
  const n = raw.replace(/[\p{Cc}\p{Cf}]/gu, (c) => (/\s/.test(c) ? ' ' : '')).trim().replace(/\s+/g, ' ');
  return n.length > 0 && Array.from(n).length <= CREW_NAME_MAX ? n : null;
}

/** Invite as typed by a person: case-insensitive, spaces and dashes ignored. */
const normInvite = (raw: string): string => raw.toUpperCase().replace(/[\s-]/g, '');

/**
 * Player accounts (name + secret code) and crews, over a WorldData that the caller persists.
 * All mutations happen in place on `data`; times come from the turf clock.
 */
export class Accounts {
  constructor(private readonly data: WorldData, private readonly clock: { seconds(): number }) {}

  /** Creates a player with a fresh 128-bit code. The code is returned once and only its hash is kept. */
  register(name: string): { playerId: string; code: string } {
    const code = randomBytes(16).toString('base64url');
    const playerId = `p_${randomUUID()}`;
    const now = this.clock.seconds();
    this.data.players.push({ id: playerId, name, codeHash: hashCode(code), crewId: null, created: now, crewCreatedAt: null, lastSeen: now, prevCrewId: null });
    return { playerId, code };
  }

  login(code: string): PlayerRec | null {
    if (typeof code !== 'string' || code.length === 0 || code.length > 128) return null;
    const h = hashCode(code);
    return this.data.players.find((p) => p.codeHash === h) ?? null;
  }

  /** Records a login or logout (turf clock). */
  touch(playerId: string): void {
    const p = this.player(playerId);
    if (p) p.lastSeen = this.clock.seconds();
  }

  player(playerId: string): PlayerRec | null {
    return this.data.players.find((p) => p.id === playerId) ?? null;
  }

  crew(crewId: string): CrewRec | null {
    return this.data.crews.find((c) => c.id === crewId) ?? null;
  }

  crewOf(playerId: string): CrewRec | null {
    const p = this.player(playerId);
    return p?.crewId ? this.crew(p.crewId) : null;
  }

  /** A colour is taken while a crew wearing it is active or still owns blocks (a dormant crew's turf keeps its colour). */
  private colourTaken(colour: string, except = ''): boolean {
    const holders = new Set<string>(Object.values(this.data.owners));
    return this.data.crews.some((c) => c.id !== except && c.colour === colour && (c.dormantSince === null || holders.has(c.id)));
  }

  private nameTaken(name: string, except = ''): boolean {
    const lower = name.toLowerCase();
    return this.data.crews.some((c) => c.id !== except && c.dormantSince === null && c.name.toLowerCase() === lower);
  }

  /** The dormant crew a crewless player was last in (null when in a crew, or it is active or gone). */
  prevCrew(playerId: string): PrevCrew | null {
    const p = this.player(playerId);
    if (!p || p.crewId !== null || p.prevCrewId === null) return null;
    const c = this.crew(p.prevCrewId);
    return c && c.dormantSince !== null ? { id: c.id, name: c.name, colour: c.colour } : null;
  }

  /**
   * "Volver a <banda>": reactivates the dormant crew the player was last in (same id, bank, invite,
   * whatever blocks it still holds). Refused when it is active or gone ('gone'), or another active
   * crew took its name ('name') or colour ('colour') meanwhile.
   */
  rejoinCrew(playerId: string): CrewRec | Err {
    const p = this.mustPlayer(playerId);
    if (p.crewId !== null) return { error: 'already' };
    const c = p.prevCrewId !== null ? this.crew(p.prevCrewId) : null;
    if (!c || c.dormantSince === null) return { error: 'gone' };
    if (this.nameTaken(c.name, c.id)) return { error: 'name' };
    if (this.colourTaken(c.colour, c.id)) return { error: 'colour' };
    c.dormantSince = null;
    c.members = [p.id];
    p.crewId = c.id;
    return c;
  }

  /**
   * Inactivity: every active crew outside `onlineCrews` whose members were all last seen at least
   * CREW_INACTIVE ago goes dormant now; its members are let go (prevCrewId keeps the way back).
   * Returns the crews that went dormant.
   */
  expireInactive(onlineCrews: Set<string>): string[] {
    const now = this.clock.seconds();
    const out: string[] = [];
    for (const c of this.data.crews) {
      if (c.dormantSince !== null || c.members.length === 0 || onlineCrews.has(c.id)) continue;
      const seen = Math.max(...c.members.map((m) => this.player(m)?.lastSeen ?? -Infinity));
      if (now - seen < CREW_INACTIVE) continue;
      for (const m of c.members) {
        const p = this.player(m);
        if (p) { p.crewId = null; p.prevCrewId = c.id; }
      }
      c.members = [];
      c.dormantSince = now;
      out.push(c.id);
    }
    return out;
  }

  freeColours(): string[] {
    return CREW_COLOURS.filter((c) => !this.colourTaken(c));
  }

  private mustPlayer(playerId: string): PlayerRec {
    const p = this.player(playerId);
    if (!p) throw new Error(`unknown player ${playerId}`);
    return p;
  }

  createCrew(playerId: string, name: string, colour: string): CrewRec | Err {
    const p = this.mustPlayer(playerId);
    if (p.crewId !== null) return { error: 'already' };
    const n = cleanCrewName(name);
    if (n === null) return { error: 'name' };
    if (this.nameTaken(n)) return { error: 'name' };
    if (typeof colour !== 'string' || !(CREW_COLOURS as readonly string[]).includes(colour) || this.colourTaken(colour)) return { error: 'colour' };
    const now = this.clock.seconds();
    // The cooldown is waived when the crew the player left is dormant (a solo founder starting over).
    const waived = this.prevCrew(p.id) !== null;
    if (!waived && p.crewCreatedAt !== null && now - p.crewCreatedAt < CREW_CREATE_COOLDOWN) return { error: 'cooldown' };
    const starter = p.crewCreatedAt === null;
    const crew: CrewRec = {
      id: `c_${randomUUID()}`,
      name: n,
      colour,
      members: [p.id],
      bank: 0,
      created: now,
      invite: this.newInvite(),
      founder: p.id,
      starter,
      protectedUntil: starter ? now + NEW_CREW_PROTECTION : 0,
      dormantSince: null,
      home: null,
    };
    this.data.crews.push(crew);
    p.crewId = crew.id;
    p.crewCreatedAt = now;
    return crew;
  }

  joinCrew(playerId: string, invite: string): CrewRec | Err {
    const p = this.mustPlayer(playerId);
    if (p.crewId !== null) return { error: 'already' };
    if (typeof invite !== 'string' || invite.length > INVITE_RAW_MAX) return { error: 'invite' };
    const code = normInvite(invite);
    const crew = this.data.crews.find((c) => c.invite === code && c.dormantSince === null);
    if (!crew) return { error: 'invite' };
    if (crew.members.length >= CREW_MAX_MEMBERS) return { error: 'full' };
    crew.members.push(p.id);
    p.crewId = crew.id;
    return crew;
  }

  /** Leaves the player's crew (no-op when in none); the last member out makes the crew dormant. */
  leaveCrew(playerId: string): void {
    const p = this.player(playerId);
    if (!p || p.crewId === null) return;
    const crew = this.crew(p.crewId);
    p.prevCrewId = p.crewId;
    p.crewId = null;
    if (!crew) return;
    crew.members = crew.members.filter((m) => m !== p.id);
    if (crew.members.length === 0) crew.dormantSince = this.clock.seconds();
  }

  private newInvite(): string {
    const used = new Set(this.data.crews.map((c) => c.invite));
    for (;;) {
      let s = '';
      for (let i = 0; i < INVITE_LENGTH; i++) s += INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)];
      if (!used.has(s)) return s;
    }
  }
}
