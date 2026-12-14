/** Shop panel (B, inside your own turf): the 3 items with prices; defender asks which own block. */
import { el, hidePanel, showPanel } from './panelHost';
import { shopItems, type ShopItem } from '../turfUi';

export interface ShopView {
  bank: number;
  armed: boolean;
  /** Block the player stands in (default defender target), or null. */
  hereId: number | null;
  ownBlocks: { id: number; name: string }[];
}
export interface ShopHandlers { onBuy(item: ShopItem, blockId?: number): void; onClose(): void }

export class ShopPanel {
  private opened = false;
  private view: ShopView | null = null;
  private sig = '';
  private target: number | null = null;
  private msg: HTMLElement = el('p', { id: 'shopmsg' });

  constructor(private readonly h: ShopHandlers) {}

  get isOpen(): boolean {
    return this.opened;
  }

  open(): void {
    this.opened = true;
    this.sig = '';
    this.target = null;
    this.msg = el('p', { id: 'shopmsg' });
    this.render();
  }

  close(): void {
    this.opened = false;
    hidePanel();
  }

  /** Called every so often with the live bank/vest/blocks; only rebuilds the DOM when something shown changed. */
  update(v: ShopView): void {
    this.view = v;
    if (!this.opened) return;
    const sig = JSON.stringify([Math.round(v.bank), v.armed, v.hereId, v.ownBlocks.map((b) => b.id)]);
    if (sig === this.sig) return;
    this.render();
  }

  /** The server's answer to a buy: `ok` text in green, an error in red. */
  notify(text: string, ok: boolean): void {
    this.msg.className = ok ? 'ok' : 'err';
    this.msg.textContent = text;
  }

  private render(): void {
    const v = this.view;
    if (!this.opened || !v) return;
    this.sig = JSON.stringify([Math.round(v.bank), v.armed, v.hereId, v.ownBlocks.map((b) => b.id)]);
    if (this.target === null || !v.ownBlocks.some((b) => b.id === this.target)) this.target = v.hereId ?? v.ownBlocks[0]?.id ?? null;
    const card = el('div', { className: 'card', id: 'shopcard' },
      el('h2', { textContent: 'Tienda (B)' }),
      el('div', { id: 'shopbank', textContent: `Banco $${Math.round(v.bank)}` }));
    for (const row of shopItems({ bank: v.bank, armed: v.armed })) {
      const buy = el('button', { type: 'button', textContent: 'Comprar', disabled: !row.enabled });
      buy.dataset.item = row.item;
      const item = el('div', { className: 'item' },
        el('div', { className: 'top' }, el('span', { textContent: row.label }), el('span', { textContent: `$${row.price}` })),
        el('div', { className: 'muted', textContent: row.desc }));
      let sel: HTMLSelectElement | null = null;
      if (row.item === 'defender') {
        sel = el('select', { id: 'defblock', ariaLabel: 'Manzana a defender' });
        for (const b of v.ownBlocks) {
          const o = el('option', { value: String(b.id), textContent: b.id === v.hereId ? `${b.name} (acá)` : b.name });
          o.selected = b.id === this.target;
          sel.append(o);
        }
        sel.onchange = () => { this.target = Number(sel?.value); };
        item.append(sel);
      }
      if (row.note && !row.enabled) item.append(el('div', { className: 'err', textContent: row.note }));
      buy.onclick = () => {
        if (row.item === 'defender') {
          const id = this.target ?? v.hereId;
          if (id === null) return;
          this.h.onBuy('defender', id === v.hereId ? undefined : id);
        } else this.h.onBuy(row.item);
      };
      item.append(buy);
      card.append(item);
    }
    const close = el('button', { type: 'button', id: 'panelclose', className: 'plain', textContent: 'Cerrar (Esc)' });
    close.onclick = () => this.h.onClose();
    card.append(this.msg, close);
    showPanel(card, this.h.onClose);
  }
}
