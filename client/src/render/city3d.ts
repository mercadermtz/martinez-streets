import Phaser from 'phaser';
import { Map as MLMap, GeoJSONSource, setWorkerUrl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

// El dep se pre-bundlea con esbuild en dev, donde un URL relativo al worker no existe: fijamos el URL de Vite.
setWorkerUrl(maplibreWorkerUrl);
import type { MapData } from '@mg/shared';
import { ROAD_WIDTH } from '@mg/shared';
import { DEPTH, PX_PER_M } from './layers';
import type { CarLook, WalkerLook } from './entities';
import type { Pose } from '../interp';
import { bob } from '../walkerLook';
import { BOT_LABEL_CSS } from '../combatMath';
import { CAR_TEX_SCALE, carSize, carTextureKey } from './carArt';
import { inputBlocked } from '../input';

/**
 * Modo 3D inmersivo (`?threed=1`): la ciudad se dibuja con MapLibre GL (edificios extruidos,
 * árboles de parque, calles) en un canvas detrás del de Phaser; las entidades (gente, autos, anillos)
 * y el efecto de "toldos de árboles" viven en un GeoJSON de MapLibre actualizado por frame. Los
 * overlays que Phaser ya sabe dibujar (nombres, efectos, textos) se proyectan del mundo al screen.
 */

/** Equirect projections (igual que shared/geo.ts): x metros al este, y al sur desde el origen. */
type LngLat = [number, number];

const CIRCUM = 40075016.686; // mundo Web Mercator, metros de circunferencia
const FLOOR = 3; // metros por piso (MapBuilding.levels)
const SPRITE_H_M = 3;
const LABEL_UP_M = 1.7;
const RING_R = 1.24 * 0.5 * SPRITE_H_M * PX_PER_M; // mundo px (igual que entities.ts)
const RING_PX = 1.5;
const RING_LOCAL_PX = 2;
const POOL_R = 0.8 * PX_PER_M; // mundo px aproximado de la elipse de muerto
const POOL_COLOR = '#6e1010';
const DEAD_KEYS = new Map<string, string>(); // body -> key del sprite gris de muerto

const ZOOM_TAU_S = 0.13;
const FIRE_FLICKER_MS = 90;
const FIRE_COLORS = ['#ff8a1f', '#ffc247'];

/** Look "inmersivo": cámara baja, lente ancha y cielo en el horizonte. */
const PITCH_DEFAULT = 60;
const PITCH_MIN = 20;
const PITCH_MAX = 78;
const FOV_DEG = 50; // lente más ancha que el default de MapLibre (~37°)
const SKY = '#9ccbe8';
const GRASS = '#9cc16b'; // suelo entre manzanas: patios y jardines
const PARK = '#6aa84c';
const WATER = '#3f93a8';
const ASPHALT = '#707279';
const SIDEWALK = '#eadfc6';
const TREE_A = '#4f8f3f';
const TREE_B = '#3b7a3a';
const TREE_C = '#6a9a3c';
/** Muros pastel y techos terracota/pizarra: el look "maqueta" de Apple Maps / Anywhere. */
const WALLS = ['#f3e7d0', '#f0d9a6', '#d4e4c6', '#cddbec', '#f2c9b4', '#e8d2dc', '#f6efe0'];
const ROOFS = ['#d9744f', '#d9744f', '#d9744f', '#c2553d', '#8d93a8', '#e2cfa8'];
const SHED_ROOF = '#9ea3a8';
const ROOF_T = 1.3; // espesor de la losa de techo (m)

const hash = (p: { x: number; y: number }): number => {
  let h = (Math.round(p.x * 10) * 73856093) ^ (Math.round(p.y * 10) * 19349663);
  h = (h + 0x9e3779b9) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
};

const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const inPoly = (x: number, y: number, poly: { x: number; y: number }[]): boolean => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
};

interface W3 {
  id: string;
  pose: Pose;
  name: string;
  look: WalkerLook;
  bot: boolean;
  dist: number;
  lx: number;
  ly: number;
  label: Phaser.GameObjects.Text;
  hidden: boolean;
}
interface C3 { id: string; pose: Pose; look: CarLook; burning: boolean }
type Prop = Record<string, string | number | boolean>;

/** Punto del mundo (metros) proyectado a pantalla; `s` = screen px por cada mundo px (PX_PER_M). */
export interface ScreenPt { x: number; y: number; s: number }

/**
 * Render de la ciudad en 3D. La simulación sigue 2D (servidor y netcode intactos): esto es una
 * cámara nueva sobre el mismo mundo. El canvas de MapLibre vive debajo del de Phaser (transparente).
 */
