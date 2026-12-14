import { createHash } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Accounts, isErr } from '../src/turf/accounts';
import { CREW_COLOURS, DAY, INVITE_ALPHABET, INVITE_LENGTH } from '../src/turf/config';
import { emptyWorld, type CrewRec, type WorldData } from '../src/turf/store';

let data: WorldData;
let now = 0;
let acc: Accounts;
beforeEach(() => {
  data = emptyWorld();
  now = 1000;
  acc = new Accounts(data, { seconds: () => now });
});

const red = CREW_COLOURS[0];
const blue = CREW_COLOURS[5];
function crew(r: ReturnType<Accounts['createCrew']>): CrewRec {
  if (isErr(r)) throw new Error(`expected a crew, got ${r.error}`);
  return r;
}

test('register then login with the code round-trips; the code is stored only hashed', () => {
  const { playerId, code } = acc.register('Ana');
  expect(code.length).toBeGreaterThanOrEqual(22); // 128 bits, base64url
  const rec = acc.login(code);
  expect(rec?.id).toBe(playerId);
  expect(rec?.name).toBe('Ana');
  expect(rec?.codeHash).toBe(createHash('sha256').update(code).digest('hex'));
  expect(JSON.stringify(data)).not.toContain(code);
  expect(acc.login('nope')).toBeNull();
  expect(acc.login('')).toBeNull();
  const other = acc.register('Ana');
  expect(other.playerId).not.toBe(playerId);
  expect(other.code).not.toBe(code);
});

test('login survives a reload of the world data', () => {
  const { playerId, code } = acc.register('Ana');
  const reloaded = new Accounts(JSON.parse(JSON.stringify(data)) as WorldData, { seconds: () => now });
  expect(reloaded.login(code)?.id).toBe(playerId);
});

test('create crew: name and colour validation', () => {
  const a = acc.register('Ana').playerId;
  const b = acc.register('Beto').playerId;
  expect(acc.createCrew(a, '   ', red)).toEqual({ error: 'name' });
  expect(acc.createCrew(a, 'x'.repeat(21), red)).toEqual({ error: 'name' });
  expect(acc.createCrew(a, 'Los Pibes', '#123456')).toEqual({ error: 'colour' });
  expect(acc.createCrew(a, 42 as unknown as string, red)).toEqual({ error: 'name' });
  const c = crew(acc.createCrew(a, '  Los Pibes ', red));
  expect(c.name).toBe('Los Pibes');
  expect(c.colour).toBe(red);
  expect(c.members).toEqual([a]);
  expect(c.bank).toBe(0);
  expect(c.created).toBe(now);
  expect(c.invite).toMatch(new RegExp(`^[${INVITE_ALPHABET}]{${INVITE_LENGTH}}$`));
  expect(acc.crewOf(a)?.id).toBe(c.id);
  expect(acc.createCrew(b, 'Otra', red)).toEqual({ error: 'colour' }); // taken
  expect(acc.createCrew(b, 'los pibes', blue)).toEqual({ error: 'name' }); // taken (case-insensitive)
  expect(acc.createCrew(a, 'Otra', blue)).toEqual({ error: 'already' });
  expect(acc.freeColours()).not.toContain(red);
});

test('join by invite: bad invite, full crew, already in a crew', () => {
  const ids = ['A', 'B', 'C', 'D', 'E'].map((n) => acc.register(n).playerId);
  const c = crew(acc.createCrew(ids[0]!, 'Los Pibes', red));
  expect(acc.joinCrew(ids[1]!, 'ZZZZZZ')).toEqual({ error: 'invite' });
  expect(acc.joinCrew(ids[1]!, 7 as unknown as string)).toEqual({ error: 'invite' });
  expect(crew(acc.joinCrew(ids[1]!, c.invite.toLowerCase())).id).toBe(c.id); // typed in lower case
  expect(acc.joinCrew(ids[1]!, c.invite)).toEqual({ error: 'already' });
  crew(acc.joinCrew(ids[2]!, ` ${c.invite} `));
  crew(acc.joinCrew(ids[3]!, c.invite));
  expect(acc.joinCrew(ids[4]!, c.invite)).toEqual({ error: 'full' });
  expect(c.members.length).toBe(4);
  expect(acc.crewOf(ids[4]!)).toBeNull();
});

test('invite codes are unique', () => {
  const invites = new Set<string>();
  for (let i = 0; i < CREW_COLOURS.length; i++) {
    const p = acc.register(`P${i}`).playerId;
    invites.add(crew(acc.createCrew(p, `Banda ${i}`, CREW_COLOURS[i]!)).invite);
  }
  expect(invites.size).toBe(CREW_COLOURS.length);
});

