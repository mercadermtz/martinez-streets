import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Room, ServerError, type AuthContext, type Client } from 'colyseus';
import {
  DEFENDERS_BASE, DEFENDER_RESPAWN_S, GANG_DEFENDERS, GANG_DEFENDER_RESPAWN_S, MAX_PLAYERS, PATCH_MS, SIM_HZ, WALKER_RADIUS, addPlayer, cancelAttack, createWorld, findFreeSpot, isSolid, loadBlocks, loadGameMap, makeRng, removePlayer,
  stepWorld, syncBots, type Block, type BlockIndex, type GameEvent, type GameMap, type MapData, type PlayerInput, type TurfView, type World,
} from '@mg/shared';
import { CityState, CrewS } from './schema';
import { mirrorWorld } from './mirror';
import { Accounts, isErr } from './turf/accounts';
import { TurfClock } from './turf/clock';
import { blocksHash, reconcileBlocks } from './turf/blocksCheck';
import {
  BOT_GANGS, BUY_RATE, CREW_ACTION_MAX, CREW_ACTION_WINDOW_MS, CREW_INFO_EVERY_MS, DEFAULT_WORLD_FILE, REGISTER_MAX, REGISTER_WINDOW_MS,
} from './turf/config';
import { buildCrewInfo } from './turf/crewInfo';
import { buy, parseBuy } from './turf/shop';
import { WorldStore, type AwayRec, type CrewRec, type WorldData } from './turf/store';
import { isGang, Territory } from './turf/territory';

export const MAP_FILE = fileURLToPath(new URL('../../shared/data/martinez.json', import.meta.url));
export const BLOCKS_FILE = fileURLToPath(new URL('../../shared/data/blocks.json', import.meta.url));
/** Territory processes (income, raids, shuffles, decay) and the turf clock run on their own timer, independent of the sim. */
export const TURF_TICK_MS = 1000;
export const DEFAULT_NAME = 'Jugador';
const MAX_NAME = 16;
/** An input older than this is treated as released (client tab hidden, connection stalled). */
const INPUT_STALE_MS = 500;
/** A dropped (non-consented) connection keeps its player in the world this long, awaiting reconnection. */
export const RECONNECT_SECONDS = 30;
/** A crewless lobby client is dropped after this long. */
export const LOBBY_MS = 10 * 60 * 1000;
/** Close code + reason for a connection replaced by a newer one with the same player code. */
export const KICK_CODE = 4001;
export const KICK_REASON = 'otra-sesion';
/** World file: MG_WORLD_FILE, else server/data/world.json (relative to the repo root). */
export function worldFilePath(): string {
  return process.env.MG_WORLD_FILE ?? fileURLToPath(new URL(`../../${DEFAULT_WORLD_FILE}`, import.meta.url));
}

let cachedMap: GameMap | null = null;
/** The map is immutable; parse it once per process (~160 ms). */
export function getGameMap(): GameMap {
  cachedMap ??= loadGameMap(JSON.parse(readFileSync(MAP_FILE, 'utf8')) as MapData);
  return cachedMap;
}

let cachedBlocks: { index: BlockIndex; hash: string } | null = null;
/** The blocks are immutable too: read once per process; the hash is over exactly the bytes parsed. */
function readBlocks(): { index: BlockIndex; hash: string } {
  if (!cachedBlocks) {
    const bytes = readFileSync(BLOCKS_FILE);
    cachedBlocks = { index: loadBlocks(JSON.parse(bytes.toString('utf8')) as { blocks: Block[] }), hash: blocksHash(bytes) };
  }
  return cachedBlocks;
}
export function getBlocks(): BlockIndex {
  return readBlocks().index;
}
/** SHA-256 of blocks.json as loaded (WorldData.blocksHash). */
export function getBlocksHash(): string {
  return readBlocks().hash;
}

/** ServerError code + message of a refused registration (too many from one IP). */
export const REGISTER_LIMIT_CODE = 4029;
export const REGISTER_LIMIT_REASON = 'demasiados-registros';

const firstHeader = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

/**
 * The client's IP for rate limits. Behind the cloudflared tunnel every socket comes from localhost,
 * so the proxy headers are used: `cf-connecting-ip` (set by Cloudflare), else the LAST
 * `x-forwarded-for` hop (the one our proxy appended; earlier ones are client-supplied), else
 * Colyseus' own `ip` (x-real-ip / socket address).
 */