export class City3D {
  private readonly map: MLMap;
  private readonly latlng: (x: number, y: number) => LngLat;
  private readonly container: HTMLDivElement;
  private walkers = new Map<string, W3>();
  private cars = new Map<string, C3>();
  private uploaded = new Set<string>();
  private readonly texH = new Map<string, number>();
  private camZoom = 2;
  private bearing = 0;
  private pitch = PITCH_DEFAULT;
  private followHeading = false;
  private heading = 0; // radianes (mundo): con followHeading el bearing se alinea al auto/persona
  private tickCount = 0;
  private started = false;
  private readonly pendingLayers: { layer: unknown; beforeId?: string }[] = [];
  /** Índice espacial de edificios (celdas de 100 m) para generar detalle solo cerca del jugador. */
  private readonly bCells = new Map<string, number[]>();
  private readonly bInfo: { cx: number; cy: number; area: number; sa: number; h: number }[] = [];
  private detailAt = { x: 1e9, y: 1e9, t: -1e9 };
  private readonly keys: { r: Phaser.Input.Keyboard.Key; rotL: Phaser.Input.Keyboard.Key; rotR: Phaser.Input.Keyboard.Key; v: Phaser.Input.Keyboard.Key };
  private readonly resize = (): void => { this.map.resize(); };

  constructor(
    private readonly scene: Phaser.Scene,
    private readonly data: MapData,
    private readonly start: { x: number; y: number },
  ) {
    const t0 = performance.now();
    const cosLat = Math.cos((data.origin.lat * Math.PI) / 180);
    this.latlng = (x, y) => [data.origin.lon + x / (cosLat * 111320), data.origin.lat - y / 110540];

    this.container = document.createElement('div');
    this.container.style.cssText = 'position:absolute;inset:0;z-index:0;';
    const game = document.getElementById('game') ?? document.body;
    game.insertBefore(this.container, game.firstChild);
    // Neblina del horizonte: un velo claro donde el cielo se junta con el suelo (respiración atmosférica).
    const haze = document.createElement('div');
    haze.style.cssText =
      'position:absolute;inset:0;z-index:0;pointer-events:none;' +
      'background:linear-gradient(to bottom, rgba(255,255,255,0) 40%, rgba(245,251,255,0.7) 52%, rgba(255,255,255,0) 62%)';
    this.container.appendChild(haze);

    const canvas = this.scene.game.canvas as HTMLCanvasElement;
    canvas.style.position = 'absolute';
    canvas.style.inset = '0';
    canvas.style.zIndex = '1';

    this.map = new MLMap({
      container: this.container,
      style: this.style(cosLat) as never,
      center: this.latlng(start.x, start.y),
      zoom: this.zFromMpp(cosLat, 1 / (PX_PER_M * this.camZoom)),
      bearing: this.bearing,
      pitch: this.pitch,
      interactive: false,
      attributionControl: false,
      renderWorldCopies: false,
      maxPitch: 85,
      maxBounds: this.boundsOf(data.bounds),
    });
    this.map.setVerticalFieldOfView(FOV_DEG);
    console.info(`[3d] construido en ${Math.round(performance.now() - t0)} ms`);
    this.map.once('load', () => this.readyDone());
    const status = document.getElementById('status');
    if (status) { status.textContent = 'Construyendo la ciudad 3D…'; status.hidden = false; }

    this.keys = scene.input.keyboard!.addKeys({
      r: Phaser.Input.Keyboard.KeyCodes.R,
      rotL: Phaser.Input.Keyboard.KeyCodes.OPEN_BRACKET,
      rotR: Phaser.Input.Keyboard.KeyCodes.CLOSED_BRACKET,
      v: Phaser.Input.Keyboard.KeyCodes.V,
    }) as typeof this.keys;

    for (const key of this.scene.textures.getTextureKeys()) {
      const m = /^p_([a-zA-Z]+)_(stand|gun|hold|reload)$/.exec(key);
      if (!m) continue;
      const img = this.scene.textures.get(key).getSourceImage() as HTMLImageElement;
      this.map.addImage(key, img);
      this.texH.set(key, img.height);
      // Una capa de símbolo por icono: `icon-image` data-driven no renderiza en MapLibre 6.
      this.addWalkerLayer(key);
      if (m[2] === 'stand' && !DEAD_KEYS.has(m[1]!)) {
        const deadKey = `d_${m[1]}`;
        DEAD_KEYS.set(m[1]!, deadKey);
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = '#666666';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.globalCompositeOperation = 'destination-in';
        ctx.drawImage(img, 0, 0);
        this.map.addImage(deadKey, ctx.getImageData(0, 0, c.width, c.height));
        this.texH.set(deadKey, img.height);
        this.addWalkerLayer(deadKey);
      }
    }

    this.indexBuildings();
    window.addEventListener('resize', this.resize);
    const self = this;
    (window as unknown as { __city3d: unknown }).__city3d = {
      map: self.map,
      get started() { return self.started; },
      get tickCount() { return self.tickCount; },
      get zt() { return self.camZoom; },
      get bearing() { return self.bearing; },
      get pitch() { return self.pitch; },
      set bearing(b: number) { self.bearing = ((b % 360) + 360) % 360; },
      set pitch(p: number) { self.pitch = Math.max(0, Math.min(70, p)); },
      project: (x: number, y: number) => self.project(x, y),
    };
  }

