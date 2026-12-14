import type { Block, BlockIndex } from '@mg/shared';
import {
  BOT_GANGS, DORMANT_DECAY, GANG_PREFIX, GANG_SHUFFLE_EVERY, HOUR, INCOME_PER_BLOCK_HOUR, RAID_LOG_KEEP, RAID_LOG_MAX,
  RAID_LOSS_WINDOW, RAID_MAX, RAID_MAX_LOSSES, RAID_MIN, RAID_WIN, RAID_WIN_MIN, RAID_WIN_PER_HIRE, STARTING_BLOCKS, STARTING_MIN_DIST,
} from './config';
import { AWAY_KEEP, emptyAway, type AwayRec, type CrewRec, type WorldData } from './store';

/** Why a block changed hands. 'start' = a new crew's starting turf. */
export type OwnerCause = 'start' | 'attack' | 'raid' | 'shuffle' | 'dormant';

export type TurfEvent =
  | { type: 'owner'; blockId: number; from: string; to: string; cause: OwnerCause }
  | { type: 'income'; crewId: string; amount: number }
  | { type: 'raid'; crewId: string; blockId: number; gang: string; won: boolean };
export type OwnerEvent = Extract<TurfEvent, { type: 'owner' }>;

export const isGang = (id: string | undefined): id is string => id !== undefined && id.startsWith(GANG_PREFIX);

const GANG_IDS: readonly string[] = BOT_GANGS.map((g) => g.id);
/** Block-seconds per whole dollar of income. */
const BLOCK_SECONDS_PER_DOLLAR = HOUR / INCOME_PER_BLOCK_HOUR;

const byId = (a: number, b: number): number => a - b;

/** Records a block in an away category: the total goes up, only the last AWAY_KEEP ids are kept. */
function note(r: AwayRec, kind: 'lost' | 'won' | 'defended', blockId: number): void {
  r[kind].push(blockId);
  if (r[kind].length > AWAY_KEEP) r[kind].splice(0, r[kind].length - AWAY_KEEP);
  r[`${kind}Count`]++;
}

/**
 * Block ownership over WorldData (mutated in place; the caller persists): bot-gang regions, crew
 * starting turf, the attack rules, and the abstract turf-clock processes (income, gang shuffles,
 * raids on offline crews, dormant decay). Every time comes from `clock.seconds()` and every random
 * choice from `rng`, so a fake clock + seeded rng make it deterministic.
 */
export class Territory {
  /** Owner id -> number of blocks. */
  private readonly counts = new Map<string, number>();
  private readonly listeners: ((e: OwnerEvent) => void)[] = [];

  constructor(
    private readonly blocks: BlockIndex,
    private readonly data: WorldData,
    private readonly clock: { seconds(): number },
    private readonly rng: () => number,
  ) {
    for (const [b, o] of Object.entries(data.owners)) {
      if (blocks.byId.has(Number(b))) this.counts.set(o, (this.counts.get(o) ?? 0) + 1);
      else delete data.owners[Number(b)]; // a block that no longer exists (regenerated blocks.json)
    }
  }

  // ---- queries -------------------------------------------------------------------------------

  /** Owner id of a block ('' for an unknown block or before initGangs). */
  owner(blockId: number): string {
    return this.data.owners[blockId] ?? '';
  }

  blockCount(ownerId: string): number {
    return this.counts.get(ownerId) ?? 0;
  }

  blocksOf(ownerId: string): number[] {
    const out: number[] = [];
    for (const b of this.blocks.blocks) if (this.data.owners[b.id] === ownerId) out.push(b.id);
    return out;
  }

  private crew(id: string): CrewRec | undefined {
    return this.data.crews.find((c) => c.id === id);
  }

  private block(id: number): Block {
    const b = this.blocks.byId.get(id);
    if (!b) throw new Error(`unknown block ${id}`);
    return b;
  }

  private dist(a: number, b: number): number {
    const p = this.block(a).centroid;
    const q = this.block(b).centroid;
    return Math.hypot(p.x - q.x, p.y - q.y);
  }

  private pick<T>(a: readonly T[]): T {
    const v = a[Math.min(a.length - 1, Math.floor(this.rng() * a.length))];
    if (v === undefined) throw new Error('pick from an empty list');
    return v;
  }