export function clientIp(ctx: Partial<Pick<AuthContext, 'headers' | 'ip'>>): string {
  const h = ctx.headers ?? {};
  const cf = firstHeader(h['cf-connecting-ip']);
  if (cf) return cf;
  const xff = firstHeader(h['x-forwarded-for']);
  if (xff) return xff.split(',').map((x) => x.trim()).filter(Boolean).at(-1) ?? xff;
  return firstHeader(ctx.ip) ?? 'unknown';
}

/** Sliding-window counter: `hit` records an attempt and says whether it is within `max` per `windowMs`. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number, private readonly now: () => number = Date.now) {}
  hit(key: string): boolean {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    const ok = recent.length < this.max;
    if (ok) recent.push(t);
    this.hits.set(key, recent);
    return ok;
  }
  forget(key: string): void {
    this.hits.delete(key);
  }
}

/** Roaming bot `bot:N` belongs to gang (N-1) mod 3, so any 3+ bots cover all three gangs. */
export function gangOfBot(botId: string): string | null {
  const n = Number(botId.slice(4));
  if (!botId.startsWith('bot:') || !Number.isInteger(n) || n < 1) return null;
  return BOT_GANGS[(n - 1) % BOT_GANGS.length]?.id ?? null;
}

/** Raw display-name input longer than this is refused before any normalising. */
const MAX_NAME_RAW = 64;

/**
 * Display name: control/format characters (bidi overrides, zero-width) removed, whitespace
 * collapsed, trimmed, at most 16 chars; 'Jugador' when empty, not a string, or longer than 64 raw.
 */
export function cleanName(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > MAX_NAME_RAW) return DEFAULT_NAME;
  const n = Array.from(raw.replace(/[\p{Cc}\p{Cf}]/gu, (c) => (/\s/.test(c) ? ' ' : '')).replace(/\s+/g, ' ').trim().replace(/\s*\(bot\)\s*$/i, '')).slice(0, MAX_NAME).join('').trim();
  return n.length > 0 ? n : DEFAULT_NAME;
}

/** Manual-testing aid: delays handling of every input message by this many ms (MG_DEV_LAG_MS). */
const DEV_LAG_MS = Math.max(0, Number(process.env.MG_DEV_LAG_MS ?? 0) || 0);

/** A validated input; `take` is absent when the client did not send it. */
export type ParsedInput = Omit<PlayerInput, 'take'> & { take?: number };

/** Per player, at most one `takeRefused` is sent per this many ms; extra ones are dropped. */
export const TAKE_REFUSED_EVERY_MS = 1000;

const isCounter = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/**
 * Validates a client "input" message (`PlayerInput` plus `seq`). Buttons count only when exactly
 * `true`; a non-finite `aim` becomes 0; `use`/`start`/`seq` must be finite non-negative integers or
 * the whole message is dropped (null). `take` is optional: absent, the input carries none (the room keeps the
 * player's last value, so no press); present, it must be a counter like `use`.
 */
export function parseInput(m: unknown): { input: ParsedInput; seq: number } | null {
  if (typeof m !== 'object' || m === null) return null;
  const r = m as Record<string, unknown>;
  if (!isCounter(r.use) || !isCounter(r.start) || !isCounter(r.seq)) return null;
  if (r.take !== undefined && !isCounter(r.take)) return null;
  const input: ParsedInput = {
    up: r.up === true,
    down: r.down === true,
    left: r.left === true,
    right: r.right === true,
    fire: r.fire === true,
    aim: typeof r.aim === 'number' && Number.isFinite(r.aim) ? r.aim : 0,
    use: r.use,
    start: r.start,
    ...(r.take !== undefined ? { take: r.take } : {}),
  };
  return { input, seq: r.seq };
}

/** The live CityRoom, if any. Only one may exist per process ("one room"), even if a client calls create. */
let liveRoom: CityRoom | null = null;
/** Writes the live room's world file now (process shutdown). */
export function flushLiveWorld(): void {
  liveRoom?.flushWorld();
}