  /** Zoom de MapLibre para `mpp` metros por screen px (a esta latitud). */
  private zFromMpp(cosLat: number, mpp: number): number {
    return Math.log2((CIRCUM * cosLat) / (512 * mpp));
  }

  private boundsOf(b: MapData['bounds']): [[number, number], [number, number]] {
    const pad = 200;
    // y crece hacia el sur: minY es el norte (lat mayor), maxY el sur (lat menor). El meridian/lng no depende de y.
    const west = this.latlng(b.minX - pad, 0)[0];
    const east = this.latlng(b.maxX + pad, 0)[0];
    const south = this.latlng(0, b.maxY + pad)[1];
    const north = this.latlng(0, b.minY - pad)[1];
    return [[west, south], [east, north]];
  }

  /** Punto de pantalla para un punto del mundo y la escala local (perspectiva incluida). */
  project(x: number, y: number): ScreenPt {
    const p = this.map.project(this.latlng(x, y));
    const d = 0.5;
    const px = this.map.project(this.latlng(x + d, y));
    const py = this.map.project(this.latlng(x, y + d));
    const s = (Math.hypot(px.x - p.x, px.y - p.y) + Math.hypot(py.x - p.x, py.y - p.y)) / (2 * d * PX_PER_M);
    return { x: p.x, y: p.y, s };
  }

  /** El "zoom de cámara" equivalente al 2D (0.7 parado en auto, 2 a pie). */
  get zt(): number {
    return this.camZoom;
  }

  /** Ángulo de puntería exacto (pitch y bearing incluidos): mundo bajo el cursor - yo. */
  aimAt(pointer: { x: number; y: number }, me: { x: number; y: number }): number {
    const ll = this.map.unproject([pointer.x, pointer.y]);
    const cosLat = Math.cos((this.data.origin.lat * Math.PI) / 180);
    const wx = (ll.lng - this.data.origin.lon) * cosLat * 111320;
    const wy = -(ll.lat - this.data.origin.lat) * 110540;
    return Math.atan2(wy - me.y, wx - me.x);
  }

  /** Avanza la cámara (R gira, [ ] inclinan, V sigue el rumbo) y publica las entidades de este frame. */
  tick(x: number, y: number, ztTarget: number, dt: number, now: number, heading?: number): void {
    this.tickCount++;
    if (heading !== undefined) this.heading = heading;
    const k = this.keys;
    if (!inputBlocked()) {
      if (Phaser.Input.Keyboard.JustDown(k.r)) { this.followHeading = false; this.bearing = (this.bearing + 45) % 360; }
      if (Phaser.Input.Keyboard.JustDown(k.v)) this.followHeading = !this.followHeading;
      if (Phaser.Input.Keyboard.JustDown(k.rotL)) this.pitch = Math.max(PITCH_MIN, this.pitch - 10);
      if (Phaser.Input.Keyboard.JustDown(k.rotR)) this.pitch = Math.min(PITCH_MAX, this.pitch + 10);
    }
    if (this.followHeading) {
      // Rumbo del mundo (0 = este) -> bearing de la cámara, con giro suave por el camino corto.
      const target = (-this.heading * 180) / Math.PI;
      const diff = ((target - this.bearing + 540) % 360) - 180;
      this.bearing = (this.bearing + diff * Math.min(1, dt * 6) + 360) % 360;
    }
    this.camZoom += (ztTarget - this.camZoom) * (1 - Math.exp(-dt / ZOOM_TAU_S));
    const cosLat = Math.cos((this.data.origin.lat * Math.PI) / 180);
    this.map.jumpTo({ center: this.latlng(x, y), zoom: this.zFromMpp(cosLat, 1 / (PX_PER_M * this.camZoom)), bearing: this.bearing, pitch: this.pitch });
    this.updateDetail(x, y, now);
    this.flush(now);
  }

  // --- misma API que EntityLayer --- //

