import type Phaser from 'phaser';
import { CAR_MAX_SPEED, type GameEvent } from '@mg/shared';
import { VoiceLimiter, dedupeCrashes, spatialGain, stereoPan } from './audioMath';
import { isSteal } from './calloutsMath';
import { SYNTH_NAMES, synthBuffer, type SynthName } from './synth';
import { PX_PER_M } from './render/mapLayer';

/** Sounds loaded from committed CC0 files in /audio/<name>.ogg; everything else is synthesized. */
const FILE_NAMES = ['punch', 'death', 'death_me', 'crash', 'pickup', 'steal', 'cash', 'buzzer', 'door'] as const;
const STORE_KEY = 'mg.audio';
const DEFAULT_VOLUME = 0.6;
const LOG_MAX = 50;
const MAX_FIRES = 3;

export interface Listener { id: string; x: number; y: number; carId?: string }
interface Pos { x: number; y: number }
interface Settings { muted: boolean; volume: number }
interface Loop { src: AudioBufferSourceNode; gain: GainNode; pan: StereoPannerNode }

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const j = JSON.parse(raw) as Partial<Settings>;
      const v = typeof j.volume === 'number' && j.volume >= 0 && j.volume <= 1 ? j.volume : DEFAULT_VOLUME;
      return { muted: j.muted === true, volume: v };
    }
  } catch { /* storage blocked or corrupt: defaults */ }
  return { muted: false, volume: DEFAULT_VOLUME };
}

/**
 * Positioned game sound. Silent (and exception-free) until the first key/click unlocks the audio
 * context; feed it events from `CityScene.handleEvents`, the own car speed each frame, and call `tick`.
 */
export class AudioManager {
  /** Last 50 sounds started, newest last (exposed as `window.__audio` under ?debug=1). */
  readonly playedLog: string[] = [];
  /** Where an entity (player or car id) is now; null when unknown/vanished. Set by the scene. */
  locate: (id: string) => Pos | null = () => null;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private settings = loadSettings();
  private limiter = new VoiceLimiter();
  private active = new Map<number, AudioBufferSourceNode>();
  private engine: Loop | null = null;
  private fires = new Map<string, Loop>();
  /** File sounds are decoded in the background; false until they settle (sounds stay silent till then). */
  private ready = false;
  /** Synthesized sounds that failed or were not loaded as files fall back here, built on first use. */
  private synthFor = new Map<string, SynthName>();
  private silenced = false;
  private lastRate = -1;

  constructor(private readonly scene: Phaser.Scene) {
    this.limiter.onEvict = (id) => {
      try { this.active.get(id)?.stop(); } catch { /* already ended */ }
      this.active.delete(id);
    };
    const unlock = (): void => this.unlock();
    window.addEventListener('keydown', unlock);
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', this.onKey);
  }

  get unlocked(): boolean {
    return this.ctx !== null && this.ready;
  }

  get muted(): boolean { return this.settings.muted; }
  get volume(): number { return this.settings.volume; }