  /**
   * Whether `byOwner` (crew or gang id) may attack `blockId` now:
   * - never its own block;
   * - neighbour rule: the block touches one of byOwner's blocks; a crew with 0 blocks may instead
   *   attack any bot-gang block (re-entry);
   * - a crew within its new-crew protection is immune to player crews;
   * - a crew's home block is immune to bot gangs.
   */
  isAttackable(blockId: number, byOwner: string): boolean {
    const cur = this.data.owners[blockId];
    if (cur === undefined || cur === byOwner || !this.blocks.byId.has(blockId)) return false;
    if (!isGang(cur)) {
      const target = this.crew(cur);
      if (isGang(byOwner)) {
        if (target?.home === blockId) return false;
      } else if (target && target.protectedUntil > this.clock.seconds()) return false;
    }
    if (!isGang(byOwner) && this.blockCount(byOwner) === 0) return isGang(cur);
    return this.block(blockId).neighbours.some((n) => this.data.owners[n] === byOwner);
  }

  /** Chance a bot-gang raid on `blockId` wins: 35 % minus 10 % per active hired defender there (min 5 %). */
  raidWinChance(blockId: number): number {
    return Math.max(RAID_WIN_MIN, RAID_WIN - RAID_WIN_PER_HIRE * this.hiresOn(blockId));
  }

  /** Unexpired hired defenders the block's current owner has on it. */
  hiresOn(blockId: number): number {
    const owner = this.data.owners[blockId];
    const now = this.clock.seconds();
    return this.data.hires.filter((h) => h.crewId === owner && h.blockId === blockId && h.until > now).length;
  }

  // ---- changes -------------------------------------------------------------------------------

  /** Called for every ownership change (including those made inside tick). */
  onChange(cb: (e: OwnerEvent) => void): void {
    this.listeners.push(cb);
  }

  setOwner(blockId: number, ownerId: string, cause: OwnerCause): void {
    this.change(blockId, ownerId, cause);
  }

  private change(blockId: number, to: string, cause: OwnerCause): OwnerEvent | null {
    this.block(blockId);
    const from = this.data.owners[blockId] ?? '';
    if (from === to) return null;
    this.data.owners[blockId] = to;
    if (from) this.counts.set(from, (this.counts.get(from) ?? 1) - 1);
    this.counts.set(to, (this.counts.get(to) ?? 0) + 1);
    if (cause !== 'start') {
      for (const r of this.awayRecs(from)) note(r, 'lost', blockId);
      for (const r of this.awayRecs(to)) note(r, 'won', blockId);
    }
    const e: OwnerEvent = { type: 'owner', blockId, from, to, cause };
    for (const cb of this.listeners) cb(e);
    return e;
  }

  // ---- world creation ------------------------------------------------------------------------

  /**
   * Gives every unowned block to a bot gang. On a fresh world (no gang owns anything) the unowned
   * blocks are split into one contiguous region per gang: gangs are shared out over the connected
   * pieces of the block graph by size, and inside a piece the regions grow by balanced BFS from
   * far-apart seeds. Later calls only fill blocks that appeared since (nearest gang).
   */
  initGangs(): void {
    const free = this.blocks.blocks.filter((b) => this.data.owners[b.id] === undefined).map((b) => b.id).sort(byId);
    if (free.length === 0) return;
    if (GANG_IDS.some((g) => this.blockCount(g) > 0)) {
      for (const id of free) this.change(id, this.nearestGang(id), 'shuffle');
      return;
    }
    const freeSet = new Set(free);
    const comps: number[][] = [];
    const seen = new Set<number>();
    for (const id of free) {
      if (seen.has(id)) continue;
      const comp: number[] = [];
      const q = [id];
      seen.add(id);
      while (q.length > 0) {
        const c = q.pop() as number;
        comp.push(c);
        for (const n of this.block(c).neighbours) if (freeSet.has(n) && !seen.has(n)) { seen.add(n); q.push(n); }
      }
      comps.push(comp.sort(byId));
    }
    comps.sort((a, b) => b.length - a.length || (a[0] ?? 0) - (b[0] ?? 0));
    // gangs per piece: one each for the largest pieces, extras to the piece with the most blocks per gang
    const share: number[] = comps.map((_, i) => (i < GANG_IDS.length ? 1 : 0));
    for (let extra = GANG_IDS.length - Math.min(comps.length, GANG_IDS.length); extra > 0; extra--) {
      let best = 0;
      for (let i = 1; i < comps.length; i++) {
        if ((comps[i]?.length ?? 0) / (share[i] ?? 1) > (comps[best]?.length ?? 0) / (share[best] ?? 1)) best = i;
      }
      share[best] = (share[best] ?? 0) + 1;
    }
    let g = 0;
    const leftovers: number[] = [];
    comps.forEach((comp, i) => {
      const k = share[i] ?? 0;
      if (k === 0) leftovers.push(...comp);
      else {
        this.growRegions(comp, GANG_IDS.slice(g, g + k));
        g += k;
      }
    });
    // more pieces than gangs (not the case for Martínez): each joins the nearest gang
    for (const id of leftovers) this.change(id, this.nearestGang(id), 'shuffle');
  }