  walker(id: string, pose: Pose, name: string, look: WalkerLook, bot = false): void {
    let w = this.walkers.get(id);
    if (!w) {
      const label = this.scene.add
        .text(0, 0, name, { fontFamily: 'sans-serif', fontSize: '12px', color: '#222' })
        .setOrigin(0.5)
        .setDepth(DEPTH.NAME_TAGS);
      w = { id, pose, name, look, bot, dist: 0, lx: pose.x, ly: pose.y, label, hidden: false };
      this.walkers.set(id, w);
    }
    w.pose = pose;
    w.name = name;
    w.look = look;
    w.hidden = false;
    const step = Math.hypot(pose.x - w.lx, pose.y - w.ly);
    if (step < 3) w.dist += step;
    w.lx = pose.x;
    w.ly = pose.y;
    if (w.label.text !== name) w.label.setText(name);
    const labelColor = look.dead ? '#777' : bot ? BOT_LABEL_CSS : '#222';
    if (w.label.style.color !== labelColor) w.label.setColor(labelColor);
  }

  hideWalker(id: string): void {
    const w = this.walkers.get(id);
    if (!w) return;
    w.hidden = true;
    w.label.setVisible(false);
  }

  car(id: string, pose: Pose, look: CarLook, burning: boolean, _now?: number): void {
    const key = carTextureKey(this.scene, look.model, look.body);
    if (!this.uploaded.has(key)) {
      this.uploaded.add(key);
      this.addImage(key);
      this.addCarLayer(key);
    }
    this.cars.set(id, { id, pose, look, burning });
  }

  /** Sube una textura de Phaser al map: los PNG son Image, los generados (autos) son canvas -> ImageData. */
  private addImage(key: string): void {
    const src = this.scene.textures.get(key).getSourceImage() as HTMLImageElement | HTMLCanvasElement;
    if (src instanceof HTMLCanvasElement) {
      this.map.addImage(key, src.getContext('2d')!.getImageData(0, 0, src.width, src.height));
    } else {
      this.map.addImage(key, src);
    }
  }

  /** Capa de símbolo con `icon-image` constante para un icono (la variante data-driven no pinta en ML 6). */
  private addWalkerLayer(icon: string): void {
    this.addSymbolLayer({
      id: `w:${icon}`,
      type: 'symbol',
      source: 'dyn',
      filter: ['==', ['get', 'icon'], icon],
      layout: {
        'icon-image': icon, 'icon-size': ['get', 'sz'], 'icon-rotate': ['get', 'ang'],
        'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'viewport',
        'icon-allow-overlap': true, 'icon-ignore-placement': true,
      },
      paint: { 'icon-opacity': ['get', 'op'] },
    });
  }

  private addCarLayer(icon: string): void {
    this.addSymbolLayer({
      id: `c:${icon}`,
      type: 'symbol',
      source: 'dyn',
      filter: ['==', ['get', 'icon'], icon],
      layout: {
        'icon-image': icon, 'icon-size': ['get', 'sz'], 'icon-rotate': ['get', 'ang'],
        'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'viewport',
        'icon-allow-overlap': true, 'icon-ignore-placement': true,
      },
      paint: { 'icon-opacity': ['get', 'op'] },
    }, 'wfire');
  }

  private addSymbolLayer(layer: unknown, beforeId?: string): void {
    // Señal de estilo aplicado: la fuente 'dyn' ya existe (isStyleLoaded miente en algunos entornos).
    if (this.map.getSource('dyn')) this.map.addLayer(layer as never, beforeId);
    else this.pendingLayers.push({ layer, beforeId });
  }

  prune(carIds: Set<string>, playerIds: Set<string>): void {
    for (const [id, w] of this.walkers) if (!playerIds.has(id)) { w.label.destroy(); this.walkers.delete(id); }
    for (const id of this.cars.keys()) if (!carIds.has(id)) this.cars.delete(id);
  }

  destroy(): void {
    window.removeEventListener('resize', this.resize);
    this.map.remove();
    this.container.remove();
    for (const w of this.walkers.values()) w.label.destroy();
  }

  // --- detalle cercano: ventanas y azoteas --- //

  private indexBuildings(): void {
    const CELL = 100;
    this.data.buildings.forEach((b, i) => {
      let sx = 0, sy = 0, sa = 0;
      const n = b.pts.length;
      for (let k = 0, j = n - 1; k < n; j = k++) {
        const p = b.pts[k]!, q = b.pts[j]!;
        sx += p.x; sy += p.y;
        sa += (q.x * p.y - p.x * q.y) / 2;
      }
      const p0 = b.pts[0];
      this.bInfo.push({ cx: sx / Math.max(1, n), cy: sy / Math.max(1, n), area: Math.abs(sa), sa, h: p0 ? hash(p0) : 0 });
      const key = `${Math.floor(this.bInfo[i]!.cx / CELL)},${Math.floor(this.bInfo[i]!.cy / CELL)}`;
      const l = this.bCells.get(key);
      if (l) l.push(i); else this.bCells.set(key, [i]);
    });
  }