/** The one authoritative room: owns the World, steps it at SIM_HZ, mirrors it into the schema. */
export class CityRoom extends Room<CityState> {
  maxClients = MAX_PLAYERS;
  /** The single room lives for the whole process, even while empty. */
  autoDispose = false;
  state = new CityState();
  world!: World;
  /** Grace for a dropped connection (tests shorten it). */
  reconnectSeconds = RECONNECT_SECONDS;
  /** A connection that stays crewless this long is disconnected (tests shorten it). */
  lobbyMs = LOBBY_MS;
  /** Crewless "lobby" clients (state, no avatar): session -> Date.now() they joined or lost their crew. */
  private lobbySince = new Map<string, number>();
  /**
   * Latest validated input per session, with its arrival time. `input` latches `fire` (OR) and the
   * press counters (max) across messages until a tick consumes it, so a click shorter than a tick
   * still counts; `raw` is the last message as sent, what `input` falls back to once consumed.
   */
  private latest = new Map<string, { input: PlayerInput; raw: PlayerInput; seq: number; at: number; consumed: boolean }>();
  /** Sessions whose connection dropped and that may still reconnect, with the pending reconnection. */
  private awaiting = new Map<string, { reject: () => void }>();
  /** Persisted turf world: accounts, crews, clock (and, from Task 4, territory). */
  data!: WorldData;
  store!: WorldStore;
  turfClock!: TurfClock;
  accounts!: Accounts;
  territory!: Territory;
  /** The sim's view of the turf (World.turf), kept in sync with Territory. */
  turf!: TurfView;
  private turfTimer: ReturnType<typeof setInterval> | null = null;
  /** Away summary handed out at login, kept per session so a 'hello' can repeat the welcome. */
  private awayOf = new Map<string, AwayRec>();
  /** Session -> player account, and the account's live session (one per account). */
  private accountOf = new Map<string, string>();
  private sessionOf = new Map<string, Client>();
  /** The code handed out at registration, kept per session only so a 'hello' can repeat the welcome. */
  private newCodes = new Map<string, string>();
  /** Per session, the seq of the latest input applied in a tick; mirrored as PlayerS.ackSeq. */
  private acks = new Map<string, number>();
  /** Events raised outside a tick (leave), broadcast with the next tick's. */
  private pending: GameEvent[] = [];
  /** Session -> Date.now() of the last takeRefused sent to it. */
  private refusedAt = new Map<string, number>();
  /** Session -> Date.now() of its recent buy messages (rate limit). */
  private buyAt = new Map<string, number[]>();
  /** Code-less registrations per client IP (REGISTER_MAX per REGISTER_WINDOW_MS). */
  private registrations = new RateLimiter(REGISTER_MAX, REGISTER_WINDOW_MS);
  /** Per session: crew:create, crew:join (+ crew:rejoin) attempts, and crew:info requests. */
  private crewCreates = new RateLimiter(CREW_ACTION_MAX, CREW_ACTION_WINDOW_MS);
  private crewJoins = new RateLimiter(CREW_ACTION_MAX, CREW_ACTION_WINDOW_MS);
  private crewInfos = new RateLimiter(1, CREW_INFO_EVERY_MS);