  /** Splits a connected piece among `gangs` by balanced multi-source BFS from far-apart seeds. */
  private growRegions(comp: number[], gangs: readonly string[]): void {
    const inComp = new Set(comp);
    const seeds: number[] = [];
    // first seed: the block farthest from a random one (a rim block), then farthest-point seeding
    const r = this.pick(comp);
    let first = r;
    for (const id of comp) if (this.dist(id, r) > this.dist(first, r)) first = id;
    seeds.push(first);
    while (seeds.length < gangs.length) {
      let best = comp[0] as number;
      let bd = -1;
      for (const id of comp) {
        const d = Math.min(...seeds.map((s) => this.dist(id, s)));
        if (d > bd) { bd = d; best = id; }
      }
      seeds.push(best);
    }
    const queues = seeds.map((s) => [s]);
    const heads = seeds.map(() => 0);
    const sizes = seeds.map(() => 0);
    const assigned = new Map<number, number>();
    for (;;) {
      // the smallest region that can still grow takes the next block
      let gi = -1;
      for (let i = 0; i < seeds.length; i++) {
        const q = queues[i] as number[];
        while ((heads[i] as number) < q.length && assigned.has(q[heads[i] as number] as number)) heads[i] = (heads[i] as number) + 1;
        if ((heads[i] as number) < q.length && (gi < 0 || (sizes[i] as number) < (sizes[gi] as number))) gi = i;
      }
      if (gi < 0) break;
      const q = queues[gi] as number[];
      const id = q[heads[gi] as number] as number;
      heads[gi] = (heads[gi] as number) + 1;
      assigned.set(id, gi);
      sizes[gi] = (sizes[gi] as number) + 1;
      for (const n of [...this.block(id).neighbours].sort(byId)) if (inComp.has(n) && !assigned.has(n)) q.push(n);
    }
    for (const id of comp) this.change(id, gangs[assigned.get(id) ?? 0] as string, 'shuffle');
  }

  /** The gang owning the gang block nearest to `blockId` (centroids); the first gang if none owns any. */
  private nearestGang(blockId: number): string {
    let best = GANG_IDS[0] as string;
    let bd = Infinity;
    for (const b of this.blocks.blocks) {
      const o = this.data.owners[b.id];
      if (b.id === blockId || !isGang(o)) continue;
      const d = this.dist(b.id, blockId);
      if (d < bd) { bd = d; best = o; }
    }
    return best;
  }

  /**
   * A starter crew's starting turf: 3 adjacent bot-gang blocks, the first being its home block,
   * chosen at random among those at least STARTING_MIN_DIST from every player crew's turf (else
   * the farthest available). Only once per crew and only for a starter crew; [] otherwise.
   */
  grantStartingTurf(crewId: string): number[] {
    const crew = this.crew(crewId);
    if (!crew || !crew.starter || crew.home !== null || crew.dormantSince !== null || this.blockCount(crewId) > 0) return [];
    const crewBlocks = this.blocks.blocks.filter((b) => {
      const o = this.data.owners[b.id];
      return o !== undefined && !isGang(o) && o !== crewId;
    });
    const far = (id: number): number => {
      const c = this.block(id).centroid;
      let m = Infinity;
      for (const b of crewBlocks) m = Math.min(m, Math.hypot(b.centroid.x - c.x, b.centroid.y - c.y));
      return m;
    };
    const ok: number[][] = [];
    let best: number[] | null = null;
    let bestScore = -1;
    for (const b of this.blocks.blocks) {
      const t = this.triple(b.id);
      if (!t) continue;
      const score = Math.min(...t.map(far));
      if (score >= STARTING_MIN_DIST) ok.push(t);
      if (score > bestScore) { bestScore = score; best = t; }
    }
    const chosen = ok.length > 0 ? this.pick(ok) : best;
    if (!chosen) return [];
    for (const id of chosen) this.change(id, crewId, 'start');
    crew.home = chosen[0] ?? null;
    return chosen;
  }

  /**
   * Grants starting turf to every crew that should have it but has none (starter, active, no home,
   * 0 blocks), e.g. crews created before territory existed. Returns their ids.
   */
  backfillStartingTurf(): string[] {
    const out: string[] = [];
    for (const c of this.data.crews) {
      if (c.starter && c.dormantSince === null && c.home === null && this.blockCount(c.id) === 0 && this.grantStartingTurf(c.id).length > 0) out.push(c.id);
    }
    return out;
  }