  private onKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'KeyM' || e.key === 'm' || e.key === 'M') this.toggleMute();
    else if (e.code === 'Minus' || e.key === '-') this.changeVolume(-0.1);
    else if (e.code === 'Equal' || e.key === '=' || e.key === '+') this.changeVolume(0.1);
  };

  private unlock(): void {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.connect(this.ctx.destination);
        this.applyMaster();
        void this.loadBuffers(this.ctx);
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
    } catch (err) {
      console.warn('audio unavailable', err);
    }
  }

  private async loadBuffers(ctx: AudioContext): Promise<void> {
    // Synthesis is lazy (see `buffer`) so the unlock handler does no blocking work; prewarm in idle time.
    for (const n of SYNTH_NAMES) this.synthFor.set(n, n);
    await Promise.all(FILE_NAMES.map(async (n) => {
      try {
        const res = await fetch(`/audio/${n}.ogg`);
        if (!res.ok) throw new Error(String(res.status));
        this.buffers.set(n, await ctx.decodeAudioData(await res.arrayBuffer()));
      } catch {
        // No file or the browser cannot decode ogg: fall back to a synthesized stand-in (built on first use).
        this.synthFor.set(n, fallbackFor(n));
      }
    }));
    this.ready = true;
    this.prewarm(ctx, [...this.synthFor.keys()]);
  }

  /** Buffer for `name`, synthesizing it on first use. */
  private buffer(name: string): AudioBuffer | undefined {
    const have = this.buffers.get(name);
    if (have) return have;
    const synth = this.synthFor.get(name);
    if (!synth || !this.ctx) return undefined;
    const b = synthBuffer(this.ctx, synth);
    this.buffers.set(name, b);
    return b;
  }

  /** Builds the remaining synthesized buffers one per idle slot. */
  private prewarm(ctx: AudioContext, names: string[]): void {
    const next = names.shift();
    if (next === undefined || this.ctx !== ctx) return;
    const run = (): void => {
      try { this.buffer(next); } catch { /* built on demand later */ }
      this.prewarm(ctx, names);
    };
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
    if (ric) ric.call(window, run); else setTimeout(run, 50);
  }

  private applyMaster(): void {
    if (this.master) this.master.gain.value = this.settings.muted ? 0 : this.settings.volume;
  }

  private save(): void {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(this.settings)); } catch { /* ignore */ }
  }

  toggleMute(): void {
    this.settings.muted = !this.settings.muted;
    this.applyMaster();
    this.save();
  }

  changeVolume(delta: number): void {
    this.settings.volume = Math.round(Math.max(0, Math.min(1, this.settings.volume + delta)) * 10) / 10;
    this.applyMaster();
    this.save();
  }

  /** Own car engine loop; pass null when not driving. */
  setEngine(speed: number | null): void {
    if (!this.unlocked || !this.ctx || !this.master || this.silenced) return;
    try {
      if (speed === null) {
        if (this.engine) { this.stopLoop(this.engine); this.engine = null; }
        this.lastRate = -1;
        return;
      }
      if (!this.engine) {
        this.engine = this.startLoop('engine', 0.25, 0);
        this.log('engine');
      }
      const f = Math.min(1, Math.abs(speed) / CAR_MAX_SPEED);
      const rate = Math.round((0.7 + 0.9 * f) * 50) / 50;
      if (rate !== this.lastRate) {
        this.lastRate = rate;
        this.engine?.src.playbackRate.setTargetAtTime(rate, this.ctx.currentTime, 0.05);
      }
    } catch (err) {
      console.warn('engine sound failed', err);
    }
  }

  /** Refreshes looping fires' volume/pan against the listener and drops fires of vanished cars. */
  tick(me: Listener): void {
    if (!this.unlocked || this.silenced) return;
    for (const [carId, loop] of this.fires) {
      const p = this.locate(carId);
      if (!p) { this.stopLoop(loop); this.fires.delete(carId); continue; }
      const { gain, pan } = this.spatial(p, me, false);
      loop.gain.gain.value = gain * 0.5;
      loop.pan.pan.value = pan;
    }
  }

  /** Connection lost/reconnecting: stop the engine and fire loops and ignore events until `resume`. */
  silence(): void {
    this.silenced = true;
    if (this.engine) { this.stopLoop(this.engine); this.engine = null; }
    this.lastRate = -1;
    for (const l of this.fires.values()) this.stopLoop(l);
    this.fires.clear();
  }

  resume(): void {
    this.silenced = false;
  }

  /** `dropFrom` (dropId -> who dropped it) tells a real steal from re-picking up my own drop. */
  onEvents(events: GameEvent[], me: Listener, dropFrom: ReadonlyMap<string, string> = new Map()): void {
    if (!this.unlocked || this.silenced) return;
    // A car-car crash emits one event per car: play one crunch per cluster within 5 m (own car preferred).
    const crashes = events.flatMap((e) => (e.type === 'crash' ? [{ e, x: e.x, y: e.y, own: e.carId === me.carId }] : []));
    const keep = new Set<GameEvent>(dedupeCrashes(crashes).map((c) => c.e));
    for (const e of events) {
      if (e.type === 'crash' && !keep.has(e)) continue;
      try {
        this.handle(e, me, dropFrom);
      } catch (err) {
        console.warn('audio event failed', e.type, err);
      }
    }
  }

  private handle(e: GameEvent, me: Listener, dropFrom: ReadonlyMap<string, string>): void {
    switch (e.type) {
      case 'shot':
        this.play(`shot${1 + Math.floor(Math.random() * 3)}`, `shot:${e.shooterId}`, e.shooterId === me.id ? null : e.from, me, 1, 0.92 + Math.random() * 0.16);
        break;
      case 'punch':
        this.play('punch', `punch:${e.attackerId}`, e.attackerId === me.id ? null : this.locate(e.attackerId) ?? 'skip', me);
        break;
      case 'killed':
        this.play(e.victimId === me.id ? 'death_me' : 'death', `killed:${e.victimId}`, e.victimId === me.id ? null : this.locate(e.victimId) ?? 'skip', me);
        break;
      case 'crash': {
        const own = e.carId === me.carId;
        this.play('crash', `crash:${e.carId}`, own ? null : { x: e.x, y: e.y }, me, Math.min(1, e.speed / 20));
        break;
      }
      case 'carBurning': {
        // Engine and fire loops are exempt from the 6-voice cap (the limiter only governs one-shots); fires are capped by MAX_FIRES.
        if (this.fires.has(e.carId) || this.fires.size >= MAX_FIRES || !this.ctx) break;
        const p = { x: e.x, y: e.y };
        const { gain, pan } = this.spatial(p, me, false);
        const loop = this.startLoop('fire', gain * 0.5, pan);
        if (loop) { this.fires.set(e.carId, loop); this.log('fire'); }
        break;
      }
      case 'carExploded': {
        const loop = this.fires.get(e.carId);
        if (loop) { this.stopLoop(loop); this.fires.delete(e.carId); }
        this.play('explosion', `explosion:${e.carId}`, { x: e.x, y: e.y }, me);
        break;
      }
      case 'pickedUp':
        if (e.playerId === me.id) this.play(isSteal(dropFrom, e, me.id) ? 'steal' : 'pickup', 'pickup:me', null, me);
        break;
      case 'delivered':
        if (e.playerId === me.id) this.play('cash', 'cash:me', null, me);
        break;
      case 'expired':
        if (e.playerId === me.id) this.play('buzzer', 'buzzer:me', null, me);
        break;
      case 'jacked': {
        const own = e.by === me.id || e.victimId === me.id;
        const at = own ? null : this.locate(e.carId) ?? 'skip';
        this.play('door', `door:${e.carId}`, at, me);
        this.play('yelp', `yelp:${e.carId}`, at, me);
        break;
      }
      case 'entered':
      case 'exited':
        this.play('door', `door:${e.playerId}`, e.playerId === me.id ? null : this.locate(e.playerId) ?? 'skip', me);
        break;
      default:
        break;
    }
  }

  /** gain/pan for a sound at `at` (null/own = full volume, centred). */
  private spatial(at: Pos | null, me: Listener, own: boolean): { gain: number; pan: number } {
    if (own || !at) return { gain: 1, pan: 0 };
    const dist = Math.hypot(at.x - me.x, at.y - me.y);
    const zoom = this.scene.cameras.main.zoom;
    return { gain: spatialGain(dist), pan: stereoPan((at.x - me.x) * PX_PER_M * zoom, this.scene.cameras.main.width / 2) };
  }

  /** `at`: null = own/centred, 'skip' = unknown position (entity vanished), else a world position in metres. */
  private play(name: string, key: string, at: Pos | null | 'skip', me: Listener, gainMul = 1, rate = 1): void {
    if (at === 'skip' || !this.ctx || !this.master) return;
    const buf = this.buffer(name);
    if (!buf) return;
    const { gain, pan } = this.spatial(at, me, at === null);
    const g = gain * gainMul;
    if (g <= 0.001) return;
    // A context the browser still holds suspended would queue sounds and burst them on resume: log, don't schedule.
    if (this.ctx.state !== 'running') { this.log(name); return; }
    const id = this.limiter.request(key, g, performance.now(), at === null ? g + 0.001 : g);
    if (id === false) return;
    try {
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const gn = this.ctx.createGain();
    gn.gain.value = g;
    const pn = this.ctx.createStereoPanner();
    pn.pan.value = pan;
    src.connect(gn).connect(pn).connect(this.master);
    this.active.set(id, src);
    src.onended = () => { this.active.delete(id); this.limiter.release(id); src.disconnect(); };
    src.start();
    this.log(name);
    } catch (err) {
      this.limiter.release(id);
      this.active.delete(id);
      throw err;
    }
  }

  private startLoop(name: string, gain: number, pan: number): Loop | null {
    const buf = this.buffer(name);
    if (!this.ctx || !this.master || !buf) return null;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    const p = this.ctx.createStereoPanner();
    p.pan.value = pan;
    src.connect(g).connect(p).connect(this.master);
    src.start();
    return { src, gain: g, pan: p };
  }

  private stopLoop(l: Loop): void {
    try { l.src.stop(); l.src.disconnect(); } catch { /* already stopped */ }
  }

  private log(name: string): void {
    this.playedLog.push(name);
    if (this.playedLog.length > LOG_MAX) this.playedLog.splice(0, this.playedLog.length - LOG_MAX);
  }

  destroy(): void {
    window.removeEventListener('keydown', this.onKey);
    if (this.engine) this.stopLoop(this.engine);
    for (const l of this.fires.values()) this.stopLoop(l);
    void this.ctx?.close().catch(() => undefined);
  }
}

function fallbackFor(n: (typeof FILE_NAMES)[number]): SynthName {
  switch (n) {
    case 'cash': case 'pickup': return 'go';
    case 'buzzer': return 'horn';
    case 'crash': case 'death': case 'death_me': return 'explosion';
    default: return 'shot2';
  }
}
