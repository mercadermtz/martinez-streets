import Phaser from 'phaser';
import { DELIVERY_RADIUS, type GameEvent, type MapData } from '@mg/shared';
import { PX_PER_M } from '../render/mapLayer';
import { edgeArrow, formatClock } from '../hudMath';
import { attackBars, attackCallout, awayLines, bankLine, blockHeadline, blockHere, canTake, crewBoard, ownerDisplay, shouldShowAway, takeRefusedText } from '../turfHud';
import { KillFeed, killFeedLine, respawnSeconds } from '../combatMath';
import { CalloutQueue, KillStreak, isSteal, wasRobbed } from '../calloutsMath';
import { FLOAT_GREEN, FLOAT_YELLOW } from '../render/callouts';
import { Minimap, type MinimapOther } from '../render/minimap';
import { TurfMap } from '../render/turfMap';
import { CrewPanel } from '../screens/crewPanel';
import { ShopPanel } from '../screens/shopPanel';
import { setInputBlocked } from '../input';
import { blockStyle, buyErrorText, diffOwners, nextPanel, panelKey, styleKey, type PanelState } from '../turfUi';
import type { CityState } from '../net';
import type { CityScene } from './CityScene';

const YELLOW = 0xf2b705;
const RED = 0xe63946;
const YELLOW_CSS = '#f2b705';
const RED_CSS = '#e63946';
const BAR_H = 36;
const ARROW_MARGIN = 34;
const TOAST_MS = 3500;
const REMOVED_DROP_KEEP_MS = 3000;

const FONT = 'sans-serif';
const AWAY_SHOWN_KEY = 'mg.awayShown';
const BAR_W = 280;
interface Toast { text: Phaser.GameObjects.Text; until: number }

/**
 * Screen-space overlay on top of the CityScene (online mode only). Reads the mirrored room state
 * every frame; the only thing it consumes from the session is the drained event queue.
 */
export class HudScene extends Phaser.Scene {
  private city!: CityScene;
  private bar!: Phaser.GameObjects.Rectangle;
  private world!: Phaser.GameObjects.Graphics;
  private ui!: Phaser.GameObjects.Graphics;
  private headName!: Phaser.GameObjects.Text;
  private headOwner!: Phaser.GameObjects.Text;
  private takeHint!: Phaser.GameObjects.Text;
  private barLabels: Phaser.GameObjects.Text[] = [];
  private awayPanel!: Phaser.GameObjects.Text;
  private awayOpen = false;
  private awayClose: (() => void) | null = null;
  private stats!: Phaser.GameObjects.Text;
  private board!: Phaser.GameObjects.Text;
  private task!: Phaser.GameObjects.Text;
  private feedText!: Phaser.GameObjects.Text;
  private respawn!: Phaser.GameObjects.Text;
  private feed = new KillFeed();
  private streak = new KillStreak();
  private callouts = new CalloutQueue();
  private callout!: Phaser.GameObjects.Text;
  private lastDrop = { x: 0, y: 0 };
  private labels: Phaser.GameObjects.Text[] = [];
  private toasts: Toast[] = [];
  /** Drops seen in state (position unused so far; this is the retention clock): a removed drop lingers briefly, with its `city.dropFrom` entry, so a late `pickedUp` can still be matched. */
  private dropPos = new Map<string, { x: number; y: number; gone: number }>();
  private minimap?: Minimap;
  private mmOthers: MinimapOther[] = [];
  private mmTarget = { x: 0, y: 0 };
  private vig!: Phaser.GameObjects.Graphics;
  private vigUntil = 0;
  private vigStrong = false;
  private markUntil = 0;
  private markX = 0;
  private markY = 0;
  private panel: PanelState = { panel: null, notice: null };
  private turfMap?: TurfMap;
  private crewPanel!: CrewPanel;
  private shopPanel!: ShopPanel;
  private mapCache = new Map<number, string>();
  private miniCache = new Map<number, string>();
  private lastSync = -1e9;
  private lastShop = -1e9;
  private lastCrewReq = -1e9;
  private inOwnTurf = false;
  private active = false;

  constructor() {
    super('hud');
  }

  init(data: { city: CityScene }): void {
    this.city = data.city;
  }