test('one new crew per 7 days of turf clock; only the first creation is a starter crew', () => {
  const a = acc.register('Ana').playerId;
  const c1 = crew(acc.createCrew(a, 'Uno', red));
  expect(c1.starter).toBe(true);
  expect(c1.protectedUntil).toBe(now + DAY);
  crew(acc.joinCrew(acc.register('Beto').playerId, c1.invite)); // Uno stays active (a dormant one waives the cooldown)
  acc.leaveCrew(a);
  now += 7 * DAY - 1;
  expect(acc.createCrew(a, 'Dos', blue)).toEqual({ error: 'cooldown' });
  now += 1;
  const c2 = crew(acc.createCrew(a, 'Dos', blue));
  expect(c2.starter).toBe(false);
  expect(c2.protectedUntil).toBe(0);
});

test('leaving: the last member out makes the crew dormant; its invite stops working', () => {
  const a = acc.register('Ana').playerId;
  const b = acc.register('Beto').playerId;
  const c = crew(acc.createCrew(a, 'Los Pibes', red));
  crew(acc.joinCrew(b, c.invite));
  acc.leaveCrew(a);
  expect(c.members).toEqual([b]);
  expect(c.dormantSince).toBeNull();
  expect(acc.crewOf(a)).toBeNull();
  now += 50;
  acc.leaveCrew(b);
  expect(c.members).toEqual([]);
  expect(c.dormantSince).toBe(now);
  expect(acc.joinCrew(a, c.invite)).toEqual({ error: 'invite' });
  acc.leaveCrew(b); // not in a crew: no-op
  expect(c.dormantSince).toBe(now);
});

test('a dormant crew frees its name, but its colour only once it owns no blocks', () => {
  const a = acc.register('Ana').playerId;
  const b = acc.register('Beto').playerId;
  const c = crew(acc.createCrew(a, 'Los Pibes', red));
  data.owners[12] = c.id;
  acc.leaveCrew(a);
  expect(acc.createCrew(b, 'Otra', red)).toEqual({ error: 'colour' });
  delete data.owners[12];
  expect(crew(acc.createCrew(b, 'Los Pibes', red)).id).not.toBe(c.id);
});

test('unknown player ids are a server bug and throw', () => {
  expect(() => acc.createCrew('ghost', 'X', red)).toThrow();
  expect(() => acc.joinCrew('ghost', 'ABCDEF')).toThrow();
});

test('crew names drop control and format characters before the length and uniqueness checks', () => {
  const a = acc.register('Ana').playerId;
  const b = acc.register('Beto').playerId;
  const c = crew(acc.createCrew(a, '\u202ELos\u200B Pi\u0007bes\u200D', red));
  expect(c.name).toBe('Los Pibes');
  expect(acc.createCrew(b, 'Los Pi\u200Bbes', blue)).toEqual({ error: 'name' }); // same name once cleaned
  expect(acc.createCrew(b, '\u200B\u200C\u0001', blue)).toEqual({ error: 'name' }); // nothing left
  // 20 visible chars padded with 30 zero-width ones is still 20 chars
  const d = crew(acc.createCrew(b, `${'y'.repeat(20)}${'\u200B'.repeat(30)}`, blue));
  expect(d.name).toBe('y'.repeat(20));
});

test('crew name and invite inputs are length-capped before normalising', () => {
  const a = acc.register('Ana').playerId;
  const b = acc.register('Beto').playerId;
  expect(acc.createCrew(a, `Los Pibes${' '.repeat(60)}`, red)).toEqual({ error: 'name' }); // > 64 raw
  const c = crew(acc.createCrew(a, `Los Pibes${' '.repeat(50)}`, red)); // <= 64 raw is fine
  expect(acc.joinCrew(b, `${c.invite}${' '.repeat(30)}`)).toEqual({ error: 'invite' }); // > 32 raw
  expect(acc.joinCrew(b, ` ${c.invite.slice(0, 3)}-${c.invite.slice(3).toLowerCase()} `)).not.toHaveProperty('error');
});

// ---- final review: inactivity dormancy (I1), returning to a dormant crew (I2) ----------------------

test('lastSeen starts at registration and moves on touch (login/logout)', () => {
  const a = acc.register('Ana').playerId;
  expect(acc.player(a)?.lastSeen).toBe(now);
  expect(acc.player(a)?.prevCrewId).toBeNull();
  now += 500;
  acc.touch(a);
  expect(acc.player(a)?.lastSeen).toBe(now);
});

