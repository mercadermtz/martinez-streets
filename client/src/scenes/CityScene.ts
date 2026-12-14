import Phaser from 'phaser';
import {
  BOT_GANGS, CAR_MAX_SPEED, MAX_DT, inputToCarControl, loadGameMap, nearestNode, nodePos, outEdges, stepCar,
  loadBlocks, type Block, type BlockIndex,
  type CarBody, type GameEvent, type GameMap, type MapData,
} from '@mg/shared';
import { readInput, resetInput, setInputBlocked } from '../input';
import type { CrewInfoMsg } from '../screens/crewPanel';
import { drawMap, PX_PER_M } from '../render/mapLayer';
import { CHUNK_M, DEPTH } from '../render/layers';
import { BuildingLayer } from '../render/buildings';
import { EntityLayer, textureKey, type WalkerLook } from '../render/entities';
import { City3D } from '../render/city3d';
import { awaitWelcome, connect, reconnect, resume, resumeOrJoin, sessionTokenStore, type CityRoom, type CrewInfo, type Welcome } from '../net';
import { OnlineSession } from '../online';
import { askLogin, type LoginChoice } from '../namePrompt';
import {
  CREW_REPLY_MS, REGISTER_LIMIT_TEXT, freeColours, hideOnboarding, joinFailure, kickedMessage, nextStep, playerStore, showBadCode, showCode, showCrewStep, withTimeout,
  type CrewChoice, type PrevCrewInfo,
} from '../screens/onboarding';
import { carModel } from '../carLook';
import { CAR_TEX_SCALE, carTextureKey } from '../render/carArt';
import { AudioManager, type Listener } from '../audio';
import { FloatingTexts } from '../render/callouts';
import { CurbStrip } from '../render/curbStrip';
import { blockChunks, ownerKey, stripOwner } from '../curbMath';
import { ownerDisplay } from '../turfHud';
import type { PlayerS } from '../../../server/src/schema';
import { cssColour } from '../curbMath';
import { BODY_KEYS, POSES, ZOOM_MAX_SPEED, ZOOM_STOPPED, bodyFor, idIndex, lookKind, poseFor, ringColour, zoomTarget } from '../walkerLook';
import { diffOwners } from '../turfUi';
import { EffectsLayer, type FxCar, type ScreenProj } from '../render/effects';

const TRACER_MS = 80;
const PUNCH_MS = 140;
/** Zoom easing time constant: ~95 % of a zoom change in 0.4 s. */
const ZOOM_TAU_S = 0.13;
const PICKUP_SIZE = 1.6 * PX_PER_M;
interface Fx { kind: 'shot' | 'punch'; until: number; ax: number; ay: number; bx: number; by: number; angle: number }

export type SceneMode = 'offline' | 'online';

const LABEL_MIN_ZOOM = 0.6;
/** Offline probe keeps at most this many BuildingLayer.draw timings (10 min at 60 fps). */
const BUILD_MS_CAP = 36000;

export class CityScene extends Phaser.Scene {
  private mode: SceneMode = 'offline';
  private map!: GameMap;
  private car: CarBody = { x: 0, y: 0, angle: 0, speed: 0 };
  private carSprite?: Phaser.GameObjects.Image;
  private labels: Phaser.GameObjects.Text[] = [];
  private net?: OnlineSession;
  private curb?: CurbStrip;
  private curbOwnerKeys = new Map<number, string>();
  private curbAttacked = new Set<number>();
  private curbSync = -1e9;
  private readonly curbVisible = new Set<string>();
  private curbRange = '';
  /** Events the HUD has consumed (kept for `window.__net.events` under ?debug=1). */
  readonly eventLog: GameEvent[] = [];
  private entities?: EntityLayer;
  private fxG?: Phaser.GameObjects.Graphics;
  private pickupG?: Phaser.GameObjects.Graphics;
  private fx: Fx[] = [];
  /** playerId -> performance.now() of their latest punch (the fists-forward pose lasts PUNCH_MS). */
  private punchAt = new Map<string, number>();
  private cursor = '';
  private audio?: AudioManager;
  private effects?: EffectsLayer;
  private floats?: FloatingTexts;
  private fxCars: FxCar[] = [];
  /** 2.5D walls and roofs; absent under ?flat=1. */
  private buildings?: BuildingLayer;
  /** Mapa inmersivo 3D (MapLibre); presente solo con ?threed=1 (reemplaza chunks + BuildingLayer). */
  private scene3d?: City3D;
  /** Zoom objetivo persistente (del último frame vivo) para el modo 3D, como hace la cámara 2D. */
  private lastZt = 2;
  /** Every human player's position this frame (world px), reused across frames; `humanCount` are live. */
  private readonly humans: { x: number; y: number }[] = [];
  private humanCount = 0;
  /** The 820 named blocks (loaded from /map/blocks.json); null until preload finishes. */
  blocks: BlockIndex | null = null;
  /** My crew once I am in one (welcome / crew replies); the HUD reads it every frame. */
  crew: CrewInfo | null = null;
  /** What the server said while I was away (login only). */
  away: Welcome['away'];
  private crewWaiter: ((error: string | null) => void) | null = null;
  /** The dormant crew I was last in ("Volver a <banda>" on the crew step), from the welcome / leave reply. */
  private prevCrew: PrevCrewInfo | null = null;
  private inCrewStep = false;
  /** Replies the HUD panels listen for (set by HudScene). */
  onCrewInfo: ((m: CrewInfoMsg) => void) | null = null;
  onBuyReply: ((r: { ok: true; item: string; bank: number } | { ok: false; error: string }) => void) | null = null;
  private kicked: string | null = null;