  create(): void {
    const t = (size: number, color = '#ffffff', bold = false): Phaser.GameObjects.Text =>
      this.add.text(0, 0, '', { fontFamily: FONT, fontSize: `${size}px`, color, fontStyle: bold ? 'bold' : 'normal' }).setDepth(20);
    this.world = this.add.graphics().setDepth(5);
    this.ui = this.add.graphics().setDepth(10);
    this.vig = this.add.graphics().setDepth(18);
    this.bar = this.add.rectangle(0, 0, 10, BAR_H, 0x1b1a17, 0.78).setOrigin(0, 0).setDepth(15);
    this.headName = t(17, '#ffffff', true);
    this.headOwner = t(17, '#ffffff', true);
    this.stats = t(16);
    this.board = t(14).setOrigin(1, 0).setAlign('right').setBackgroundColor('rgba(27,26,23,0.65)').setPadding(8, 5, 8, 5);
    this.task = t(17, YELLOW_CSS, true).setOrigin(0.5, 0).setBackgroundColor('rgba(27,26,23,0.75)').setPadding(10, 5, 10, 5);
    this.takeHint = t(22, YELLOW_CSS, true).setOrigin(0.5).setBackgroundColor('rgba(27,26,23,0.75)').setPadding(12, 6, 12, 6).setVisible(false);
    for (let i = 0; i < 3; i++) this.barLabels.push(t(14, '#ffffff', true).setOrigin(0.5, 1).setDepth(21).setShadow(0, 2, '#000000', 4, false, true).setVisible(false));
    this.awayPanel = t(20).setOrigin(0.5).setAlign('center').setLineSpacing(6).setBackgroundColor('rgba(27,26,23,0.88)').setPadding(18, 14, 18, 14).setDepth(26).setVisible(false);
    this.feedText = t(15).setOrigin(1, 0).setAlign('right').setBackgroundColor('rgba(27,26,23,0.65)').setPadding(8, 4, 8, 4).setVisible(false);
    this.respawn = t(40, '#ffffff', true).setOrigin(0.5).setShadow(0, 2, '#000000', 6, false, true).setVisible(false);
    this.callout = t(52, '#ffffff', true).setOrigin(0.5).setDepth(24).setShadow(0, 3, '#000000', 8, false, true).setVisible(false);
    this.crewPanel = new CrewPanel({
      onLeave: () => { this.city.session?.room.send('crew:leave'); this.setPanel({ panel: null, notice: null }); },
      onClose: () => this.setPanel({ panel: null, notice: null }),
    });
    this.shopPanel = new ShopPanel({
      onBuy: (item, blockId) => this.city.session?.room.send('buy', blockId === undefined ? { item } : { item, blockId }),
      onClose: () => this.setPanel({ panel: null, notice: null }),
    });
    this.city.onCrewInfo = (m) => this.crewPanel.setInfo(m);
    this.city.onBuyReply = (r) => this.shopPanel.notify(r.ok ? 'Comprado' : buyErrorText(r.error), r.ok);
    window.addEventListener('keydown', this.onKey);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      window.removeEventListener('keydown', this.onKey);
      setInputBlocked('panel', false);
    });
    if (new URLSearchParams(location.search).get('debug') === '1') {
      /** `window.__hud.dump()`: every visible HUD text, for manual/automated checks. */
      (window as unknown as { __hud: unknown }).__hud = {
        dump: () => this.children.list
          .filter((o): o is Phaser.GameObjects.Text => o instanceof Phaser.GameObjects.Text && o.visible && o.text !== '')
          .map((o) => o.text),
        callout: () => this.callouts.current(this.time.now),
        panel: () => this.panel.panel,
        floating: () => this.city.floatingActive(),
        /** Hit feedback timers: vignette (own damage) and white X (own shot landed) are showing when `*Until > now`. */
        feedback: () => ({ now: this.time.now, vigUntil: this.vigUntil, markUntil: this.markUntil }),
      };
    }
  }

  private label(i: number, color: string): Phaser.GameObjects.Text {
    let l = this.labels[i];
    if (!l) {
      l = this.add.text(0, 0, '', { fontFamily: FONT, fontSize: '13px', fontStyle: 'bold', color }).setDepth(12).setOrigin(0.5);
      this.labels[i] = l;
    }
    // setColor re-rasterizes the text every call; only touch it on change.
    if (l.style.color !== color) l.setColor(color);
    return l.setVisible(true);
  }

  private toast(msg: string, color: string, now: number): void {
    const text = this.add
      .text(0, 0, msg, { fontFamily: FONT, fontSize: '24px', fontStyle: 'bold', color })
      .setOrigin(0.5).setDepth(25).setShadow(0, 2, '#000000', 4, false, true);
    this.toasts.push({ text, until: now + TOAST_MS });
  }

  update(): void {
    const net = this.city.session;
    const w = this.scale.width;
    const h = this.scale.height;
    const now = this.time.now;
    this.world.clear();
    this.ui.clear();
    this.vig.clear();
    this.awayPanel.setVisible(this.awayOpen).setPosition(this.scale.width / 2, this.scale.height * 0.4);
    const show = (on: boolean): void => {
      for (const o of [this.bar, this.headName, this.headOwner, this.stats, this.board, this.task]) o.setVisible(on);
    };
    if (!net || !net.ready || net.closed || net.reconnecting) {
      show(false);
      this.minimap?.setVisible(false);
      for (const l of this.labels) l.setVisible(false);
      this.feedText.setVisible(false);
      this.respawn.setVisible(false);
      this.callout.setVisible(false);
      this.takeHint.setVisible(false);
      this.awayPanel.setVisible(false);
      for (const l of this.barLabels) l.setVisible(false);
      return;
    }
    const s = net.room.state;
    const me = s.players.get(net.sessionId);
    if (!me) {
      this.minimap?.setVisible(false);
      this.active = false;
      if (this.panel.panel) this.setPanel({ panel: null, notice: null });
      return;
    }
    this.active = true;

    this.consumeEvents(net.drainEvents(), now);
    this.trackDrops(s, now);
    if (me.carrying) { this.lastDrop.x = me.carryDropX; this.lastDrop.y = me.carryDropY; }
    const myCrew = this.city.myCrewId;
    const callout = this.callouts.current(now);
    this.callout.setVisible(callout !== null);
    if (callout !== null) this.callout.setText(callout).setPosition(w / 2, h * 0.3);
    this.maybeOpenAway();

    // --- top bar: block + owner, crew bank + turf, health/ammo ---
    show(true);
    this.bar.setSize(w, BAR_H);
    const blocks = this.city.blocks;
    const here = blockHere(blocks, net.me);
    const hereBlock = here !== null ? this.city.blockOf(here) : undefined;
    const owner = ownerDisplay(here !== null ? s.owners.get(String(here)) : undefined, s.crews);
    const head = blockHeadline(hereBlock ? hereBlock.name : null, owner);
    this.headName.setText(head.owner ? `${head.name} —` : head.name).setPosition(12, 8);
    this.headOwner.setVisible(head.owner !== '').setText(head.owner).setColor(owner?.colour ?? '#ffffff').setPosition(12 + this.headName.width + 6, 8);
    let turf = 0;
    s.owners.forEach((o) => { if (o === myCrew) turf++; });
    const bank = s.crews.get(myCrew)?.bank ?? 0;
    const statsX = this.headOwner.x + (head.owner ? this.headOwner.width : 0) + 24;
    this.stats
      .setText(`${bankLine(bank, turf)}   Vida ${Math.round(me.health)}   Balas ${me.hasPistol ? Math.round(me.ammo) : 0}`)
      .setPosition(statsX, 9);

    // --- scoreboard: crews by turf count ---
    const rows = crewBoard(s.owners, s.crews, myCrew);
    this.board
      .setText(rows.length === 0 ? 'Sin bandas' : rows.map((r, i) => `${i + 1}. ${r.mine ? `${r.name} (vos)` : r.dormant ? `${r.name} (inactiva)` : r.name}  ${r.count}`).join('\n'))
      .setPosition(w - 6, BAR_H + 6);

    // --- kill feed (below the scoreboard) + respawn overlay ---
    const feedLines = this.feed.lines(now);
    this.feedText.setVisible(feedLines.length > 0);
    if (feedLines.length > 0) this.feedText.setText(feedLines.join('\n')).setPosition(w - 6, BAR_H + 6 + this.board.height + 8);
    const dead = !me.alive;
    this.respawn.setVisible(dead);
    if (dead) this.respawn.setText(`Reaparecés en ${respawnSeconds(me.respawnT)}`).setPosition(w / 2, h * 0.45);

    // --- attack bars (my crew attacking, or being attacked) + the T hint ---
    const bars = attackBars(s.attacks, myCrew, (id) => this.city.blockName(id));
    bars.forEach((b, i) => {
      const x = w / 2 - BAR_W / 2;
      const y = BAR_H + 74 + i * 30;
      const col = b.role === 'attacking' ? YELLOW : RED;
      this.ui.fillStyle(0x1b1a17, 0.8).fillRect(x - 2, y - 2, BAR_W + 4, 14 + 4);
      this.ui.fillStyle(col, 1).fillRect(x, y, BAR_W * b.fraction, 14);
      const lab = this.barLabels[i];
      if (lab) lab.setVisible(true).setText(`${b.role === 'attacking' ? 'Tomando' : 'Defendiendo'} ${b.name}`).setPosition(w / 2, y - 4);
    });
    for (let i = bars.length; i < this.barLabels.length; i++) this.barLabels[i]?.setVisible(false);
    let crewAttacking = false;
    s.attacks.forEach((a) => { if (a.attackerCrew === myCrew) crewAttacking = true; });
    const takeable = canTake({
      blockId: here, owners: s.owners, attacks: { has: (id) => s.attacks.has(String(id)) }, myCrew,
      neighbours: hereBlock?.neighbours ?? [], alive: me.alive, crewAttacking,
    });
    this.takeHint.setVisible(takeable).setText('Tomar (T)').setPosition(w / 2, h * 0.8);

    // --- task line ---
    this.task.setVisible(false);
    {
      if (me.carrying) {
        const left = me.carryDeadline - s.time;
        this.task.setText(`Entregá en ${me.carryDropName || 'el punto marcado'} · ${formatClock(left)}`);
        this.task.setPosition(w / 2, BAR_H + 6).setVisible(true);
      } else if (me.hasOffer) {
        this.task.setText(`Retirá en ${me.offerPickupName || 'el punto marcado'} → ${me.offerDropName || 'destino'} · $${Math.round(me.offerPayout)}`);
        this.task.setPosition(w / 2, BAR_H + 6).setVisible(true);
      }
    }

    // --- markers + arrows ---
    let li = 0;
    if (me.alive) {
      const z = this.city.zoomScale();
      // Proyección mundo -> pantalla del render activo (2D cámara de Phaser, 3D MapLibre).
      const screen = (x: number, y: number): { x: number; y: number } => this.city.screenOf(x, y);
      const px = net.me.x;
      const py = net.me.y;
      const ringR = DELIVERY_RADIUS * PX_PER_M * z;
      const arrow = (tx: number, ty: number, color: number, css: string, extra: string): void => {
        const p = screen(tx, ty);
        const a = edgeArrow(p.x - w / 2, p.y - h / 2, w, h, ARROW_MARGIN);
        if (!a) return;
        this.drawArrow(a.x, a.y, a.angle, color);
        const d = Math.round(Math.hypot(tx - px, ty - py));
        const lab = this.label(li++, css).setText(`${extra}${d} m`);
        // Pull the label towards the screen centre so it stays inside the viewport.
        lab.setPosition(a.x - Math.cos(a.angle) * 26, a.y - Math.sin(a.angle) * 22);
      };

      // Own target (yellow).
      if (me.carrying) {
        const p = screen(me.carryDropX, me.carryDropY);
        this.ring(p.x, p.y, ringR, YELLOW);
        arrow(me.carryDropX, me.carryDropY, YELLOW, YELLOW_CSS, '');
      } else if (me.hasOffer) {
        const p = screen(me.offerPickupX, me.offerPickupY);
        this.world.fillStyle(YELLOW, 0.9).fillCircle(p.x, p.y, ringR);
        this.world.lineStyle(2, 0x8a6a00, 1).strokeCircle(p.x, p.y, ringR);
        arrow(me.offerPickupX, me.offerPickupY, YELLOW, YELLOW_CSS, '');
      }
      // Other couriers carrying a package (red): arrow to them + their dropoff ring.
      s.players.forEach((p) => {
        if (p.id === me.id || !p.carrying || !p.alive) return;
        const pr = screen(p.carryDropX, p.carryDropY);
        this.ring(pr.x, pr.y, ringR, RED);
        arrow(p.x, p.y, RED, RED_CSS, `${p.name} · `);
      });
      // Packages on the ground.
      s.drops.forEach((d) => {
        const half = Math.max(3, 1.2 * PX_PER_M * z);
        const p = screen(d.x, d.y);
        this.world.fillStyle(RED, 1).fillRect(p.x - half, p.y - half, half * 2, half * 2);
        this.world.lineStyle(2, 0x7a1d25, 1).strokeRect(p.x - half, p.y - half, half * 2, half * 2);
      });
    }
    for (let i = li; i < this.labels.length; i++) this.labels[i]?.setVisible(false);

    // --- minimap  ---
    if (!this.minimap) {
      const data = this.cache.json.get('map') as MapData | undefined;
      if (data) this.minimap = new Minimap(this, data);
    }
    if (this.minimap) {
      this.minimap.setVisible(true);
      {
        const others = this.mmOthers;
        let n = 0;
        for (const p of s.players.values()) {
          if (p.id === me.id || !p.alive) continue;
          const o = (others[n++] ??= { x: 0, y: 0, carrying: false, dropX: 0, dropY: 0 });
          o.x = p.x; o.y = p.y; o.carrying = p.carrying; o.dropX = p.carryDropX; o.dropY = p.carryDropY;
        }
        others.length = n;
        const tg = this.mmTarget;
        let target: typeof tg | null = null;
        if (me.alive && me.carrying) { tg.x = me.carryDropX; tg.y = me.carryDropY; target = tg; }
        else if (me.alive && me.hasOffer) { tg.x = me.offerPickupX; tg.y = me.offerPickupY; target = tg; }
        this.minimap.update(net.me, target, others);
      }
    }

    this.updateTurf(s, me, here, myCrew, net.me, now);

    // --- hit feedback: red edge vignette (own damage), white X (own shot landed) ---
    if (now < this.vigUntil) {
      const a = (this.vigStrong ? 0.55 : 0.32) * ((this.vigUntil - now) / 200);
      const t = Math.min(w, h) * 0.12;
      const g = this.vig;
      g.fillGradientStyle(RED, RED, RED, RED, a, a, 0, 0).fillRect(0, 0, w, t);
      g.fillGradientStyle(RED, RED, RED, RED, 0, 0, a, a).fillRect(0, h - t, w, t);
      g.fillGradientStyle(RED, RED, RED, RED, a, 0, a, 0).fillRect(0, 0, t, h);
      g.fillGradientStyle(RED, RED, RED, RED, 0, a, 0, a).fillRect(w - t, 0, t, h);
    }
    if (now < this.markUntil) {
      const c = this.vig;
      c.lineStyle(3, 0xffffff, 1);
      c.lineBetween(this.markX - 8, this.markY - 8, this.markX + 8, this.markY + 8);
      c.lineBetween(this.markX - 8, this.markY + 8, this.markX + 8, this.markY - 8);
    }

    // --- toasts ---
    this.toasts = this.toasts.filter((t) => {
      if (now < t.until) return true;
      t.text.destroy();
      return false;
    });
    this.toasts.forEach((t, i) => t.text.setPosition(w / 2, h * 0.38 + i * 34).setAlpha(Math.min(1, (t.until - now) / 500)));
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    const key = panelKey(e);
    if (!key) return;
    if (!this.active) return;
    if (document.getElementById('onboard')?.hidden === false) return;
    if (key === 'Tab') e.preventDefault(); // no browser focus change
    if (e.repeat) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if ((tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') && key !== 'Escape' && key !== 'Tab') return;
    this.setPanel(nextPanel(this.panel, { key, inOwnTurf: this.inOwnTurf }));
  };

  /** Applies a panel state: shows/hides the map and the DOM panels, blocks game input while one is open. */
  private setPanel(next: PanelState): void {
    const prev = this.panel.panel;
    this.panel = { panel: next.panel, notice: null };
    if (next.notice) this.toast(next.notice, '#ffffff', this.time.now);
    if (next.panel === prev) return;
    this.turfMap?.setOpen(next.panel === 'map');
    if (prev === 'crew') this.crewPanel.close();
    if (prev === 'shop') this.shopPanel.close();
    if (next.panel === 'crew') { this.crewPanel.open(); this.requestCrewInfo(this.time.now); }
    if (next.panel === 'shop') { this.shopPanel.open(); this.lastShop = -1e9; }
    setInputBlocked('panel', next.panel !== null);
  }

  private requestCrewInfo(now: number): void {
    this.lastCrewReq = now;
    this.city.session?.room.send('crew:info');
  }

  /** Turf map + minimap tint (repainted only for changed blocks), the panels' live data and the shop's turf rule. */
  private updateTurf(s: CityState, me: { alive: boolean; armor: boolean }, here: number | null, myCrew: string, pos: { x: number; y: number; angle: number }, now: number): void {
    const blocks = this.city.blocks;
    this.inOwnTurf = myCrew !== '' && me.alive && here !== null && s.owners.get(String(here)) === myCrew;
    if (blocks && now - this.lastSync >= 200) {
      this.lastSync = now;
      if (!this.turfMap) {
        const data = this.cache.json.get('map') as MapData | undefined;
        if (data) this.turfMap = new TurfMap(this, data, blocks);
      }
      const styleOf = (id: number) => blockStyle(s.owners.get(String(id)), s.crews, myCrew);
      const keyOf = (o: string): string => styleKey(blockStyle(o, s.crews, myCrew));
      if (this.turfMap) this.turfMap.repaint(diffOwners(this.mapCache, s.owners, keyOf), styleOf);
      if (this.minimap) this.minimap.tintBlocks(blocks, diffOwners(this.miniCache, s.owners, keyOf), styleOf);
    }
    if (myCrew === '') {
      if (this.panel.panel) this.setPanel({ panel: null, notice: null });
      return;
    }
    const next = nextPanel(this.panel, { key: 'tick', inOwnTurf: this.inOwnTurf });
    if (next !== this.panel) this.setPanel(next);
    switch (this.panel.panel) {
      case 'map':
        if (this.turfMap) {
          const p = this.input.activePointer;
          this.turfMap.frame({
            w: this.scale.width, h: this.scale.height, now, pointer: { x: p.x, y: p.y }, me: pos,
            attacks: Array.from(s.attacks.keys(), Number),
            nameOf: (id) => this.city.blockName(id),
            ownerNameOf: (id) => ownerDisplay(s.owners.get(String(id)), s.crews)?.name ?? null,
          });
        }
        break;
      case 'shop':
        if (now - this.lastShop >= 250) {
          this.lastShop = now;
          const own: { id: number; name: string }[] = [];
          s.owners.forEach((o, k) => { if (o === myCrew) own.push({ id: Number(k), name: this.city.blockName(Number(k)) }); });
          own.sort((a, b) => a.name.localeCompare(b.name));
          this.shopPanel.update({ bank: s.crews.get(myCrew)?.bank ?? 0, armed: me.armor, hereId: here, ownBlocks: own });
        }
        break;
      case 'crew':
        if (now - this.lastCrewReq >= 3000) this.requestCrewInfo(now);
        break;
      default:
        break;
    }
  }

  private closeAway(): void {
    this.awayOpen = false;
    if (!this.awayClose) return;
    window.removeEventListener('keyup', this.awayClose);
    window.removeEventListener('pointerdown', this.awayClose);
    this.awayClose = null;
  }

  /** On the first state after a login: the `Mientras no estabas` panel; any key dismisses it. */
  private maybeOpenAway(): void {
    const away = this.city.away;
    if (!away) return;
    this.city.away = undefined; // decide once per login
    let shown: string | null = null;
    try { shown = sessionStorage.getItem(AWAY_SHOWN_KEY); } catch { /* storage off */ }
    if (!shouldShowAway(away, shown)) return;
    try { sessionStorage.setItem(AWAY_SHOWN_KEY, String(away.since)); } catch { /* storage off */ }
    const lines = awayLines(away, (id) => this.city.blockName(id));
    this.awayPanel.setText(['Mientras no estabas', '', ...lines, '', '(soltá una tecla o hacé click)'].join('\n'));
    // keyup/click, not keydown: a held movement key's repeat must not dismiss it at once.
    this.closeAway(); // clears a previous handler (and awayOpen), so open the panel only after it
    this.awayOpen = true;
    const close = (): void => this.closeAway();
    this.awayClose = close;
    window.addEventListener('keyup', close);
    window.addEventListener('pointerdown', close);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, close);
  }

  private ring(x: number, y: number, r: number, color: number): void {
    this.world.lineStyle(Math.max(3, r * 0.18), color, 1).strokeCircle(x, y, r);
  }

  private drawArrow(x: number, y: number, angle: number, color: number): void {
    const c = Math.cos(angle);
    const sn = Math.sin(angle);
    const pt = (f: number, l: number): [number, number] => [x + c * f - sn * l, y + sn * f + c * l];
    const [ax, ay] = pt(14, 0);
    const [bx, by] = pt(-10, 11);
    const [cx, cy] = pt(-10, -11);
    this.ui.fillStyle(color, 1).fillTriangle(ax, ay, bx, by, cx, cy);
    this.ui.lineStyle(2, 0x1b1a17, 1).strokeTriangle(ax, ay, bx, by, cx, cy);
  }

  private trackDrops(s: { drops: Map<string, { x: number; y: number }> }, now: number): void {
    const seen = new Set<string>();
    s.drops.forEach((d, id) => {
      seen.add(id);
      this.dropPos.set(id, { x: d.x, y: d.y, gone: 0 });
    });
    for (const [id, d] of this.dropPos) {
      if (seen.has(id)) continue;
      if (d.gone === 0) d.gone = now;
      else if (now - d.gone > REMOVED_DROP_KEEP_MS) { this.dropPos.delete(id); this.city.dropFrom.delete(id); }
    }
  }

  private consumeEvents(events: GameEvent[], now: number): void {
    if (events.length === 0) return;
    const net = this.city.session!;
    const me = net.sessionId;
    const log = this.city.eventLog;
    log.push(...events);
    this.city.handleEvents(events);
    if (log.length > 200) log.splice(0, log.length - 200);
    for (const e of events) {
      switch (e.type) {
        case 'hit': {
          if (e.victimId === me) {
            this.vigUntil = now + 200;
            this.vigStrong = (net.room.state.players.get(me)?.health ?? 100) < 30;
          } else if (e.attackerId === me) {
            const p = this.input.activePointer;
            this.markX = p.x; this.markY = p.y; this.markUntil = now + 120;
          }
          break;
        }
        case 'pickedUp':
          if (e.stolen && isSteal(this.city.dropFrom, e, me)) {
            if (e.playerId === me) {
              this.city.floatText('¡Robado!', FLOAT_YELLOW, net.me.x, net.me.y);
            } else if (wasRobbed(this.city.dropFrom, e, me)) {
              this.callouts.push('¡Te robaron!', now);
            }
          }
          break;
        case 'delivered':
          if (e.playerId === me && e.payout > 0) this.city.floatText(`+$${Math.round(e.payout)}`, FLOAT_GREEN, this.lastDrop.x, this.lastDrop.y);
          break;
        case 'expired':
          if (e.playerId === me) this.toast('Se acabó el tiempo del paquete', '#ffffff', now);
          break;
        case 'killed':
          if (e.victimId === me) this.streak.onDeath();
          else if (e.killerId === me) this.callouts.push(this.streak.onKill(now), now);
          this.feed.push(killFeedLine(e, (id) => this.city.session?.room.state.players.get(id)?.name ?? ''), now);
          break;
        case 'attackStarted':
        case 'attackWon': {
          const text = attackCallout(e, this.city.myCrewId, (id) => this.city.blockName(id));
          if (text) this.callouts.push(text, now);
          break;
        }
        case 'takeRefused':
          if (e.playerId === me) this.toast(takeRefusedText(e.reason), '#ffffff', now);
          break;
        default:
          break;
      }
    }
  }
}