test('a crew with no member seen for 14 turf days goes dormant; its members can come back to it', () => {
  const a = acc.register('Ana').playerId;
  const b = acc.register('Beto').playerId;
  const c = crew(acc.createCrew(a, 'Los Pibes', red));
  crew(acc.joinCrew(b, c.invite));
  now += 13 * DAY;
  acc.touch(b); // Beto logged out 13 days in
  now += 13 * DAY; // 26 days after Ana, 13 after Beto
  expect(acc.expireInactive(new Set())).toEqual([]);
  expect(c.dormantSince).toBeNull();
  now += DAY + 1; // Beto: 14 days
  expect(acc.expireInactive(new Set([c.id]))).toEqual([]); // a member online: never
  expect(acc.expireInactive(new Set())).toEqual([c.id]);
  expect(c.dormantSince).toBe(now);
  expect(c.members).toEqual([]);
  expect(acc.crewOf(a)).toBeNull();
  expect(acc.player(a)?.prevCrewId).toBe(c.id);
  expect(acc.player(b)?.prevCrewId).toBe(c.id);
  expect(acc.prevCrew(a)).toMatchObject({ id: c.id, name: 'Los Pibes', colour: red });
  expect(acc.expireInactive(new Set())).toEqual([]); // already dormant
});

test('a solo founder who left can rejoin the dormant crew (same id, bank, invite)', () => {
  const a = acc.register('Ana').playerId;
  const c = crew(acc.createCrew(a, 'Los Pibes', red));
  c.bank = 300;
  acc.leaveCrew(a);
  expect(c.dormantSince).toBe(now);
  expect(acc.prevCrew(a)?.id).toBe(c.id);
  now += 10;
  const back = crew(acc.rejoinCrew(a));
  expect(back.id).toBe(c.id);
  expect(back.dormantSince).toBeNull();
  expect(back.members).toEqual([a]);
  expect(back.bank).toBe(300);
  expect(acc.crewOf(a)?.id).toBe(c.id);
  expect(acc.prevCrew(a)).toBeNull(); // in a crew: nothing to go back to
  expect(acc.rejoinCrew(a)).toEqual({ error: 'already' });
});

test('rejoin is refused for a crew that is still active, was never mine, or lost its name/colour', () => {
  const a = acc.register('Ana').playerId;
  const b = acc.register('Beto').playerId;
  const z = acc.register('Zoe').playerId;
  expect(acc.rejoinCrew(z)).toEqual({ error: 'gone' }); // never in a crew
  const c = crew(acc.createCrew(a, 'Los Pibes', red));
  crew(acc.joinCrew(b, c.invite));
  acc.leaveCrew(a); // Beto still there: active
  expect(acc.prevCrew(a)).toBeNull();
  expect(acc.rejoinCrew(a)).toEqual({ error: 'gone' });
  acc.leaveCrew(b); // now dormant (no blocks: colour and name are free)
  crew(acc.createCrew(z, 'Los Pibes', blue)); // someone takes the name
  expect(acc.rejoinCrew(a)).toEqual({ error: 'name' });
  const y = acc.register('Yago').playerId;
  const d = crew(acc.createCrew(y, 'Otra', CREW_COLOURS[2] as string));
  acc.leaveCrew(y);
  const w = acc.register('Wan').playerId;
  crew(acc.createCrew(w, 'Tercera', CREW_COLOURS[2] as string)); // takes Otra's freed colour
  expect(acc.rejoinCrew(y)).toEqual({ error: 'colour' });
  expect(d.dormantSince).not.toBeNull();
});

test('the 7-day create cooldown is waived when my previous crew is dormant, not when it is active', () => {
  const a = acc.register('Ana').playerId;
  const b = acc.register('Beto').playerId;
  const c = crew(acc.createCrew(a, 'Los Pibes', red));
  acc.leaveCrew(a); // solo founder: dormant
  now += 60;
  const c2 = crew(acc.createCrew(a, 'Nueva', blue));
  expect(c2.starter).toBe(false); // starting turf stays a first-crew thing
  crew(acc.joinCrew(b, c2.invite));
  acc.leaveCrew(a); // Beto keeps c2 active
  now += 60;
  expect(acc.createCrew(a, 'Tercera', CREW_COLOURS[2] as string)).toEqual({ error: 'cooldown' });
  expect(c.dormantSince).not.toBeNull();
});
