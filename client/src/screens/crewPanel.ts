/** Crew panel (C): name, colour, members with online dots, invite code (copy), bank, turf, raid log, leave. */
import { copyText, el, hidePanel, showPanel } from './panelHost';

export interface CrewInfoMsg {
  name: string;
  colour: string;
  invite: string;
  bank: number;
  turf: number;
  members: { name: string; online: boolean }[];
  raids: string[];
}

export interface CrewPanelHandlers { onLeave(): void; onClose(): void }

export class CrewPanel {
  private info: CrewInfoMsg | null = null;
  private confirming = false;
  private opened = false;

  constructor(private readonly h: CrewPanelHandlers) {}

  get isOpen(): boolean {
    return this.opened;
  }

  open(): void {
    this.opened = true;
    this.confirming = false;
    this.render();
  }

  close(): void {
    this.opened = false;
    hidePanel();
  }

  /** A fresh `crew:info` reply (also re-sent periodically so the online dots stay current). */
  setInfo(info: CrewInfoMsg): void {
    const first = this.info === null;
    this.info = info;
    if (this.opened && (first || !this.confirming)) this.render();
  }

  private render(): void {
    const i = this.info;
    if (!this.opened) return;
    if (!i) {
      showPanel(el('div', { className: 'card' }, el('h2', { textContent: 'Tu banda' }), el('p', { className: 'muted', textContent: 'Cargando…' })), this.h.onClose);
      return;
    }
    const dot = (colour: string): HTMLElement => {
      const d = el('span', { className: 'dot' });
      d.style.background = colour;
      return d;
    };
    const members = el('ul', { id: 'crewmembers' });
    for (const m of i.members) {
      const li = el('li', {}, dot(m.online ? '#43a047' : '#9aa0a6'), m.name, el('span', { className: 'muted', textContent: m.online ? 'en línea' : 'desconectado' }));
      li.dataset.online = String(m.online);
      members.append(li);
    }
    const field = el('input', { id: 'invitefield', readOnly: true, value: i.invite, ariaLabel: 'Código de la banda' });
    const copy = el('button', { type: 'button', id: 'invitecopy', className: 'plain', textContent: 'Copiar' });
    copy.onclick = () => copyText(i.invite, field, () => { copy.textContent = 'Copiado'; });
    const raids = el('ul', { id: 'raidlog' });
    if (i.raids.length === 0) raids.append(el('li', { className: 'muted', textContent: 'Sin ataques todavía' }));
    for (const r of i.raids) raids.append(el('li', { className: 'raid', textContent: r }));
    const leave = el('div', { className: 'row' });
    if (!this.confirming) {
      const b = el('button', { type: 'button', id: 'crewleave', className: 'plain', textContent: 'Salir de la banda' });
      b.onclick = () => { this.confirming = true; this.render(); };
      leave.append(b);
    } else {
      const yes = el('button', { type: 'button', id: 'crewleaveyes', className: 'danger', textContent: 'Sí, salir' });
      yes.onclick = () => { this.confirming = false; this.h.onLeave(); };
      const no = el('button', { type: 'button', id: 'crewleaveno', className: 'plain', textContent: 'Cancelar' });
      no.onclick = () => { this.confirming = false; this.render(); };
      const last = i.members.length <= 1;
      const warn = '¿Seguro? Perdés tu lugar en la banda.' + (last ? ' Sos el último: la banda queda inactiva y su territorio vuelve a las bandas de la calle.' : '') + ' Podés volver a esta banda más tarde.';
      leave.append(el('span', { id: 'crewleavewarn', textContent: warn }), yes, no);
    }
    const close = el('button', { type: 'button', id: 'panelclose', className: 'plain', textContent: 'Cerrar (Esc)' });
    close.onclick = () => this.h.onClose();
    showPanel(el('div', { className: 'card', id: 'crewcard' },
      el('h2', {}, dot(i.colour), i.name),
      el('div', { id: 'crewstats', textContent: `Banco $${Math.round(i.bank)} · ${i.turf} ${i.turf === 1 ? 'manzana' : 'manzanas'}` }),
      el('h3', { textContent: 'Miembros' }), members,
      el('h3', { textContent: 'Código de la banda' }), el('div', { className: 'row' }, field, copy),
      el('h3', { textContent: 'Últimos ataques' }), raids,
      leave, close), this.h.onClose);
  }
}