  /** `home` plus its two nearest gang-owned neighbours (or one neighbour and one of its own), all gang blocks; null if none. */
  private triple(home: number): number[] | null {
    if (!isGang(this.data.owners[home])) return null;
    const gangNbrs = (id: number, not: number[]): number[] =>
      this.block(id).neighbours.filter((n) => !not.includes(n) && isGang(this.data.owners[n]) && this.blocks.byId.has(n))
        .sort((a, b) => this.dist(a, home) - this.dist(b, home) || a - b);
    const n1 = gangNbrs(home, [home]);
    const a = n1[0];
    if (a === undefined) return null;
    const b = n1[1] ?? gangNbrs(a, [home, a])[0];
    if (b === undefined) return null;
    const out = [home, a, b];
    return out.length === STARTING_BLOCKS ? out : null;
  }

  // ---- away summaries ------------------------------------------------------------------------

  /** Starts (if not already running) the away summary of a player who just went offline. */
  playerLeft(playerId: string): void {
    this.data.away[playerId] ??= emptyAway(this.clock.seconds());
  }

  /** What happened to the player's crew since it went offline; consumes the record (call on login). */
  awaySummary(playerId: string): AwayRec {
    const rec = this.data.away[playerId] ?? emptyAway(this.clock.seconds());
    delete this.data.away[playerId];
    return rec;
  }

  private awayRecs(crewId: string): AwayRec[] {
    if (!crewId || isGang(crewId)) return [];
    const crew = this.crew(crewId);
    if (!crew) return [];
    const out: AwayRec[] = [];
    for (const m of crew.members) {
      const r = this.data.away[m];
      if (r) out.push(r);
    }
    return out;
  }

  // ---- the turf-clock processes --------------------------------------------------------------

  /**
   * Resolves everything due between the last tick and now, in time order: income (exact, by the
   * block counts in force), gang shuffles, raids on crews with no member in `onlineCrews`, and
   * dormant decay. Any clock jump is handled (processes are replayed at their scheduled times).
   */
  tick(onlineCrews: Set<string>): TurfEvent[] {
    const now = this.clock.seconds();
    const d = this.data;
    const out: TurfEvent[] = [];
    // Expired hires no longer count for odds or defenders; drop them.
    if (d.hires.some((h) => h.until <= now)) d.hires = d.hires.filter((h) => h.until > now);
    if (!(now > d.turfAt)) return out;
    d.nextShuffle ??= d.turfAt + this.shuffleGap();
    for (const c of d.crews) {
      const active = c.dormantSince === null;
      if (active && !onlineCrews.has(c.id)) {
        for (const m of c.members) this.data.away[m] ??= emptyAway(d.turfAt);
      }
      if (!active || onlineCrews.has(c.id) || this.blockCount(c.id) === 0) delete d.nextRaid[c.id];
      else d.nextRaid[c.id] ??= d.turfAt + this.raidGap();
      if (active || this.blockCount(c.id) === 0) delete d.decayNext[c.id];
      else d.decayNext[c.id] ??= this.nextDecay(c, d.turfAt);
    }
    for (;;) {
      let due = now;
      let what: (() => void) | null = null;
      if (d.nextShuffle <= due) { due = d.nextShuffle; what = () => this.shuffle(due, out); }
      for (const [c, t] of Object.entries(d.nextRaid)) if (t < due || (t <= due && !what)) { due = t; what = () => this.raid(c, due, out); }
      for (const [c, t] of Object.entries(d.decayNext)) if (t < due || (t <= due && !what)) { due = t; what = () => this.decay(c, due, out); }
      this.accrue(due - d.turfAt, out);
      d.turfAt = due;
      if (!what) break;
      what();
    }
    return out;
  }

  private shuffleGap(): number {
    return GANG_SHUFFLE_EVERY * (0.9 + 0.2 * this.rng());
  }

  private raidGap(): number {
    return RAID_MIN + (RAID_MAX - RAID_MIN) * this.rng();
  }

  private accrue(dt: number, out: TurfEvent[]): void {
    if (dt <= 0) return;
    for (const c of this.data.crews) {
      const n = this.blockCount(c.id);
      if (c.dormantSince !== null || n === 0) continue;
      const acc = (this.data.incomeAcc[c.id] ?? 0) + n * dt;
      const dollars = Math.floor(acc / BLOCK_SECONDS_PER_DOLLAR + 1e-6);
      this.data.incomeAcc[c.id] = acc - dollars * BLOCK_SECONDS_PER_DOLLAR;
      if (dollars <= 0) continue;
      c.bank += dollars;
      for (const r of this.awayRecs(c.id)) r.income += dollars;
      out.push({ type: 'income', crewId: c.id, amount: dollars });
    }
  }

