/** Pure turf-HUD helpers (no Phaser), unit-tested in test/turfHud.test.ts. All copy es-AR. */
import { BOT_GANGS, zoneAt, type BlockIndex, type GameEvent, type TakeRefusal, type Vec } from '@mg/shared';

export interface Owner { name: string; colour: string; dormant?: boolean }
export interface AwayData {
  since: number;
  lost: number[];
  won: number[];
  defended: number[];
  lostCount: number;
  wonCount: number;
  defendedCount: number;
  income: number;
}
type CrewLookup = { get(id: string): Owner | undefined };
type AttackLike = { attackerCrew: string; ownerId: string; progress: number };

/** Name and colour of a block owner: a bot gang from the shared roster, or a player crew from state. */
export function ownerDisplay(ownerId: string | undefined, crews: CrewLookup): Owner | null {
  if (!ownerId) return null;
  const gang = BOT_GANGS.find((g) => g.id === ownerId);
  if (gang) return { name: gang.name, colour: gang.colour };
  const c = crews.get(ownerId);
  return c ? { name: c.dormant ? `${c.name} (inactiva)` : c.name, colour: c.colour, dormant: c.dormant === true } : null;
}

/** Top-left HUD parts: the block name (`Alvear y Santa Fe`) and its owner, shown after an em dash. */
export function blockHeadline(blockName: string | null, owner: Owner | null): { name: string; owner: string } {
  return { name: blockName ?? 'En la calle', owner: blockName !== null && owner ? owner.name : '' };
}

export function bankLine(bank: number, turf: number): string {
  return `Banda $${Math.round(bank)} · ${turf} ${turf === 1 ? 'manzana' : 'manzanas'}`;
}

export interface BoardRow { id: string; name: string; colour: string; count: number; mine: boolean; dormant: boolean }

/** Player crews by number of blocks held (top `limit`); bot gangs and empty crews are not listed. */
export function crewBoard(owners: { forEach(cb: (owner: string) => void): void }, crews: { get(id: string): Owner | undefined }, myCrew: string, limit = 5): BoardRow[] {
  const counts = new Map<string, number>();
  owners.forEach((o) => counts.set(o, (counts.get(o) ?? 0) + 1));
  const rows: BoardRow[] = [];
  for (const [id, count] of counts) {
    const c = crews.get(id);
    if (!c || BOT_GANGS.some((g) => g.id === id)) continue;
    rows.push({ id, name: c.name, colour: c.colour, count, mine: id === myCrew, dormant: c.dormant === true });
  }
  rows.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return rows.slice(0, limit);
}

export interface TakeCtx {
  /** Block the player stands in, or null. */
  blockId: number | null;
  owners: { get(blockId: string): string | undefined; forEach(cb: (owner: string) => void): void };
  /** Block ids under attack. */
  attacks: { has(blockId: number): boolean };
  myCrew: string;
  /** Neighbour block ids of `blockId`. */
  neighbours: readonly number[];
  alive: boolean;
  /** My crew already has an attack running. */
  crewAttacking: boolean;
}

/** The block the HUD says I am in (headline, `Tomar (T)` hint): its zone, so the curb counts, as on the server. */
export function blockHere(idx: BlockIndex | null | undefined, p: Vec): number | null {
  return idx ? zoneAt(idx, p) : null;
}

/** `Tomar (T)` hint: a foreign block, free of attacks, touching my turf (a crew with no blocks: any bot-gang block). */
export function canTake(c: TakeCtx): boolean {
  if (c.blockId === null || !c.alive || !c.myCrew || c.crewAttacking) return false;
  const owner = c.owners.get(String(c.blockId));
  if (owner === undefined || owner === c.myCrew || c.attacks.has(c.blockId)) return false;
  let mine = 0;
  c.owners.forEach((o) => { if (o === c.myCrew) mine++; });
  if (mine === 0) return BOT_GANGS.some((g) => g.id === owner);
  return c.neighbours.some((n) => c.owners.get(String(n)) === c.myCrew);
}

export interface AttackBar { blockId: number; name: string; fraction: number; role: 'attacking' | 'defending' }
export const ATTACK_HOLD_SECONDS = 60;
const MAX_BARS = 3;

/** Progress bars for attacks that involve my crew (mine first, then the ones against me). */
export function attackBars(attacks: { forEach(cb: (a: AttackLike, blockId: number | string) => void): void }, myCrew: string, nameOf: (blockId: number) => string): AttackBar[] {
  if (!myCrew) return [];
  const out: AttackBar[] = [];
  attacks.forEach((a, key) => {
    const role = a.attackerCrew === myCrew ? 'attacking' : a.ownerId === myCrew ? 'defending' : null;
    if (!role) return;
    const blockId = Number(key);
    out.push({ blockId, name: nameOf(blockId), fraction: Math.max(0, Math.min(1, a.progress / ATTACK_HOLD_SECONDS)), role });
  });
  out.sort((a, b) => (a.role === b.role ? a.blockId - b.blockId : a.role === 'attacking' ? -1 : 1));
  return out.slice(0, MAX_BARS);
}

/** Centre-screen callout for an attack event, or null when it does not involve my crew. */
export function attackCallout(e: GameEvent, myCrew: string, nameOf: (blockId: number) => string): string | null {
  if (!myCrew) return null;
  if (e.type === 'attackStarted') return e.ownerId === myCrew ? `¡Atacan ${nameOf(e.blockId)}!` : null;
  if (e.type === 'attackWon') {
    if (e.attackerCrew === myCrew) return `¡Tomaste ${nameOf(e.blockId)}!`;
    if (e.ownerId === myCrew) return `¡Perdiste ${nameOf(e.blockId)}!`;
  }
  return null;
}

/** Lines of the `Mientras no estabas` panel; categories with nothing in them are left out. */
export function awayLines(a: AwayData, nameOf: (blockId: number) => string): string[] {
  const out: string[] = [];
  const row = (label: string, ids: number[], count: number): void => {
    if (count <= 0) return;
    out.push(count > ids.length ? `${label} ${count} manzanas` : `${label}: ${ids.map(nameOf).join(', ')}`);
  };
  row('Perdiste', a.lost, a.lostCount);
  row('Tomaste', a.won, a.wonCount);
  row('Defendiste', a.defended, a.defendedCount);
  if (a.income > 0) out.push(`Ingresos: $${Math.round(a.income)}`);
  return out;
}

/** Show the panel once per away record (`lastShown` = the `since` already dismissed, if any). */
export function shouldShowAway(a: AwayData | undefined, lastShown: string | null): boolean {
  if (!a || lastShown === String(a.since)) return false;
  return a.lostCount > 0 || a.wonCount > 0 || a.defendedCount > 0 || a.income > 0;
}

export function takeRefusedText(r: TakeRefusal): string {
  switch (r) {
    case 'dead': return 'Estás muerto';
    case 'noCrew': return 'Necesitás una banda';
    case 'notInBlock': return 'No estás en una manzana';
    case 'blockBusy': return 'Ya la están atacando';
    case 'crewBusy': return 'Tu banda ya está atacando';
    case 'notAttackable': return 'No podés tomar esta manzana';
  }
}
