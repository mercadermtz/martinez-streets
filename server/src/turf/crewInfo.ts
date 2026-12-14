import { BOT_GANGS } from './config';
import type { CrewRec, WorldData } from './store';

export const RAID_LINES = 10;

export interface CrewInfoMsg {
  name: string;
  colour: string;
  invite: string;
  bank: number;
  turf: number;
  members: { name: string; online: boolean }[];
  /** Newest first, es-AR, e.g. `hace 12 min · Los Grises tomó Alvear y Santa Fe`. */
  raids: string[];
}

/** `hace 5 min` from a turf-clock age in seconds. */
export function agoText(seconds: number): string {
  const s = Math.max(0, seconds);
  if (s < 60) return 'hace instantes';
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
  return `hace ${Math.floor(s / 86400)} d`;
}

export interface CrewInfoCtx {
  data: WorldData;
  crew: CrewRec;
  turf: number;
  now: number;
  online: (playerId: string) => boolean;
  blockName: (blockId: number) => string;
}

/** What the crew panel shows; only ever built for the requester's own crew. */
export function buildCrewInfo(c: CrewInfoCtx): CrewInfoMsg {
  const members = c.crew.members.map((id) => {
    const p = c.data.players.find((x) => x.id === id);
    return { name: p?.name ?? '?', online: c.online(id) };
  });
  const raids = c.data.raids
    .filter((r) => r.crewId === c.crew.id)
    .sort((a, b) => b.at - a.at)
    .slice(0, RAID_LINES)
    .map((r) => {
      const gang = BOT_GANGS.find((g) => g.id === r.gang)?.name ?? 'Una banda';
      const where = c.blockName(r.blockId);
      return `${agoText(c.now - r.at)} · ${r.won ? `${gang} tomó ${where}` : `Frenaste a ${gang} en ${where}`}`;
    });
  return { name: c.crew.name, colour: c.crew.colour, invite: c.crew.invite, bank: Math.round(c.crew.bank), turf: c.turf, members, raids };
}