  /** A random gang border block goes to a neighbouring other gang (gangs only; a gang never loses its last block). */
  private shuffle(at: number, out: TurfEvent[]): void {
    this.data.nextShuffle = at + this.shuffleGap();
    const cands: { id: number; to: string[] }[] = [];
    for (const b of this.blocks.blocks) {
      const o = this.data.owners[b.id];
      if (!isGang(o) || this.blockCount(o) <= 1) continue;
      const to = [...new Set(b.neighbours.map((n) => this.data.owners[n]).filter((x): x is string => isGang(x) && x !== o))].sort();
      if (to.length > 0) cands.push({ id: b.id, to });
    }
    if (cands.length === 0) return;
    const c = this.pick(cands);
    const e = this.change(c.id, this.pick(c.to), 'shuffle');
    if (e) out.push(e);
  }

  /** An abstract bot-gang raid on an offline crew's border block (never the home block). */
  private raid(crewId: string, at: number, out: TurfEvent[]): void {
    const d = this.data;
    d.nextRaid[crewId] = at + this.raidGap();
    const crew = this.crew(crewId);
    if (!crew) { delete d.nextRaid[crewId]; return; }
    // at the loss cap the gang leaves this crew alone until a loss drops out of the window
    const recentLosses = d.raids.filter((r) => r.crewId === crewId && r.won && r.at > at - RAID_LOSS_WINDOW).length;
    if (recentLosses >= RAID_MAX_LOSSES) return;
    const border: { id: number; gangs: string[] }[] = [];
    for (const id of this.blocksOf(crewId)) {
      if (id === crew.home) continue;
      const nb = this.block(id).neighbours.map((n) => d.owners[n]);
      if (!nb.some((o) => o !== crewId)) continue;
      border.push({ id, gangs: [...new Set(nb.filter((o): o is string => isGang(o)))].sort() });
    }
    if (border.length === 0) return;
    const nextToGang = border.filter((b) => b.gangs.length > 0);
    const target = this.pick(nextToGang.length > 0 ? nextToGang : border);
    const gang = target.gangs.length > 0 ? this.pick(target.gangs) : this.nearestGang(target.id);
    const won = this.rng() < this.raidWinChance(target.id);
    d.raids.push({ at, crewId, blockId: target.id, gang, won });
    if (d.raids.length > RAID_LOG_MAX) d.raids = d.raids.filter((r) => r.at > at - RAID_LOG_KEEP);
    out.push({ type: 'raid', crewId, blockId: target.id, gang, won });
    if (won) {
      const e = this.change(target.id, gang, 'raid');
      if (e) out.push(e);
    } else for (const r of this.awayRecs(crewId)) note(r, 'defended', target.id);
  }

  /** When the next of a dormant crew's blocks reverts: the rest spread evenly up to dormantSince + 48 h. */
  private nextDecay(crew: CrewRec, from: number): number {
    const end = (crew.dormantSince ?? from) + DORMANT_DECAY;
    const left = this.blockCount(crew.id);
    return left > 0 ? from + Math.max(0, end - from) / left : from;
  }

  /** One block of a dormant crew (the one nearest a gang; the home block last) reverts to the nearest gang. */
  private decay(crewId: string, at: number, out: TurfEvent[]): void {
    const crew = this.crew(crewId);
    const mine = this.blocksOf(crewId);
    if (!crew || mine.length === 0) { delete this.data.decayNext[crewId]; return; }
    const gapTo = (id: number): number => {
      let m = Infinity;
      for (const b of this.blocks.blocks) if (isGang(this.data.owners[b.id])) m = Math.min(m, this.dist(b.id, id));
      return m;
    };
    const rest = mine.filter((id) => id !== crew.home);
    let pick = (rest.length > 0 ? rest[0] : mine[0]) as number;
    let pd = Infinity;
    for (const id of rest) {
      const g = gapTo(id);
      if (g < pd) { pd = g; pick = id; }
    }
    const e = this.change(pick, this.nearestGang(pick), 'dormant');
    if (e) out.push(e);
    if (this.blockCount(crewId) > 0) this.data.decayNext[crewId] = this.nextDecay(crew, at);
    else delete this.data.decayNext[crewId];
  }
}