  constructor() {
    super('city');
  }

  get myCrewId(): string {
    return this.crew?.id ?? '';
  }

  blockName(id: number): string {
    return this.blocks?.byId.get(id)?.name ?? `Manzana ${id}`;
  }

  blockOf(id: number): Block | undefined {
    return this.blocks?.byId.get(id);
  }

  /** The live online session once joined, else undefined. */
  get session(): OnlineSession | undefined {
    return this.net;
  }

  init(data: { mode?: SceneMode }): void {
    this.mode = data.mode ?? 'offline';
  }

  preload(): void {
    this.load.json('map', '/map/martinez.json');
    this.load.json('blocks', '/map/blocks.json');
    for (const body of BODY_KEYS) for (const pose of POSES) this.load.image(textureKey(body, pose), `/sprites/people/${body}_${pose}.png`);
  }

  create(): void {
    const data = this.cache.json.get('map') as MapData;
    this.map = loadGameMap(data);
    const cam = this.cameras.main;
    const threed = new URLSearchParams(location.search).get('threed') === '1';
    if (!threed) cam.setBackgroundColor('#e8e4da');

    const hz = data.hotZone;
    const startId = nearestNode(this.map.graph, hz);
    const start = nodePos(this.map.graph, startId);
    this.car = { x: start.x, y: start.y, angle: this.spawnHeading(data, startId), speed: 0 };
    cam.centerOn(start.x * PX_PER_M, start.y * PX_PER_M);

    const flat = !threed && new URLSearchParams(location.search).get('flat') === '1';
    if (threed) {
      this.scene3d = new City3D(this, data, { x: start.x, y: start.y });
    } else {
      drawMap(this, data, flat);
      if (!flat) this.buildings = new BuildingLayer(this, data);
      this.createLabels(data);
    }
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.buildings?.destroy();
      this.scene3d?.destroy();
    });

    if (this.mode === 'offline') {
      const own = carModel('offline-car');
      const carSprite = this.add.image(0, 0, carTextureKey(this, own.model, own.body)).setScale(CAR_TEX_SCALE).setDepth(DEPTH.CARS);
      this.carSprite = carSprite;
      cam.startFollow(carSprite, true, 0.15, 0.15);
      const fpsOf = (): number => this.game.loop.actualFps;
      const buildMs: number[] = [];
      const buildings = this.buildings;
      // The follow lerp moves the camera in its preRender; draw the lean from that final centre.
      const me = [{ x: 0, y: 0 }];
      cam.on(Phaser.Cameras.Scene2D.Events.FOLLOW_UPDATE, () => {
        if (!buildings) return;
        me[0]!.x = carSprite.x; me[0]!.y = carSprite.y;
        buildings.draw(cam.midPoint, cam.worldView, me);
        if (buildMs.length >= BUILD_MS_CAP) buildMs.splice(0, BUILD_MS_CAP / 2); // probe-only, bounded
        buildMs.push(buildings.lastMs);
      });
      (window as unknown as { __city: unknown }).__city = {
        car: this.car,
        get fps() { return fpsOf(); },
        get zoom() { return cam.zoom; },
        frames: [] as number[],
        /** CPU ms per frame spent in BuildingLayer.draw (2.5D only). */
        buildMs,
        get drawn() { return buildings?.lastCount ?? 0; },
        buildings,
        teleport: (x: number, y: number) => { this.car.x = x; this.car.y = y; },
        probe: () => ({
          paused: this.scene.isPaused(), active: this.sys.isActive(), visible: this.sys.isVisible(),
          sleeping: this.scene.isSleeping(), mode3d: !!this.scene3d, hasCarSprite: !!this.carSprite,
        }),
      };
    }
    if (this.mode === 'online') this.startOnline();
  }

  private startOnline(): void {
    this.entities = this.scene3d ? undefined : new EntityLayer(this);
    this.pickupG = this.add.graphics().setDepth(DEPTH.PICKUPS);
    this.fxG = this.add.graphics().setDepth(DEPTH.TRACERS);
    const proj: ScreenProj = (x, y) => this.scene3d ? this.scene3d.project(x, y) : { x: x * PX_PER_M, y: y * PX_PER_M, s: 1 };
    this.effects = new EffectsLayer(this, this.scene3d ? proj : undefined);
    this.floats = new FloatingTexts(this, this.scene3d ? proj : undefined);
    const params = new URLSearchParams(location.search);
    const status = (msg: string): void => {
      const el = document.getElementById('status');
      if (el) { el.textContent = msg; el.hidden = msg === ''; }
    };
    const named = params.get('name');
    this.blocks = loadBlocks(this.cache.json.get('blocks') as { blocks: Block[] });
    if (!this.scene3d) {
      this.curb = new CurbStrip(this, this.blocks, blockChunks);
      this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => { this.curb?.destroy(); this.curb = undefined; });
    }
    // Boot order: reconnection token (resumeOrJoin) -> stored code (a `#code=` link was adopted in main.ts)
    // -> the name prompt, which also takes a code by hand ("Tengo un código"). A refused code is never
    // deleted or registered over: it moves to mg.player.prev and the player picks retry or a new player.
    const join = async (): Promise<CityRoom> => {
      let code = playerStore.get();
      let useParam = named !== null;
      for (;;) {
        if (code) {
          status('Conectando…');
          try {
            const room = await connect({ code });
            playerStore.set(code); // a typed or retried code becomes the stored one
            return room;
          } catch (err) {
            if (joinFailure(err, true) !== 'bad-code') throw err;
            playerStore.refuse(code);
            status('');
            if ((await showBadCode()) === 'retry') continue;
            code = null;
          }
        }
        const login: LoginChoice = useParam ? { kind: 'name', name: named ?? '' } : await askLogin();
        useParam = false;
        if (login.kind === 'code') { code = login.code; continue; }
        status('Conectando…');
        return connect({ name: login.name });
      }
    };
    if (sessionTokenStore.get()) status('Reconectando…');
    resumeOrJoin(sessionTokenStore, resume, join)
      .then(async (room) => {
        status('');
        sessionTokenStore.set(room.reconnectionToken);
        this.bindRoom(room, status);
        const welcome = await awaitWelcome(room);
        this.crew = welcome.crew;
        this.away = welcome.away;
        this.prevCrew = welcome.prev ?? null;
        if (welcome.code) playerStore.set(welcome.code);
        if (!room.state.crews) await new Promise<void>((r) => room.onStateChange.once(() => r()));
        if (nextStep(welcome, playerStore.seen()) === 'code' && welcome.code) await showCode(welcome.code);
        if (!this.crew) await this.crewStep(room);
        hideOnboarding();
        resetInput(this);
        return room;
      })
      .then((room) => {
        const net = new OnlineSession(room, this.map, {
          reconnect: (token) => reconnect(token).then((r) => { this.bindRoom(r, status); return r; }),
          onStatus: (st) => {
            if (st === 'online') sessionTokenStore.set(net.room.reconnectionToken);
            if (st === 'closed') sessionTokenStore.clear();
            if (st === 'online') this.audio?.resume(); else this.audio?.silence();
            status(st === 'reconnecting' ? 'Reconectando…' : st === 'closed' ? (this.kicked ?? 'Desconectado del servidor') : '');
          },
        });
        this.net = net;
        this.audio = new AudioManager(this);
        if (this.effects) {
          this.effects.locate = (id) => {
            const st = net.room.state;
            const o = st.players?.get(id) ?? st.cars?.get(id);
            return o ? { x: o.x, y: o.y } : null;
          };
        }
        this.audio.locate = (id) => {
          const st = net.room.state;
          const o = st.players?.get(id) ?? st.cars?.get(id);
          return o ? { x: o.x, y: o.y } : null;
        };
        this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.audio?.destroy());
        if (params.get('debug') === '1') {
          this.exposeDebug(this.net);
          const fx = this.effects;
          (window as unknown as { __fx: unknown }).__fx = { activeCount: () => fx?.activeCount() ?? 0, get shakes() { return fx?.shakeLog ?? []; } };
          const audio = this.audio;
          (window as unknown as { __audio: unknown }).__audio = {
            get playedLog() { return audio.playedLog; },
            get muted() { return audio.muted; },
            get volume() { return audio.volume; },
            get unlocked() { return audio.unlocked; },
          };
        }
        this.scene.launch('hud', { city: this });
        this.scene.bringToTop('hud');
      })
      .catch((err: unknown) => {
        console.warn('join failed', joinFailure(err, true));
        status(joinFailure(err, false) === 'register-limit' ? REGISTER_LIMIT_TEXT : 'No se pudo entrar: la sala está llena o el servidor no responde');
      });
  }

  /** The mandatory crew step (login without a crew, or after leaving one); input is blocked while it is up. */
  private async crewStep(room: CityRoom): Promise<void> {
    this.inCrewStep = true;
    setInputBlocked('onboard', true);
    try {
      const send = (c: CrewChoice): Promise<string | null> => withTimeout(new Promise<string | null>((resolve) => {
        this.crewWaiter = resolve;
        if (c.kind === 'create') room.send('crew:create', { name: c.name, colour: c.colour });
        else if (c.kind === 'rejoin') room.send('crew:rejoin');
        else room.send('crew:join', { invite: c.invite });
      }), CREW_REPLY_MS, 'timeout');
      await showCrewStep(() => freeColours(room.state.crews), send, this.prevCrew);
    } finally {
      hideOnboarding();
      this.crewWaiter = null;
      this.inCrewStep = false;
      setInputBlocked('onboard', false);
      resetInput(this); // presses made on the onboarding screens must not reach the server later
    }
  }

  /** Per-room listeners: the kick message and the crew replies (re-bound on a reconnected room). */
  private bindRoom(room: CityRoom, status: (msg: string) => void): void {
    room.onLeave((code: number) => {
      const k = kickedMessage(code);
      if (!k) return;
      this.kicked = k;
      sessionTokenStore.clear();
      hideOnboarding();
      status(k);
    });
    room.onMessage('crew', (m: { crew: CrewInfo | null; prev?: PrevCrewInfo }) => {
      this.crew = m.crew;
      this.prevCrew = m.crew === null ? m.prev ?? null : null;
      this.crewWaiter?.(null);
      // Left the crew from the panel: back to the crew step (the server already removed the avatar).
      if (m.crew === null && this.net && !this.inCrewStep) void this.crewStep(this.net.room);
    });
    room.onMessage('crew:info', (m: CrewInfoMsg) => this.onCrewInfo?.(m));
    room.onMessage('bought', (m: { item: string; bank: number }) => this.onBuyReply?.({ ok: true, item: m.item, bank: m.bank }));
    room.onMessage('buyError', (m: { error: string }) => this.onBuyReply?.({ ok: false, error: m.error }));
    room.onMessage('crewError', (m: { error: string }) => this.crewWaiter?.(m.error));
  }

  /** `window.__net` (only with ?debug=1): read-only probes for manual/automated checks. */
  private exposeDebug(net: OnlineSession): void {
    const scene = this;
    const st = (): typeof net.room.state => net.room.state;
    (window as unknown as { __net: unknown }).__net = {
      get sessionId() { return net.sessionId; },
      get crewId() { return scene.myCrewId; },
      get me() { return { ...net.me, carId: net.myCar?.id ?? '' }; },
      players: () => Array.from(st().players?.values() ?? [], (p) => ({ id: p.id, name: p.name, x: p.x, y: p.y, carId: p.carId })),
      cars: () => Array.from(st().cars?.values() ?? [], (c) => ({ id: c.id, x: c.x, y: c.y, driverId: c.driverId, isAi: c.ai })),
      /** Full mirrored state of a player (offer/carry fields included). */
      player: (id: string) => st().players?.get(id)?.toJSON() ?? null,
      remote: (id: string) => net.players.get(id)?.sample(performance.now()) ?? null,
      remoteCar: (id: string) => net.cars.get(id)?.sample(performance.now()) ?? null,
      /** Needs a server started with MG_DEV_TELEPORT=1; ignored otherwise. */
      teleport: (x: number, y: number, exact = false) => net.room.send('dev:teleport', { x, y, exact }),
      /** Events consumed by the HUD (the HUD is the only drainer of the session queue). */
      pickups: () => Array.from(st().pickups?.values() ?? [], (k) => ({ id: k.id, x: k.x, y: k.y, available: k.available })),
      events: this.eventLog,
      drain: () => this.eventLog,
      get ackSeq() { return st().players?.get(net.sessionId)?.ackSeq ?? 0; },
      get history() { return net.history.size; },
      stats: net.stats,
      resetStats: () => { Object.assign(net.stats, { reconciles: 0, snaps: [], maxBlend: 0, minAlong: 0 }); },
      get input() { return net.lastInput; },
      /** The current room (replaced after a reconnection); `__net.room.connection.close()` simulates a drop. */
      get room() { return net.room; },
      get reconnecting() { return net.reconnecting; },
      get closed() { return net.closed; },
      /** What the client draws: walker sprite/tint/ring, 2.5D buildings drawn/faded, a block's curb strip. */
      view: {
        walker: (id: string) => scene.entities?.probeWalker(id) ?? null,
        get buildings() { return { drawn: scene.buildings?.lastCount ?? 0, faded: scene.buildings?.lastFaded ?? 0 }; },
        curb: (id: number) => scene.curb?.probe(id) ?? null,
        get pulsing() { return scene.curb?.lastPulsing ?? 0; },
      },
    };
  }

  /**
   * Sprite, pose and ring of one person. Humans: body from their id (same on every client, no join order is shared),
   * ring in their crew's colour. Defenders: their block owner's gang body and colour (or the owning crew's colour).
   * Roaming bots: no ring.
   */
  private lookOf(id: string, p: PlayerS, me: string, now: number): WalkerLook {
    const s = this.net!.room.state;
    const crewCss = (id: string | undefined): number | null => {
      const c = id ? s.crews?.get(id) : undefined;
      return c ? cssColour(c.colour) : null;
    };
    const owner = p.bot && p.defBlock >= 0 ? s.owners?.get(String(p.defBlock)) : undefined;
    const gi = owner ? BOT_GANGS.findIndex((g) => g.id === owner) : -1;
    const { kind, gang, crewColour } = lookKind(
      p,
      { gang: gi >= 0 ? gi : null, crewColour: gi >= 0 ? null : crewCss(owner) },
      p.crewId !== '' ? crewCss(p.crewId) : null,
    );
    const punchedAt = this.punchAt.get(id);
    return {
      body: bodyFor(id, kind, idIndex(id)),
      pose: poseFor({ armed: p.hasPistol, punching: punchedAt !== undefined && now - punchedAt < PUNCH_MS * 2, reloading: p.hasPistol && p.ammo <= 0 }),
      ring: ringColour({ bot: p.bot, gang, crewColour }),
      local: id === me,
      dead: !p.alive,
    };
  }

  /** Draws everyone: our avatar from prediction, the rest interpolated INTERP_DELAY_MS (75 ms) in the past. */
  private renderOnline(net: OnlineSession, dr: EntityLayer | City3D, now: number): void {
    // `join` resolves before the first full state arrives; until then the maps don't exist yet.
    if (!net.ready) return;
    const s = net.room.state;
    const me = net.sessionId;
    const carIds = new Set<string>();
    const playerIds = new Set<string>();
    this.humanCount = 0;
    s.players.forEach((p, id) => {
      playerIds.add(id);
      const look = this.lookOf(id, p, me, now);
      if (!p.alive) {
        dr.walker(id, { x: p.x, y: p.y, angle: p.angle }, p.name, look, p.bot);
        if (!p.bot) this.addHuman(p.x, p.y);
      } else if (id === me) {
        if (net.myCar) dr.hideWalker(id);
        else dr.walker(id, net.me, p.name, look, p.bot);
        this.addHuman(net.me.x, net.me.y); // in a car, net.me is the car's pose
      } else if (p.carId === '') {
        const b = net.players.get(id);
        if (b) {
          const pose = b.sample(now);
          dr.walker(id, pose, p.name, look, p.bot);
          if (!p.bot) this.addHuman(pose.x, pose.y);
        }
      } else {
        dr.hideWalker(id);
      }
    });
    const fxCars = this.fxCars;
    fxCars.length = 0;
    s.cars.forEach((c, id) => {
      carIds.add(id);
      const dp = c.driverId !== '' ? s.players.get(c.driverId) : undefined;
      const look = { ...carModel(id), stripe: dp && !dp.bot ? this.lookOf(c.driverId, dp, me, now).ring : null };
      if (id === net.myCar?.id) {
        dr.car(id, net.me, look, c.burning, now);
        const sp = net.myCar?.speed ?? 0;
        const input = net.lastInput;
        const braking = !!input && ((input.down && sp > 0) || (input.up && sp < 0));
        fxCars.push({ id, x: net.me.x, y: net.me.y, angle: net.me.angle, speed: sp, braking });
      } else {
        const b = net.cars.get(id);
        if (b) {
          const pose = b.sample(now);
          dr.car(id, pose, look, c.burning, now);
          if (dp && !dp.bot && c.driverId !== me) this.addHuman(pose.x, pose.y);
          fxCars.push({ id, x: pose.x, y: pose.y, angle: pose.angle, speed: c.speed, braking: false });
        }
      }
    });
    this.effects?.update(now, fxCars);
    this.floats?.update(performance.now());
    dr.prune(carIds, playerIds);
    for (const id of this.punchAt.keys()) if (!playerIds.has(id)) this.punchAt.delete(id);
    this.drawPickups(s.pickups);
    this.drawFx(now);
    this.updateCursor(net);
  }

  /** Records a human player's position (metres) for the roof fade; reuses the array's objects. */
  private addHuman(x: number, y: number): void {
    let h = this.humans[this.humanCount];
    if (!h) this.humans.push((h = { x: 0, y: 0 }));
    h.x = x * PX_PER_M;
    h.y = y * PX_PER_M;
    this.humanCount++;
  }

  private drawPickups(pickups: { forEach(cb: (k: { x: number; y: number; available: boolean }) => void): void }): void {
    const g = this.pickupG;
    if (!g) return;
    g.clear();
    pickups.forEach((k) => {
      if (!k.available) return;
      if (this.scene3d) {
        const p = this.scene3d.project(k.x, k.y);
        const size = PICKUP_SIZE * p.s;
        g.fillStyle(0x2b2b2b, 1).fillRect(p.x - size / 2, p.y - size / 2, size, size);
        g.lineStyle(Math.max(1, 1.5 * p.s), 0xf2b705, 1).strokeRect(p.x - size / 2, p.y - size / 2, size, size);
        return;
      }
      const x = k.x * PX_PER_M - PICKUP_SIZE / 2;
      const y = k.y * PX_PER_M - PICKUP_SIZE / 2;
      g.fillStyle(0x2b2b2b, 1).fillRect(x, y, PICKUP_SIZE, PICKUP_SIZE);
      g.lineStyle(1.5, 0xf2b705, 1).strokeRect(x, y, PICKUP_SIZE, PICKUP_SIZE);
    });
  }

  /** dropId -> who dropped it (from `dropped` events); shared by the sound and the HUD callouts. */
  readonly dropFrom = new Map<string, string>();

  /** Combat events from the HUD (the single drainer of the session's event queue). */
  handleEvents(events: GameEvent[]): void {
    const net = this.net;
    if (!net) return;
    const now = performance.now();
    for (const e of events) if (e.type === 'dropped') this.dropFrom.set(e.dropId, e.fromId);
    this.audio?.onEvents(events, this.listener(net), this.dropFrom);
    this.effects?.onEvents(events, net.sessionId, net.me, net.myCar?.id);
    for (const e of events) {
      if (e.type === 'shot') {
        this.fx.push({ kind: 'shot', until: now + TRACER_MS, ax: e.from.x, ay: e.from.y, bx: e.to.x, by: e.to.y, angle: 0 });
      } else if (e.type === 'punch') {
        this.punchAt.set(e.attackerId, now);
        const p = net.room.state.players.get(e.attackerId);
        if (!p) continue;
        const pose = e.attackerId === net.sessionId ? net.me : { x: p.x, y: p.y, angle: p.angle };
        this.fx.push({ kind: 'punch', until: now + PUNCH_MS, ax: pose.x, ay: pose.y, bx: 0, by: 0, angle: pose.angle });
      }
    }
  }

  /** World-space floating text at (x, y) metres; rises and fades (called by the HUD). */
  floatText(msg: string, color: string, x: number, y: number): void {
    this.floats?.spawn(msg, color, x, y, performance.now());
  }

  floatingActive(): string[] {
    return this.floats?.active() ?? [];
  }

  private listener(net: OnlineSession): Listener {
    return { id: net.sessionId, x: net.me.x, y: net.me.y, carId: net.myCar?.id };
  }

  private drawFx(now: number): void {
    const g = this.fxG;
    if (!g) return;
    g.clear();
    this.fx = this.fx.filter((f) => f.until > now);
    if (this.scene3d) {
      for (const f of this.fx) {
        if (f.kind === 'shot') {
          const a = this.scene3d.project(f.ax, f.ay);
          const b = this.scene3d.project(f.bx, f.by);
          g.lineStyle(Math.max(1, 2 * Math.min(a.s, b.s)), 0xffe27a, 1).lineBetween(a.x, a.y, b.x, b.y);
        } else {
          g.lineStyle(Math.max(1, 3 * this.scene3d.zt), 0xffffff, 0.9);
          g.beginPath();
          const seg = 5;
          for (let i = 0; i <= seg; i++) {
            const a = f.angle - 0.7 + (1.4 * i) / seg;
            const p = this.scene3d.project(f.ax + Math.cos(a) * 1.5, f.ay + Math.sin(a) * 1.5);
            if (i === 0) g.moveTo(p.x, p.y);
            else g.lineTo(p.x, p.y);
          }
          g.strokePath();
        }
      }
      return;
    }
    for (const f of this.fx) {
      if (f.kind === 'shot') {
        g.lineStyle(2, 0xffe27a, 1).lineBetween(f.ax * PX_PER_M, f.ay * PX_PER_M, f.bx * PX_PER_M, f.by * PX_PER_M);
      } else {
        g.lineStyle(3, 0xffffff, 0.9);
        g.beginPath();
        g.arc(f.ax * PX_PER_M, f.ay * PX_PER_M, 1.5 * PX_PER_M, f.angle - 0.7, f.angle + 0.7);
        g.strokePath();
      }
    }
  }

  /** Crosshair only while on foot and alive. */
  private updateCursor(net: OnlineSession): void {
    const p = net.room.state.players.get(net.sessionId);
    const want = p && p.alive && !net.myCar ? 'crosshair' : '';
    if (want === this.cursor) return;
    this.cursor = want;
    this.input.setDefaultCursor(want || 'default');
  }

  private readonly camMid = { x: 0, y: 0 };
  private readonly camView = { x: 0, y: 0, width: 0, height: 0 };

  /** El "zoom de cámara" que el HUD usa para dimensionar anillos y flechas (3D incluido). */
  zoomScale(): number {
    return this.scene3d ? this.scene3d.zt : this.cameras.main.zoom;
  }

  /** Mundo -> pantalla (px), la misma proyección que el render activo. */
  screenOf(x: number, y: number): { x: number; y: number } {
    if (this.scene3d) return this.scene3d.project(x, y);
    const cam = this.cameras.main;
    const v = cam.worldView;
    return { x: (x * PX_PER_M - v.x) * cam.zoom, y: (y * PX_PER_M - v.y) * cam.zoom };
  }

  /** Online the camera is centred in update (no follow), so its final centre and view are known here. */
  private drawBuildingsOnline(cam: Phaser.Cameras.Scene2D.Camera): { x: number; y: number; width: number; height: number } {
    const mid = this.camMid, view = this.camView;
    mid.x = cam.scrollX + cam.width / 2;
    mid.y = cam.scrollY + cam.height / 2;
    view.width = cam.width / cam.zoom;
    view.height = cam.height / cam.zoom;
    view.x = mid.x - view.width / 2;
    view.y = mid.y - view.height / 2;
    this.buildings?.draw(mid, view, this.humans, this.humanCount);
    return view;
  }

  /**
   * Turf strip: owners/crews/attacks are mirrored in room state; diffed every 200 ms (as the HUD's turf map is),
   * so a takeover shows within ~0.2 s plus the state patch. Visible chunks are rebuilt only when the view crosses one.
   */
  private updateCurb(net: OnlineSession, v: { x: number; y: number; width: number; height: number }, now: number): void {
    const curb = this.curb;
    if (!curb || !net.ready) return;
    const s = net.room.state;
    if (now - this.curbSync >= 200 && s.owners && s.crews && s.attacks) {
      this.curbSync = now;
      const keyOf = (o: string): string => ownerKey(ownerDisplay(o, s.crews));
      for (const id of diffOwners(this.curbOwnerKeys, s.owners, keyOf)) {
        curb.setOwner(id, stripOwner(ownerDisplay(s.owners.get(String(id)), s.crews)));
      }
      const now_ = new Set<number>();
      s.attacks.forEach((_a, k) => now_.add(Number(k)));
      for (const id of this.curbAttacked) if (!now_.has(id)) curb.setAttacked(id, false);
      for (const id of now_) if (!this.curbAttacked.has(id)) curb.setAttacked(id, true);
      this.curbAttacked = now_;
    }
    const m = CHUNK_M * PX_PER_M;
    const x0 = Math.floor(v.x / m), x1 = Math.floor((v.x + v.width) / m), y0 = Math.floor(v.y / m), y1 = Math.floor((v.y + v.height) / m);
    const range = `${x0},${y0},${x1},${y1}`;
    if (range !== this.curbRange) {
      this.curbRange = range;
      this.curbVisible.clear();
      for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) this.curbVisible.add(`${cx},${cy}`);
    }
    curb.update(now, this.curbVisible);
  }

  /** Heading along the highest-class road leaving the spawn node. */
  private spawnHeading(data: MapData, nodeId: number): number {
    const rank: Record<string, number> = { primary: 5, secondary: 4, tertiary: 3, residential: 2, service: 1 };
    const cls = new Map(data.roads.edges.map((e) => [e.id, rank[e.cls] ?? 0]));
    const from = nodePos(this.map.graph, nodeId);
    let best = -1;
    let angle = 0;
    for (const o of outEdges(this.map.graph, nodeId)) {
      const r = cls.get(o.edgeId) ?? 0;
      if (r <= best) continue;
      const to = nodePos(this.map.graph, o.to);
      best = r;
      angle = Math.atan2(to.y - from.y, to.x - from.x);
    }
    return angle;
  }

  private createLabels(data: MapData): void {
    for (const l of data.labels) {
      // Keep text upright.
      let a = l.angle;
      if (a > Math.PI / 2) a -= Math.PI;
      else if (a < -Math.PI / 2) a += Math.PI;
      const t = this.add
        .text(l.x * PX_PER_M, l.y * PX_PER_M, l.name, {
          fontFamily: 'sans-serif',
          fontSize: '12px',
          color: '#5a564e',
        })
        .setOrigin(0.5)
        .setRotation(a)
        .setDepth(DEPTH.STREET_LABELS);
      this.labels.push(t);
    }
  }

  update(_time: number, delta: number): void {
    const cam = this.cameras.main;
    (window as unknown as { __city?: { frames: number[] } }).__city?.frames.push(delta);
    if (this.mode === 'offline' && this.carSprite) {
      const dt = Math.min(delta / 1000, MAX_DT);
      stepCar(this.car, inputToCarControl(readInput(this)), dt, this.map.collision);
      const f = Math.min(1, Math.abs(this.car.speed) / CAR_MAX_SPEED);
      const target = ZOOM_STOPPED + (ZOOM_MAX_SPEED - ZOOM_STOPPED) * f;
      if (this.scene3d) {
        this.carSprite.setVisible(false);
        this.scene3d.car('offline-car', this.car, { ...carModel('offline-car'), stripe: null }, false);
        this.scene3d.tick(this.car.x, this.car.y, target, dt, performance.now(), this.car.angle);
      } else {
        this.carSprite.setPosition(this.car.x * PX_PER_M, this.car.y * PX_PER_M).setRotation(this.car.angle);
        cam.setZoom(cam.zoom + (target - cam.zoom) * Math.min(1, dt * 3));
      }
    }
    if (this.mode === 'online' && this.net && (this.entities || this.scene3d)) {
      const dt = Math.min(delta / 1000, MAX_DT);
      const now = performance.now();
      const input = readInput(this);
      if (this.scene3d) input.aim = this.scene3d.aimAt(this.input.activePointer, this.net.me);
      this.net.update(input, dt, now);
      this.renderOnline(this.net, this.scene3d ?? this.entities!, now);
      if (this.net.ready && this.audio) {
        this.audio.setEngine(this.net.myCar ? this.net.myCar.speed : null);
        this.audio.tick(this.listener(this.net));
      }
      if (this.scene3d) {
        // On foot 2.0, in a car 1.0 -> 0.7 with speed, eased over ~0.4 s; dead keeps the zoom it had.
        if (this.net.ready) {
          if (this.net.room.state.players.get(this.net.sessionId)?.alive !== false) {
            this.lastZt = zoomTarget(!this.net.myCar, this.net.myCar?.speed ?? 0);
          }
          this.scene3d.tick(this.net.me.x, this.net.me.y, this.lastZt, dt, now, this.net.me.angle);
        }
      } else {
        if (this.net.ready) cam.centerOn(this.net.me.x * PX_PER_M, this.net.me.y * PX_PER_M);
        if (this.net.room.state.players.get(this.net.sessionId)?.alive !== false) {
          const target = zoomTarget(!this.net.myCar, this.net.myCar?.speed ?? 0);
          cam.setZoom(cam.zoom + (target - cam.zoom) * (1 - Math.exp(-dt / ZOOM_TAU_S)));
        }
        const view = this.drawBuildingsOnline(cam);
        this.updateCurb(this.net, view, performance.now());
      }
    }
    // Labels keep a constant 12 px on screen and only show when zoomed in enough.
    const show = cam.zoom >= LABEL_MIN_ZOOM;
    const view = cam.worldView;
    for (const t of this.labels) {
      const near = show && t.x > view.x - 200 && t.x < view.right + 200 && t.y > view.y - 200 && t.y < view.bottom + 200;
      t.setVisible(near);
      if (near) t.setScale(1 / cam.zoom);
    }
  }
}
