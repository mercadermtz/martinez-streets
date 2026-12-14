import { MapSchema, Schema, defineTypes } from '@colyseus/schema';

/**
 * Wire state. Fields are `declare`d (no class-field emit) and registered with `defineTypes`, so no
 * decorator config is needed. Nullable ids travel as '' (null = '').
 * Offer/package are flat fields on PlayerS (hasOffer / carrying say whether they are present).
 */
export class PlayerS extends Schema {
  declare id: string;
  declare name: string;
  declare x: number;
  declare y: number;
  declare angle: number;
  declare health: number;
  declare alive: boolean;
  declare respawnT: number;
  /** '' when on foot. */
  declare carId: string;
  declare cash: number;
  /** Vest worn (max health 150 until death). */
  declare armor: boolean;
  declare hasPistol: boolean;
  declare ammo: number;
  /** Seq of the latest input of this player the server has applied (0 = none yet). */
  declare ackSeq: number;
  /** Server-driven rival (World Player.bot). */
  declare bot: boolean;
  /** Block a defender bot guards (World Player.defender), -1 otherwise. */
  declare defBlock: number;
  /** Crew of a human ('' for bots and crewless); the client colours the ring under the avatar from it. */
  declare crewId: string;
  /** Offer (valid when hasOffer). */
  declare hasOffer: boolean;
  declare offerPickupX: number;
  declare offerPickupY: number;
  declare offerPickupName: string;
  declare offerDropX: number;
  declare offerDropY: number;
  declare offerDropName: string;
  declare offerPayout: number;
  declare offerTimeLimit: number;
  /** Carried package (valid when carrying); carryDeadline is in World.time seconds. */
  declare carrying: boolean;
  declare carryDropX: number;
  declare carryDropY: number;
  declare carryDropName: string;
  declare carryPayout: number;
  declare carryDeadline: number;
}
defineTypes(PlayerS, {
  id: 'string',
  name: 'string',
  x: 'float32',
  y: 'float32',
  angle: 'float32',
  health: 'float32',
  alive: 'boolean',
  respawnT: 'float32',
  carId: 'string',
  cash: 'float32',
  armor: 'boolean',
  hasPistol: 'boolean',
  ammo: 'float32',
  ackSeq: 'uint32',
  bot: 'boolean',
  defBlock: 'int32',
  crewId: 'string',
  hasOffer: 'boolean',
  offerPickupX: 'float32',
  offerPickupY: 'float32',
  offerPickupName: 'string',
  offerDropX: 'float32',
  offerDropY: 'float32',
  offerDropName: 'string',
  offerPayout: 'float32',
  offerTimeLimit: 'float32',
  carrying: 'boolean',
  carryDropX: 'float32',
  carryDropY: 'float32',
  carryDropName: 'string',
  carryPayout: 'float32',
  carryDeadline: 'float64',
});

export class CarS extends Schema {
  declare id: string;
  declare x: number;
  declare y: number;
  declare angle: number;
  declare speed: number;
  declare health: number;
  /** '' when empty. */
  declare driverId: string;
  /** True while an AI drives it (World `Car.ai !== null`). */
  declare ai: boolean;
  declare burning: boolean;
  declare burnT: number;
}
defineTypes(CarS, {
  id: 'string',
  x: 'float32',
  y: 'float32',
  angle: 'float32',
  speed: 'float32',
  health: 'float32',
  driverId: 'string',
  ai: 'boolean',
  burning: 'boolean',
  burnT: 'float32',
});

/** Package on the ground; the dropoff fields describe where it must be delivered. */
export class DropS extends Schema {
  declare id: string;
  declare x: number;
  declare y: number;
  declare dropX: number;
  declare dropY: number;
  declare dropName: string;
  declare payout: number;
  declare deadline: number;
}
defineTypes(DropS, {
  id: 'string',
  x: 'float32',
  y: 'float32',
  dropX: 'float32',
  dropY: 'float32',
  dropName: 'string',
  payout: 'float32',
  deadline: 'float64',
});

/** Pistol pickup; `available` is `World.time >= availableAt`. */
export class PickupS extends Schema {
  declare id: string;
  declare x: number;
  declare y: number;
  declare available: boolean;
}
defineTypes(PickupS, { id: 'string', x: 'float32', y: 'float32', available: 'boolean' });

/** A live attack (World.attacks), keyed in CityState.attacks by block id as a string. */
export class AttackS extends Schema {
  declare attackerCrew: string;
  declare ownerId: string;
  /** Seconds held, 0..60. */
  declare progress: number;
}
defineTypes(AttackS, { attackerCrew: 'string', ownerId: 'string', progress: 'float32' });

/** A player crew as clients see it (the invite code is private and never mirrored). */
export class CrewS extends Schema {
  declare id: string;
  declare name: string;
  declare colour: string;
  declare bank: number;
  declare members: number;
  /** No members left, but it still holds blocks (shown muted until they revert). */
  declare dormant: boolean;
  constructor() {
    super();
    this.dormant = false;
  }
}
defineTypes(CrewS, { id: 'string', name: 'string', colour: 'string', bank: 'float64', members: 'uint8', dormant: 'boolean' });

export class CityState extends Schema {
  declare phase: string;
  declare phaseT: number;
  /** World.time in seconds; compare with carryDeadline / DropS.deadline. */
  declare time: number;
  declare players: MapSchema<PlayerS>;
  declare cars: MapSchema<CarS>;
  declare drops: MapSchema<DropS>;
  declare pickups: MapSchema<PickupS>;
  /** Block id (as a string) -> owner id (crew id or `gang:*`); Territory.onChange keeps it current. */
  declare owners: MapSchema<string>;
  /** Block id (as a string) -> live attack on it. */
  declare attacks: MapSchema<AttackS>;
  /** Crew id -> crew (name, colour, bank, member count); CityRoom keeps it current. */
  declare crews: MapSchema<CrewS>;

  constructor() {
    super();
    this.phase = 'playing'; // open world: no lobby/countdown
    this.phaseT = 0;
    this.time = 0;
    this.players = new MapSchema<PlayerS>();
    this.cars = new MapSchema<CarS>();
    this.drops = new MapSchema<DropS>();
    this.pickups = new MapSchema<PickupS>();
    this.owners = new MapSchema<string>();
    this.attacks = new MapSchema<AttackS>();
    this.crews = new MapSchema<CrewS>();
  }
}
defineTypes(CityState, {
  phase: 'string',
  phaseT: 'float32',
  time: 'float64',
  players: { map: PlayerS },
  cars: { map: CarS },
  drops: { map: DropS },
  pickups: { map: PickupS },
  owners: { map: 'string' },
  attacks: { map: AttackS },
  crews: { map: CrewS },
});