  onCreate(opts: { seed?: unknown } = {}): void {
    if (liveRoom) throw new Error('the city room already exists');
    // Load the world first: an unusable world file throws here and the room never starts.
    this.store = new WorldStore(worldFilePath());
    this.data = this.store.load();
    // A blocks.json other than the one the world was saved against refuses to start (or remaps with MG_REMAP_BLOCKS=1).
    reconcileBlocks(this.data, getBlocks().blocks, getBlocksHash(), { remap: process.env.MG_REMAP_BLOCKS === '1', log: (m) => console.error(`[world] ${m}`) });
    this.turfClock = new TurfClock();
    this.turfClock.load(this.data.clock);
    this.accounts = new Accounts(this.data, this.turfClock);
    liveRoom = this;
    const seed = typeof opts.seed === 'number' && Number.isFinite(opts.seed) ? opts.seed : Math.floor(Math.random() * 2 ** 31);
    this.world = createWorld(getGameMap(), seed);
    const blocks = getBlocks();
    this.territory = new Territory(blocks, this.data, this.turfClock, makeRng(seed ^ 0x7e2f).next);
    this.territory.initGangs(); // first run: the three gang regions; later runs: no-op
    this.territory.backfillStartingTurf(); // crews created before territory existed
    this.turf = {
      blocks, owner: new Map(), underAttack: new Set(), crewOf: new Map(), gangOf: new Map(),
      attackable: (blockId, crewId) => this.territory.isAttackable(blockId, crewId),
      // Bot-gang blocks: GANG_DEFENDERS / GANG_DEFENDER_RESPAWN_S (solo-takeable); player crews: 2 + hires / 20 s.
      defenderCount: (blockId) => (isGang(this.territory.owner(blockId)) ? GANG_DEFENDERS : DEFENDERS_BASE + this.territory.hiresOn(blockId)),
      defenderRespawnS: (blockId) => (isGang(this.territory.owner(blockId)) ? GANG_DEFENDER_RESPAWN_S : DEFENDER_RESPAWN_S),
    };
    for (const b of blocks.blocks) {
      const o = this.territory.owner(b.id);
      this.turf.owner.set(b.id, o);
      this.state.owners.set(String(b.id), o);
    }
    this.territory.onChange((e) => {
      this.turf.owner.set(e.blockId, e.to);
      this.state.owners.set(String(e.blockId), e.to);
      // Any owner change (raid, shuffle, decay, another attack's win) ends a live attack on that block at once.
      this.pending.push(...cancelAttack(this.world, e.blockId));
    });
    this.world.turf = this.turf;
    this.persist();
    this.turfTimer = setInterval(() => this.turfTick(), TURF_TICK_MS);
    this.turfTimer.unref?.();
    this.syncBots();
    this.setPatchRate(PATCH_MS);
    this.setSeatReservationTime(60); // slow devices build the map before connecting; the 15 s default expires
    this.setSimulationInterval((dtMs) => this.tick(dtMs), 1000 / SIM_HZ);
    this.onMessage('input', (client, msg: unknown) => {
      const parsed = parseInput(msg);
      if (!parsed) return;
      const store = (): void => {
        if (!this.world.players.has(client.sessionId)) return; // left while delayed
        const prev = this.latest.get(client.sessionId);
        // No `take` sent: keep the last value (never a press).
        const take = parsed.input.take ?? prev?.input.take ?? this.world.players.get(client.sessionId)?.lastTake ?? 0;
        const raw: PlayerInput = { ...parsed.input, take };
        const input = prev && !prev.consumed
          ? { ...raw, fire: raw.fire || prev.input.fire, use: Math.max(raw.use, prev.input.use), start: Math.max(raw.start, prev.input.start), take: Math.max(raw.take, prev.input.take) }
          : raw;
        this.latest.set(client.sessionId, { input, raw, seq: parsed.seq, at: Date.now(), consumed: false });
      };
      if (DEV_LAG_MS > 0) setTimeout(store, DEV_LAG_MS);
      else store();
    });
    this.onMessage('hello', (client) => this.sendWelcome(client));
    const msgObj = (m: unknown): Record<string, unknown> => (typeof m === 'object' && m !== null ? m as Record<string, unknown> : {});
    const crewReply = (client: Client, r: CrewRec | { error: string }): void => {
      if (isErr(r)) client.send('crewError', { error: r.error });
      else {
        this.syncCrewOf(client.sessionId);
        this.ensureAvatar(client.sessionId);
        client.send('crew', { crew: r });
        this.persist();
      }
    };
    this.onMessage('crew:create', (client, m: unknown) => {
      const pid = this.accountOf.get(client.sessionId);
      if (!pid) return;
      if (!this.crewCreates.hit(client.sessionId)) { client.send('crewError', { error: 'rate' }); return; }
      const r = msgObj(m);
      const made = this.accounts.createCrew(pid, r.name as string, r.colour as string);
      if (!isErr(made)) this.territory.grantStartingTurf(made.id); // starter crews only; [] otherwise
      crewReply(client, made);
    });
    this.onMessage('crew:join', (client, m: unknown) => {
      const pid = this.accountOf.get(client.sessionId);
      if (!pid) return;
      if (!this.crewJoins.hit(client.sessionId)) { client.send('crewError', { error: 'rate' }); return; }
      crewReply(client, this.accounts.joinCrew(pid, msgObj(m).invite as string));
    });
    // "Volver a <banda>": reactivates the dormant crew this player was last in (counts as a join attempt).
    this.onMessage('crew:rejoin', (client) => {
      const pid = this.accountOf.get(client.sessionId);
      if (!pid) return;
      if (!this.crewJoins.hit(client.sessionId)) { client.send('crewError', { error: 'rate' }); return; }
      crewReply(client, this.accounts.rejoinCrew(pid));
    });
    this.onMessage('crew:leave', (client) => {
      const pid = this.accountOf.get(client.sessionId);
      if (!pid) return;
      this.accounts.leaveCrew(pid);
      this.syncCrewOf(client.sessionId);
      // Back to the crew step: the avatar leaves the sim and the lobby timer starts, like any crewless client.
      this.removeAvatar(client.sessionId);
      if (!this.lobbySince.has(client.sessionId)) this.lobbySince.set(client.sessionId, Date.now());
      this.persist();
      const prev = this.accounts.prevCrew(pid);
      client.send('crew', { crew: null, ...(prev ? { prev } : {}) });
    });
    // The requester's own crew only: members (online dots), invite, bank, turf and its last raid lines.
    this.onMessage('crew:info', (client) => {
      const pid = this.accountOf.get(client.sessionId);
      const crew = pid ? this.accounts.crewOf(pid) : null;
      if (!crew || !this.crewInfos.hit(client.sessionId)) return;
      client.send('crew:info', buildCrewInfo({
        data: this.data, crew, turf: this.territory.blocksOf(crew.id).length, now: this.turfClock.seconds(),
        online: (playerId) => this.sessionOf.has(playerId), blockName: (id) => this.turf.blocks.byId.get(id)?.name ?? `Manzana ${id}`,
      }));
    });
    this.onMessage('buy', (client, m: unknown) => {
      const pid = this.accountOf.get(client.sessionId);
      if (!pid) return;
      // Rate limit first, counting every attempt: BUY_RATE per second per player.
      const now = Date.now();
      const recent = (this.buyAt.get(client.sessionId) ?? []).filter((t) => now - t < 1000);
      recent.push(now);
      this.buyAt.set(client.sessionId, recent);
      if (recent.length > BUY_RATE) { client.send('buyError', { error: 'rate' }); return; }
      const req = parseBuy(m);
      if (!req) { client.send('buyError', { error: 'item' }); return; }
      const crewId = this.accounts.player(pid)?.crewId;
      if (!crewId) { client.send('buyError', { error: 'crew' }); return; }
      const r = buy(
        { data: this.data, clock: this.turfClock, territory: this.territory, blocks: this.turf.blocks, world: this.world },
        crewId, client.sessionId, req.item, req.blockId !== undefined ? { blockId: req.blockId } : {},
      );
      if (!r.ok) { client.send('buyError', { error: r.error }); return; }
      this.persist();
      client.send('bought', { item: req.item, bank: r.bank });
    });
    // Manual-testing aid only, never on unless the server is started with MG_DEV_TELEPORT=1.
    if (process.env.MG_DEV_TELEPORT === '1') {
      this.onMessage('dev:teleport', (client, m: unknown) => {
        const r = (typeof m === 'object' && m !== null ? m : {}) as Record<string, unknown>;
        const p = this.world.players.get(client.sessionId);
        if (!p || p.carId !== null || typeof r.x !== 'number' || typeof r.y !== 'number' || !Number.isFinite(r.x) || !Number.isFinite(r.y)) return;
        // `exact`: stand on the point itself when it is not inside a wall (built-up blocks have no clear circles to snap to).
        const at = r.exact === true && !isSolid(this.world.map.collision, { x: r.x, y: r.y })
          ? { x: r.x, y: r.y }
          : findFreeSpot(this.world.map, { x: r.x, y: r.y }, WALKER_RADIUS);
        p.x = at.x;
        p.y = at.y;
      });
      // Jumps the turf clock forward (offline raids, income, away summary) and lets Territory catch up now.
      this.onMessage('dev:advance', (_client, m: unknown) => {
        const sec = (typeof m === 'object' && m !== null ? (m as Record<string, unknown>).seconds : undefined);
        if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0 || sec > 7 * 86400) return;
        this.turfClock.advance(sec);
        this.turfTick();
      });
    }
  }

  onDispose(): void {
    if (this.turfTimer) clearInterval(this.turfTimer);
    this.turfTimer = null;
    this.flushWorld();
    if (liveRoom === this) liveRoom = null;
  }

  /** Writes the world file now (shutdown). */
  flushWorld(): void {
    if (!this.store) return;
    this.data.clock = this.turfClock.seconds();
    this.store.save(this.data);
    this.store.flush();
  }

  /** Crews with a connected member (a session inside the reconnection grace counts as connected). */
  onlineCrews(): Set<string> {
    const out = new Set<string>();
    for (const pid of this.sessionOf.keys()) {
      const c = this.accounts.player(pid)?.crewId;
      if (c) out.add(c);
    }
    return out;
  }

  /** The turf timer: advances the turf clock, resolves the territory processes, persists (debounced). */
  turfTick(): void {
    this.turfClock.tick();
    const now = Date.now();
    for (const [id, since] of this.lobbySince) {
      if (now - since < this.lobbyMs) continue;
      this.lobbySince.delete(id);
      this.clients.getById(id)?.leave();
    }
    const online = this.onlineCrews();
    this.accounts.expireInactive(online); // crews nobody has seen for CREW_INACTIVE go dormant (decay starts below)
    this.territory.tick(online);
    this.persist();
  }

  /** World.turf.crewOf for one session, from its account's crew. */
  private syncCrewOf(sessionId: string): void {
    const pid = this.accountOf.get(sessionId);
    const crew = pid ? this.accounts.player(pid)?.crewId : null;
    if (crew) this.turf.crewOf.set(sessionId, crew);
    else this.turf.crewOf.delete(sessionId);
  }

  /** Queues a (debounced) world write with the current clock. */
  private persist(): void {
    this.data.clock = this.turfClock.seconds();
    this.store.save(this.data);
    this.syncCrews();
  }

  /**
   * Mirrors the player crews (never the invite code) into the schema. A dormant crew stays mirrored,
   * flagged `dormant`, while it still holds blocks (the map shows its turf muted, with its name).
   */
  private syncCrews(): void {
    const live = new Set<string>();
    for (const c of this.data.crews) {
      const dormant = c.dormantSince !== null || c.members.length === 0;
      if (dormant && this.territory.blockCount(c.id) === 0) continue;
      live.add(c.id);
      let s = this.state.crews.get(c.id);
      const fresh = !s;
      if (!s) s = new CrewS();
      if (s.id !== c.id) s.id = c.id;
      if (s.name !== c.name) s.name = c.name;
      if (s.colour !== c.colour) s.colour = c.colour;
      if (s.bank !== c.bank) s.bank = c.bank;
      if (s.members !== c.members.length) s.members = c.members.length;
      if (s.dormant !== dormant) s.dormant = dormant;
      if (fresh) this.state.crews.set(c.id, s);
    }
    for (const id of Array.from(this.state.crews.keys())) if (!live.has(id)) this.state.crews.delete(id);
  }

  /** A delivery pays the deliverer's crew bank; players without an account or crew (bots, crewless) earn nothing. */
  creditDelivery(sessionId: string, payout: number): void {
    const pid = this.accountOf.get(sessionId);
    const crewId = pid ? this.accounts.player(pid)?.crewId : null;
    const crew = crewId ? this.data.crews.find((c) => c.id === crewId) : undefined;
    if (!crew || !(payout > 0) || !Number.isFinite(payout)) return;
    crew.bank += payout;
    this.persist();
  }

  /**
   * Join options `{ code?, name? }`: a code logs into that account (a bad code is refused); no code
   * registers a new account under `name` (the pre-onboarding client still joins this way).
   */
  /** Code-less joins register an account: at most REGISTER_MAX per client IP per REGISTER_WINDOW_MS. */
  onAuth(_client: Client, opts: { code?: unknown } = {}, ctx?: AuthContext): true {
    const hasCode = opts.code !== undefined && opts.code !== '';
    if (!hasCode && !this.registrations.hit(clientIp(ctx ?? {}))) throw new ServerError(REGISTER_LIMIT_CODE, REGISTER_LIMIT_REASON);
    return true;
  }

  onJoin(client: Client, opts: { code?: unknown; name?: unknown } = {}): void {
    let playerId: string;
    let name: string;
    if (opts.code !== undefined && opts.code !== '') {
      const rec = typeof opts.code === 'string' ? this.accounts.login(opts.code) : null;
      if (!rec) throw new ServerError(4004, 'codigo-invalido');
      playerId = rec.id;
      name = rec.name;
    } else {
      name = cleanName(opts.name);
      const reg = this.accounts.register(name);
      playerId = reg.playerId;
      this.newCodes.set(client.sessionId, reg.code);
      this.persist();
    }
    // One live session per account: a newer tab replaces the older one (kicked, or dropped from its
    // reconnection grace) before the newcomer's player is added, so there is never a duplicate.
    const prev = this.sessionOf.get(playerId);
    if (prev) {
      const pending = this.awaiting.get(prev.sessionId);
      this.dropPlayer(prev.sessionId, true);
      if (pending) pending.reject();
      else prev.leave(KICK_CODE, KICK_REASON);
    }
    this.accountOf.set(client.sessionId, playerId);
    this.sessionOf.set(playerId, client);
    this.accounts.touch(playerId);
    // a same-code takeover of a live (or in-grace) session is not a return from being away
    if (!prev && !this.newCodes.has(client.sessionId)) this.awayOf.set(client.sessionId, this.territory.awaySummary(playerId));
    this.syncCrewOf(client.sessionId);
    this.ensureAvatar(client.sessionId); // crewless: stays a lobby client until it creates or joins a crew
    this.sendWelcome(client);
  }

  /**
   * Puts a session's player in the world, spawned in its crew's turf, once it has a crew; a crewless
   * session gets no avatar (it cannot be shot at behind the onboarding screens).
   */
  private ensureAvatar(sessionId: string): void {
    const pid = this.accountOf.get(sessionId);
    const rec = pid ? this.accounts.player(pid) : undefined;
    if (!rec) return;
    if (!rec.crewId) {
      if (!this.lobbySince.has(sessionId)) this.lobbySince.set(sessionId, Date.now());
      return;
    }
    this.lobbySince.delete(sessionId);
    if (this.world.players.has(sessionId)) return;
    this.syncCrewOf(sessionId); // before addPlayer, so the spawn lands in the crew's turf
    addPlayer(this.world, sessionId, rec.name);
    this.syncBots();
  }

  private sendWelcome(client: Client): void {
    const playerId = this.accountOf.get(client.sessionId);
    if (!playerId) return;
    const code = this.newCodes.get(client.sessionId);
    const away = this.awayOf.get(client.sessionId);
    const prev = this.accounts.prevCrew(playerId);
    client.send('welcome', {
      playerId, ...(code !== undefined ? { code } : {}), crew: this.accounts.crewOf(playerId), ...(away !== undefined ? { away } : {}), ...(prev ? { prev } : {}),
    });
  }

  async onLeave(client: Client, consented?: boolean): Promise<void> {
    const id = client.sessionId;
    this.latest.delete(id); // idle while away: the car coasts to a stop, a package stays carried
    if (!consented && this.world.players.has(id)) {
      try {
        const reconnection = this.allowReconnection(client, this.reconnectSeconds);
        this.awaiting.set(id, { reject: () => reconnection.reject(new Error('replaced by a same-code join')) });
        const back = await reconnection;
        this.awaiting.delete(id);
        const pid = this.accountOf.get(id);
        if (pid && this.sessionOf.get(pid)?.sessionId === id) this.sessionOf.set(pid, back);
        return; // same sessionId, same player
      } catch {
        this.awaiting.delete(id);
      }
    }
    this.dropPlayer(id);
  }

  /** Removes a player (and its session's account binding) for good; `replaced` = a newer session of the same account takes over. */
  private dropPlayer(id: string, replaced = false): void {
    const pid = this.accountOf.get(id);
    if (pid !== undefined) {
      this.accountOf.delete(id);
      this.lobbySince.delete(id);
      this.newCodes.delete(id);
      this.awayOf.delete(id);
      this.turf.crewOf.delete(id);
      if (this.sessionOf.get(pid)?.sessionId === id) {
        this.sessionOf.delete(pid);
        if (!replaced) {
          this.territory.playerLeft(pid); // its "while you were away" starts now
          this.accounts.touch(pid);
          this.persist();
        }
      }
      this.crewCreates.forget(id);
      this.crewJoins.forget(id);
      this.crewInfos.forget(id);
    }
    this.removeAvatar(id);
  }

  /** Takes a session's player out of the sim (and its per-session input state); the session itself stays. */
  private removeAvatar(id: string): void {
    const p = this.world.players.get(id);
    if (!p) return;
    this.latest.delete(id);
    this.acks.delete(id);
    this.refusedAt.delete(id);
    this.buyAt.delete(id);
    this.pending.push(...removePlayer(this.world, id));
    this.syncBots();
  }

  /**
   * Keeps humans + bots at ROUND_PARTICIPANTS. Humans are the non-bot players in the world, which
   * includes clients inside the reconnection grace (they are replaced only when the grace ends).
   */
  private syncBots(): void {
    let humans = 0;
    for (const p of this.world.players.values()) if (!p.bot) humans++;
    this.pending.push(...syncBots(this.world, humans));
    const gangs = this.turf.gangOf;
    for (const id of Array.from(gangs.keys())) if (!this.world.players.has(id)) gangs.delete(id);
    for (const p of this.world.players.values()) {
      const g = p.bot ? gangOfBot(p.id) : null;
      if (g) gangs.set(p.id, g);
    }
    mirrorWorld(this.world, this.state, this.acks);
  }

  /** Humans (non-bots) in the sim; crewless lobby clients have no avatar and so do not count. */
  private humansInSim(): number {
    let n = 0;
    for (const p of this.world.players.values()) if (!p.bot) n++;
    return n;
  }

  private tick(dtMs: number): void {
    // Empty world: the action sim sleeps (bots stay put); the turf timer keeps Territory running.
    // Sim events raised meanwhile (a leaver's exit, bot churn) are stale by the time someone joins:
    // only the turf ones (attack start/win/fail) are kept for the next broadcast.
    if (this.humansInSim() === 0) {
      if (this.pending.length > 0) this.pending = this.pending.filter((e) => e.type.startsWith('attack'));
      return;
    }
    const now = Date.now();
    const inputs = new Map<string, PlayerInput>();
    for (const [id, l] of this.latest) {
      // A stale input keeps its counters but releases every button.
      inputs.set(id, now - l.at > INPUT_STALE_MS
        ? { up: false, down: false, left: false, right: false, fire: false, aim: l.input.aim, use: l.input.use, start: l.input.start, take: l.input.take }
        : l.input);
      this.acks.set(id, l.seq);
      // Consumed: the latch resets to the last message as sent (counters stay monotonic either way).
      l.input = { ...l.raw, use: Math.max(l.raw.use, l.input.use), start: Math.max(l.raw.start, l.input.start), take: Math.max(l.raw.take, l.input.take) };
      l.consumed = true;
    }
    for (const p of this.world.players.values()) {
      if (p.bot) continue;
      const l = this.latest.get(p.id);
      p.away = this.awaiting.has(p.id) || (l !== undefined && now - l.at > INPUT_STALE_MS);
    }
    const stepped = stepWorld(this.world, inputs, dtMs / 1000);
    let won = false;
    for (const e of stepped) {
      if (e.type === 'delivered') this.creditDelivery(e.playerId, e.payout);
      if (e.type !== 'attackWon') continue;
      this.territory.setOwner(e.blockId, e.attackerCrew, 'attack');
      won = true;
    }
    if (won) this.persist();
    const all = this.pending.concat(stepped);
    this.pending = [];
    mirrorWorld(this.world, this.state, this.acks);
    // takeRefused goes only to the presser, at most once per TAKE_REFUSED_EVERY_MS; everything else to everyone.
    const events: GameEvent[] = [];
    for (const e of all) {
      if (e.type !== 'takeRefused') {
        events.push(e);
        continue;
      }
      const last = this.refusedAt.get(e.playerId);
      if (last !== undefined && now - last < TAKE_REFUSED_EVERY_MS) continue;
      const c = this.clients.getById(e.playerId);
      if (!c) continue;
      this.refusedAt.set(e.playerId, now);
      c.send('events', [e]);
    }
    if (events.length > 0) this.broadcast('events', events);
  }
}