  /** Cada ~35 m recorridos regenera ventanas (< 115 m) y cajas de azotea (< 240 m) alrededor de (x, y). */
  private updateDetail(x: number, y: number, now: number): void {
    const src = this.map.getSource('detail') as GeoJSONSource | undefined;
    if (!src) return;
    const a = this.detailAt;
    if (Math.hypot(x - a.x, y - a.y) < 35 || now - a.t < 500) return;
    a.x = x; a.y = y; a.t = now;
    const feats: { type: 'Feature'; geometry: unknown; properties: Record<string, string | number> }[] = [];
    const quad = (pts: [number, number][], base: number, top: number, col: string): void => {
      const ring = pts.map(([px, py]) => this.latlng(px, py));
      ring.push(ring[0]!);
      feats.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { base, top, col } });
    };
    const R = 240, CELL = 100;
    const frac = (h: number, k: number): number => (Math.imul(h ^ Math.imul(k + 1, 0x9e3779b1), 0x85ebca6b) >>> 8) / 16777216;
    let windows = 0;
    for (let cx = Math.floor((x - R) / CELL); cx <= Math.floor((x + R) / CELL); cx++) {
      for (let cy = Math.floor((y - R) / CELL); cy <= Math.floor((y + R) / CELL); cy++) {
        for (const i of this.bCells.get(`${cx},${cy}`) ?? []) {
          const info = this.bInfo[i]!, b = this.data.buildings[i]!;
          const d = Math.hypot(info.cx - x, info.cy - y);
          if (d > R || info.area < 20) continue;
          const top = Math.max(3, b.levels * FLOOR);
          // Ventanas: una por ~3.2 m de fachada y por piso, hundidas 0 / saliendo 0.25 m de la pared.
          if (d < 115 && b.kind !== 'shed' && windows < 9000) {
            const pts = b.pts;
            for (let k = 0, j = pts.length - 1; k < pts.length; j = k++) {
              const A = pts[j]!, B = pts[k]!;
              const dx = B.x - A.x, dy = B.y - A.y, L = Math.hypot(dx, dy);
              if (L < 3.4) continue;
              const ux = dx / L, uy = dy / L;
              const nx = info.sa > 0 ? uy : -uy, ny = info.sa > 0 ? -ux : ux; // normal hacia afuera
              const count = Math.floor((L - 1.2) / 3.2);
              for (let w = 0; w < count; w++) {
                const s = 0.6 + (L - 1.2) * ((w + 0.5) / count);
                const hw = 0.7;
                const p1: [number, number] = [A.x + ux * (s - hw) + nx * 0.02, A.y + uy * (s - hw) + ny * 0.02];
                const p2: [number, number] = [A.x + ux * (s + hw) + nx * 0.02, A.y + uy * (s + hw) + ny * 0.02];
                const p3: [number, number] = [p2[0] + nx * 0.25, p2[1] + ny * 0.25];
                const p4: [number, number] = [p1[0] + nx * 0.25, p1[1] + ny * 0.25];
                for (let f = 0; f < b.levels; f++) {
                  if (f === 0 && frac(info.h, k * 31 + w) < 0.25) continue; // planta baja: puertas/rejas
                  const r = frac(info.h, k * 977 + w * 13 + f);
                  quad([p1, p2, p3, p4], f * FLOOR + 1, f * FLOOR + 2.3, r < 0.15 ? '#bcd3e4' : r < 0.2 ? '#f4d27a' : '#5f84a6');
                  windows++;
                }
              }
            }
          }
          // Azotea: caja de escalera y equipo de aire (ubicación determinista dentro del contorno).
          if (info.area > 28) {
            const placeBox = (ox: number, oy: number, half: number, hgt: number, col: string): void => {
              const bx = info.cx + ox, by = info.cy + oy;
              if (!inPoly(bx - half, by - half, b.pts) || !inPoly(bx + half, by + half, b.pts) ||
                  !inPoly(bx - half, by + half, b.pts) || !inPoly(bx + half, by - half, b.pts)) return;
              quad([[bx - half, by - half], [bx + half, by - half], [bx + half, by + half], [bx - half, by + half]], top, top + hgt, col);
            };
            const sp = Math.min(3, Math.sqrt(info.area) * 0.18);
            if (b.levels >= 2) placeBox((frac(info.h, 1) - 0.5) * sp, (frac(info.h, 2) - 0.5) * sp, 1.0, 2.2, '#c9c2b4');
            placeBox((frac(info.h, 3) - 0.5) * sp * 2.4 + 1.6, (frac(info.h, 4) - 0.5) * sp * 2.4, 0.55, 0.9, '#8d949b');
            if (info.area > 90) placeBox(-2.2 + (frac(info.h, 5) - 0.5), 1.8 + (frac(info.h, 6) - 0.5), 0.8, 1.4, '#a8a094');
          }
        }
      }
    }
    src.setData({ type: 'FeatureCollection', features: feats } as never);
  }

  // --- publicación --- //

  private flush(now: number): void {
    const feats: { type: 'Feature'; geometry: unknown; properties: Prop }[] = [];
    const pt = (x: number, y: number, props: Prop): void => {
      feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: this.latlng(x, y) }, properties: props });
    };

    for (const w of this.walkers.values()) {
      if (w.hidden) continue;
      const look = w.look;
      const dead = look.dead;
      const b = dead ? { scale: 1, angle: 0 } : bob(w.dist);
      const bodyTex = textureKey2(look.body, dead ? 'stand' : look.pose);
      const imgH = this.texH.get(bodyTex) ?? 48;
      const k = ((SPRITE_H_M * PX_PER_M * this.camZoom) / imgH) * b.scale;
      const icon = dead ? DEAD_KEYS.get(w.look.body) ?? bodyTex : bodyTex;
      pt(w.pose.x, w.pose.y, {
        kind: 'walker', icon, op: dead ? 0.7 : 1,
        ang: (-(w.pose.angle + b.angle) * 180) / Math.PI, sz: k,
      });
      if (dead) {
        pt(w.pose.x, w.pose.y, { kind: 'pool', c: POOL_COLOR, r: POOL_R * this.zt, op: 0.55 });
      } else if (look.ring !== null) {
        pt(w.pose.x, w.pose.y, {
          kind: 'ring', c: `#${look.ring.toString(16).padStart(6, '0')}`, r: RING_R * this.camZoom, op: 1,
          sw: (look.local ? RING_LOCAL_PX : RING_PX) * this.camZoom,
        });
      }
      const p = this.project(w.pose.x, w.pose.y - LABEL_UP_M);
      w.label.setPosition(p.x, p.y).setScale(Math.max(0.4, this.camZoom)).setVisible(true);
    }

    for (const c of this.cars.values()) {
      const { l } = carSize(c.look.model);
      pt(c.pose.x, c.pose.y, {
        kind: 'car', icon: carTextureKey(this.scene, c.look.model, c.look.body), op: 1,
        ang: (-c.pose.angle * 180) / Math.PI, sz: CAR_TEX_SCALE * this.camZoom,
      });
      if (c.burning) {
        pt(c.pose.x, c.pose.y, {
          kind: 'fire', c: FIRE_COLORS[Math.floor(now / FIRE_FLICKER_MS) % 2]!, r: (l / 2) * PX_PER_M * this.camZoom * 0.85, op: 0.7,
        });
      }
    }

    const src = this.map.getSource('dyn') as GeoJSONSource | undefined;
    // Antes de que el estilo cargue no existe la fuente; el frame siguiente reintenta.
    if (src) {
      if (this.pendingLayers.length) {
        for (const p of this.pendingLayers) this.map.addLayer(p.layer as never, p.beforeId);
        this.pendingLayers.length = 0;
      }
      src.setData({ type: 'FeatureCollection', features: feats } as never);
      this.readyDone();
    }
  }

  private readyDone(): void {
    if (this.started) return;
    this.started = true;
    console.info('[3d] listo');
    const el = document.getElementById('status');
    if (el) { el.textContent = ''; el.hidden = true; }
  }

  // --- estilo --- //

  private style(cosLat: number): object {
    const Z0 = 16;
    const Z1 = 21;
    const pxpm = (z: number): number => (512 * 2 ** z) / (CIRCUM * cosLat);
    // Los stops dependen de zoom y de la feature: el interpolate de zoom debe ser la expresion top-level.
    const zoomWidth = (key: string): unknown[] => [
      'interpolate', ['exponential', 2], ['zoom'],
      Z0, ['*', ['get', key], pxpm(Z0)],
      Z1, ['*', ['get', key], pxpm(Z1)],
    ];

    const features: Record<string, unknown>[] = [];
    const { data, latlng } = this;
    features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [data.boundary.map((p) => latlng(p.x, p.y))] }, properties: { kind: 'ground' } });
    for (const ar of data.areas) {
      features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ar.poly.map((p) => latlng(p.x, p.y))] }, properties: { kind: ar.kind } });
    }
    const nodes = new Map<number, { x: number; y: number }>();
    for (const n of data.roads.nodes) nodes.set(n.id, n);
    for (const e of data.roads.edges) {
      const a = nodes.get(e.a);
      const b = nodes.get(e.b);
      if (!a || !b) continue;
      const w = ROAD_WIDTH[e.cls];
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: [latlng(a.x, a.y), latlng(b.x, b.y)] },
        properties: { kind: 'road', w, wc: w + 5 },
      });
    }
    for (const ln of data.lines) {
      features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: ln.pts.map((p) => latlng(p.x, p.y)) }, properties: { kind: ln.kind, wc: ln.kind === 'motorway' ? 12 : 2 } });
    }
    for (const b of data.buildings) {
      const p0 = b.pts[0];
      const h = p0 ? hash(p0) : 0;
      const total = Math.max(3, b.levels * FLOOR);
      const roof = b.kind === 'shed' ? SHED_ROOF : ROOFS[(h >>> 4) % ROOFS.length]!;
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [b.pts.map((p) => latlng(p.x, p.y))] },
        properties: { kind: 'building', wall: WALLS[(h >>> 12) % WALLS.length]!, roof, top: total, wallTop: total - ROOF_T },
      });
    }

    // "Canopy" de árboles dentro de los espacios verdes (análogo al dataset de Meta que usan los tweets):
    // dispersión determinista de círculos extruidos.
    const rnd = mulberry32(0xbeef);
    for (const ar of data.areas) {
      if (ar.kind !== 'green') continue;
      let area = 0;
      for (let i = 0, j = ar.poly.length - 1; i < ar.poly.length; j = i++) {
        const a = ar.poly[i]!, b = ar.poly[j]!;
        area += (a.x * b.y - b.x * a.y) / 2;
      }
      area = Math.abs(area);
      if (area < 60) continue;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of ar.poly) {
        if (p.x < x0) x0 = p.x;
        if (p.x > x1) x1 = p.x;
        if (p.y < y0) y0 = p.y;
        if (p.y > y1) y1 = p.y;
      }
      const n = Math.min(260, Math.round(area / 20));
      const placed: { x: number; y: number; r: number }[] = [];
      for (let tries = 0; tries < n * 8 && placed.length < n; tries++) {
        const cx = x0 + rnd() * (x1 - x0);
        const cy = y0 + rnd() * (y1 - y0);
        if (!inPoly(cx, cy, ar.poly)) continue;
        let ok = true;
        for (const p of placed) if (Math.hypot(cx - p.x, cy - p.y) < p.r + 3.2) { ok = false; break; }
        if (!ok) continue;
        const r = 3 + rnd() * 2.2;
        placed.push({ x: cx, y: cy, r });
        const ring: LngLat[] = [];
        for (let i = 0; i < 7; i++) {
          const a = (i / 7) * Math.PI * 2;
          ring.push(latlng(cx + Math.cos(a) * r, cy + Math.sin(a) * r));
        }
        features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { kind: 'tree', ht: 3.2 + rnd() * 3, col: [TREE_A, TREE_B, TREE_C][Math.floor(rnd() * 3)] } });
      }
    }

    // Arbolado de vereda: un árbol cada ~24 m a un lado de cada calle (se saltea ~30 %).
    let street = 0;
    for (const e of data.roads.edges) {
      if (street > 5500) break;
      const a = nodes.get(e.a), bn = nodes.get(e.b);
      if (!a || !bn) continue;
      const len = Math.hypot(bn.x - a.x, bn.y - a.y);
      if (len < 12) continue;
      const nx = -(bn.y - a.y) / len, ny = (bn.x - a.x) / len;
      const off = ROAD_WIDTH[e.cls] / 2 + 2.6;
      const side = rnd() < 0.5 ? -1 : 1;
      for (let d = 6; d < len - 4; d += 24) {
        if (rnd() < 0.3) continue;
        const cx = a.x + ((bn.x - a.x) * d) / len + nx * off * side;
        const cy = a.y + ((bn.y - a.y) * d) / len + ny * off * side;
        const r = 2.6 + rnd() * 1.6;
        const ring: LngLat[] = [];
        for (let i = 0; i < 7; i++) { const t = (i / 7) * Math.PI * 2; ring.push(latlng(cx + Math.cos(t) * r, cy + Math.sin(t) * r)); }
        features.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { kind: 'tree', ht: 3.6 + rnd() * 2.6, col: [TREE_A, TREE_B, TREE_C][Math.floor(rnd() * 3)] } });
        street++;
      }
    }

    return {
      version: 8,
      light: { anchor: 'viewport', color: '#ffffff', intensity: 0.38, position: [1.15, 200, 55] },
      sources: {
        // maxzoom 17: la pirámide de geojson-vt se construye entera hasta este nivel (4x de tiles por nivel
        // y 22k features x N niveles = la mayor parte del arranque). El zoom de cámara llega a ~19 a pie y
        // MapLibre sobre-zoomea el último nivel sin pérdida visible en extrusiones de color plano.
        city: { type: 'geojson', maxzoom: 17, data: { type: 'FeatureCollection', features } as never },
        dyn: { type: 'geojson', maxzoom: 17, data: { type: 'FeatureCollection', features: [] } },
        // Ventanas y detalles de azotea: solo alrededor del jugador (ver updateDetail).
        detail: { type: 'geojson', maxzoom: 18, tolerance: 0, buffer: 32, data: { type: 'FeatureCollection', features: [] } },
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': WATER } },
        { id: 'ground', type: 'fill', source: 'city', filter: ['==', ['get', 'kind'], 'ground'], paint: { 'fill-color': GRASS } },
        { id: 'water', type: 'fill', source: 'city', filter: ['==', ['get', 'kind'], 'water'], paint: { 'fill-color': WATER } },
        { id: 'green', type: 'fill', source: 'city', filter: ['==', ['get', 'kind'], 'green'], paint: { 'fill-color': PARK } },
        {
          id: 'road-casing', type: 'line', source: 'city', filter: ['==', ['get', 'kind'], 'road'],
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': SIDEWALK, 'line-width': zoomWidth('wc') },
        },
        {
          id: 'road', type: 'line', source: 'city', filter: ['==', ['get', 'kind'], 'road'],
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': ASPHALT, 'line-width': zoomWidth('w') },
        },
        {
          id: 'motorway', type: 'line', source: 'city', filter: ['==', ['get', 'kind'], 'motorway'],
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#d9c48a', 'line-width': zoomWidth('wc') },
        },
        {
          id: 'rail', type: 'line', source: 'city', filter: ['==', ['get', 'kind'], 'rail'],
          layout: { 'line-cap': 'round' },
          paint: { 'line-color': '#8a8578', 'line-width': zoomWidth('wc'), 'line-dasharray': [0.9, 0.8] },
        },
        {
          id: 'coast', type: 'line', source: 'city', filter: ['==', ['get', 'kind'], 'coast'],
          layout: { 'line-cap': 'round' },
          paint: { 'line-color': WATER, 'line-width': zoomWidth('wc') },
        },
        {
          id: 'bwalls', type: 'fill-extrusion', source: 'city', filter: ['==', ['get', 'kind'], 'building'],
          paint: {
            'fill-extrusion-color': ['get', 'wall'],
            'fill-extrusion-height': ['get', 'wallTop'],
            'fill-extrusion-base': 0,
            'fill-extrusion-opacity': 1,
            'fill-extrusion-vertical-gradient': true,
          },
        },
        {
          id: 'broofs', type: 'fill-extrusion', source: 'city', filter: ['==', ['get', 'kind'], 'building'],
          paint: {
            'fill-extrusion-color': ['get', 'roof'],
            'fill-extrusion-height': ['get', 'top'],
            'fill-extrusion-base': ['get', 'wallTop'],
            'fill-extrusion-opacity': 1,
            'fill-extrusion-vertical-gradient': false,
          },
        },
        {
          id: 'detail', type: 'fill-extrusion', source: 'detail',
          paint: {
            'fill-extrusion-color': ['get', 'col'],
            'fill-extrusion-height': ['get', 'top'],
            'fill-extrusion-base': ['get', 'base'],
            'fill-extrusion-opacity': 1,
            'fill-extrusion-vertical-gradient': true,
          },
        },
        {
          id: 'trees', type: 'fill-extrusion', source: 'city', filter: ['==', ['get', 'kind'], 'tree'],
          paint: {
            'fill-extrusion-color': ['get', 'col'],
            'fill-extrusion-height': ['get', 'ht'],
            'fill-extrusion-base': 0,
            'fill-extrusion-opacity': 1,
            'fill-extrusion-vertical-gradient': true,
          },
        },
        {
          id: 'wrings', type: 'circle', source: 'dyn', filter: ['match', ['get', 'kind'], ['ring'], true, ['pool'], true, false],
          paint: {
            'circle-radius': ['get', 'r'],
            'circle-color': ['get', 'c'],
            'circle-opacity': ['get', 'op'],
            'circle-stroke-width': ['coalesce', ['get', 'sw'], 0],
            'circle-stroke-color': ['coalesce', ['get', 'sc'], '#000000'],
            'circle-pitch-alignment': 'map',
          },
        },
        {
          id: 'wfire', type: 'circle', source: 'dyn', filter: ['==', ['get', 'kind'], 'fire'],
          paint: { 'circle-radius': ['get', 'r'], 'circle-color': ['get', 'c'], 'circle-opacity': ['get', 'op'], 'circle-pitch-alignment': 'map' },
        },
      ],
    };
  }
}

const textureKey2 = (body: string, pose: string): string => `p_${body}_${pose}`;
