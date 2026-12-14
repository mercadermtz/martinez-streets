/**
 * Login code + crew onboarding. The pure parts (state machine, error text) are unit-tested in
 * test/onboarding.test.ts; the DOM parts build the overlay (`#onboard`) and resolve with the user's choice.
 */
import { CREW_COLOURS } from '@mg/shared';

/** colyseus close code the server uses for a connection replaced by the same code in another tab. */
export const KICK_CLOSE = 4001;
export const KICK_REASON = 'otra-sesion';
/** ServerError code of a refused login code. */
export const BAD_CODE = 4004;
/** ServerError code of a refused registration (too many new players from one connection). */
export const REGISTER_LIMIT = 4029;

export const PLAYER_KEY = 'mg.player';
/** A refused or displaced login code is kept here, never deleted (the player may need it again). */
export const PREV_KEY = 'mg.player.prev';
const CODE_SEEN_KEY = 'mg.codeSeen';

export type BootMode = 'login' | 'register';
export type Step = 'code' | 'crew' | 'world';

/** A stored login code is what the server handed out: base64url, 128 bits (22 chars); be lenient on length. */
export function parseStoredCode(raw: string | null | undefined): string | null {
  const t = (raw ?? '').trim();
  return /^[A-Za-z0-9_-]{8,128}$/.test(t) ? t : null;
}

export function bootMode(storedCode: string | null): BootMode {
  return parseStoredCode(storedCode) ? 'login' : 'register';
}

/** After the welcome: show the fresh code (until acknowledged), then the mandatory crew step, then the world. */
export function nextStep(w: { code?: string; crew: unknown }, codeSeen: string | null): Step {
  if (w.code !== undefined && w.code !== codeSeen) return 'code';
  return w.crew ? 'world' : 'crew';
}

export function kickedMessage(closeCode: number, reason?: string): string | null {
  return closeCode === KICK_CLOSE || reason === KICK_REASON ? 'Se abrió el juego en otra pestaña' : null;
}

/** A refused code ('bad-code') or a refused registration ('register-limit') is final; anything else is a plain failure. */
export function joinFailure(err: unknown, hadCode: boolean): 'bad-code' | 'register-limit' | 'fail' {
  const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  if (hadCode && code === BAD_CODE) return 'bad-code';
  if (code === REGISTER_LIMIT) return 'register-limit';
  return 'fail';
}

export const REGISTER_LIMIT_TEXT = 'Demasiados jugadores nuevos desde tu conexión. Probá en unos minutos.';

/** The minimal Storage surface the code helpers use (localStorage in the game, a Map in tests). */
export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

/** `#code=<code>` (alone or among other `&` params of the fragment), or null. */
export function readCodeFragment(hash: string): string | null {
  return parseStoredCode(new URLSearchParams(hash.replace(/^#/, '')).get('code'));
}

/** The fragment without its `code` param ('' when nothing else was in it). */
export function stripCodeFragment(hash: string): string {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  p.delete('code');
  const rest = p.toString();
  return rest ? `#${rest}` : '';
}

/** Makes `code` the stored login code; a different code stored before is kept as mg.player.prev. */
export function adoptCode(kv: KV, code: string): void {
  const old = parseStoredCode(kv.getItem(PLAYER_KEY));
  if (old && old !== code) kv.setItem(PREV_KEY, old);
  kv.setItem(PLAYER_KEY, code);
}

/**
 * The server refused `code`: it stops being the login code but is never deleted; it is kept as
 * mg.player.prev unless an earlier code is already kept there (that one may be the real one).
 */
export function refuseCode(kv: KV, code: string): void {
  if (parseStoredCode(kv.getItem(PLAYER_KEY)) === code) kv.removeItem(PLAYER_KEY);
  if (!parseStoredCode(kv.getItem(PREV_KEY))) kv.setItem(PREV_KEY, code);
}

export function freeColours(crews: { forEach(cb: (c: { colour: string }) => void): void }, extraTaken: readonly string[] = []): string[] {
  const taken = new Set<string>(extraTaken);
  crews.forEach((c) => taken.add(c.colour));
  return CREW_COLOURS.filter((c) => !taken.has(c));
}

export function crewErrorText(e: string): string {
  switch (e) {
    case 'name': return 'Ese nombre no sirve o ya existe';
    case 'colour': return 'Ese color ya está tomado';
    case 'full': return 'Esa banda está llena';
    case 'invite': return 'Código de banda inválido';
    case 'cooldown': return 'Ya creaste una banda hace poco';
    case 'already': return 'Ya estás en una banda';
    case 'timeout': return 'Sin respuesta, probá de nuevo';
    case 'rate': return 'Demasiados intentos, esperá un minuto';
    case 'gone': return 'Esa banda ya no se puede recuperar';
    default: return 'No se pudo, probá de nuevo';
  }
}

/** Resolves with `fallback` when `p` has not settled after `ms` (a lost reply must not leave the form stuck). */
export function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    void p.then((v) => { clearTimeout(t); resolve(v); });
  });
}

export const CREW_REPLY_MS = 8000;

// ---- storage (every access guarded: private mode just disables persistence) ----------------------

export const playerStore = {
  get: (): string | null => { try { return parseStoredCode(localStorage.getItem(PLAYER_KEY)); } catch { return null; } },
  /** Stores the login code (a different earlier one is kept as mg.player.prev). */
  set: (code: string): void => { try { adoptCode(localStorage, code); } catch { /* not persisted */ } },
  /** A refused code: moved to mg.player.prev, never deleted. */
  refuse: (code: string): void => { try { refuseCode(localStorage, code); } catch { /* ignore */ } },
  seen: (): string | null => { try { return localStorage.getItem(CODE_SEEN_KEY); } catch { return null; } },
  markSeen: (code: string): void => { try { localStorage.setItem(CODE_SEEN_KEY, code); } catch { /* ignore */ } },
};

/**
 * Boot, before anything else: a `#code=<code>` link becomes the stored login code (a different one
 * stored before is kept as mg.player.prev) and the fragment is removed from the URL at once, so the
 * code is not left in the address bar or history. Returns true when a code was taken.
 */
export function takeCodeFragment(): boolean {
  try {
    if (!/(^#|&)code=/.test(location.hash)) return false;
    const code = readCodeFragment(location.hash);
    history.replaceState(history.state, '', `${location.pathname}${location.search}${stripCodeFragment(location.hash)}`);
    if (!code) return false;
    playerStore.set(code);
    return true;
  } catch {
    return false;
  }
}

// ---- DOM -----------------------------------------------------------------------------------------

function overlay(): HTMLElement | null {
  return document.getElementById('onboard');
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}

/** Game keys must not reach Phaser while typing. */
function isolate(...inputs: HTMLElement[]): void {
  const stop = (e: Event): void => e.stopPropagation();
  for (const i of inputs) { i.addEventListener('keydown', stop); i.addEventListener('keyup', stop); }
}

function show(content: HTMLElement): void {
  const box = overlay();
  if (!box) return;
  box.replaceChildren(content);
  box.hidden = false;
}

export function hideOnboarding(): void {
  const box = overlay();
  if (box) box.hidden = true;
}

/** `Tu código`: the secret login code with a copy button; resolves when the player continues. */
export function showCode(code: string): Promise<void> {
  return new Promise((resolve) => {
    const field = el('input', { id: 'codefield', readOnly: true, value: code, ariaLabel: 'Tu código' });
    const copy = el('button', { type: 'button', id: 'codecopy', textContent: 'Copiar' });
    const go = el('button', { type: 'button', id: 'codego', textContent: 'Seguir' });
    copy.addEventListener('click', () => {
      field.select();
      const done = (): void => { copy.textContent = 'Copiado'; };
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(code).then(done, () => { document.execCommand('copy'); done(); });
      else { document.execCommand('copy'); done(); }
    });
    go.addEventListener('click', () => { playerStore.markSeen(code); resolve(); });
    isolate(field);
    show(el('div', { className: 'card' },
      el('h2', { textContent: 'Tu código' }),
      el('p', { textContent: 'Es tu llave para volver a entrar. Guardalo: con este código volvés desde cualquier navegador. No se muestra de nuevo.' }),
      el('div', { className: 'row' }, field, copy),
      go));
  });
}

/** `Código no reconocido`: retry the same code, or register a new player (the code stays in mg.player.prev). */
export function showBadCode(): Promise<'retry' | 'new'> {
  return new Promise((resolve) => {
    const retry = el('button', { type: 'button', id: 'badcoderetry', textContent: 'Probar de nuevo' });
    const fresh = el('button', { type: 'button', id: 'badcodenew', textContent: 'Crear jugador nuevo' });
    retry.addEventListener('click', () => { hideOnboarding(); resolve('retry'); }, { once: true });
    fresh.addEventListener('click', () => { hideOnboarding(); resolve('new'); }, { once: true });
    show(el('div', { className: 'card', id: 'badcode' },
      el('h2', { textContent: 'Código no reconocido' }),
      el('p', { textContent: 'El servidor no encontró tu jugador. Tu código quedó guardado en este navegador por si hace falta.' }),
      retry, fresh));
  });
}

export type CrewChoice = { kind: 'create'; name: string; colour: string } | { kind: 'join'; invite: string } | { kind: 'rejoin' };
/** The dormant crew the player was last in (offered as "Volver a <banda>"). */
export interface PrevCrewInfo { id: string; name: string; colour: string }

/**
 * The mandatory crew step: `Crear banda` (name + a free colour) or `Unirse con código`. `submit`
 * sends the choice and resolves with an error key, or null when the server accepted it. `colours`
 * is re-read on every render so a colour a rival just took disappears.
 */
export function showCrewStep(colours: () => string[], submit: (c: CrewChoice) => Promise<string | null>, prev: PrevCrewInfo | null = null): Promise<void> {
  return new Promise((resolve) => {
    let tab: 'create' | 'join' = 'create';
    let back = prev;
    let pick = '';
    const msg = el('p', { className: 'err', id: 'crewmsg' });
    const render = (): void => {
      const free = colours();
      if (!free.includes(pick)) pick = free[0] ?? '';
      const tabs = el('div', { className: 'row' },
        el('button', { type: 'button', id: 'tabcreate', textContent: 'Crear banda', className: tab === 'create' ? 'on' : '' }),
        el('button', { type: 'button', id: 'tabjoin', textContent: 'Unirse con código', className: tab === 'join' ? 'on' : '' }));
      (tabs.children[0] as HTMLElement).onclick = () => { tab = 'create'; msg.textContent = ''; render(); };
      (tabs.children[1] as HTMLElement).onclick = () => { tab = 'join'; msg.textContent = ''; render(); };
      const form = el('form', { autocomplete: 'off' });
      let focus: HTMLInputElement;
      if (tab === 'create') {
        focus = el('input', { id: 'crewname', maxLength: 20, placeholder: 'Nombre de la banda', ariaLabel: 'Nombre de la banda', spellcheck: false });
        const sw = el('div', { className: 'row swatches' });
        for (const c of free) {
          const b = el('button', { type: 'button', className: `sw${c === pick ? ' on' : ''}`, title: c });
          b.dataset.colour = c;
          b.style.background = c;
          b.onclick = () => { pick = c; sw.querySelectorAll('.sw').forEach((x) => x.classList.toggle('on', x === b)); };
          sw.append(b);
        }
        form.append(focus, sw, el('button', { type: 'submit', id: 'crewgo', textContent: 'Crear banda' }));
      } else {
        focus = el('input', { id: 'crewinvite', maxLength: 12, placeholder: 'Código de la banda', ariaLabel: 'Código de la banda', spellcheck: false });
        form.append(focus, el('button', { type: 'submit', id: 'crewgo', textContent: 'Unirse' }));
      }
      isolate(focus);
      let busy = false;
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        if (busy) return;
        busy = true;
        const go = form.querySelector<HTMLButtonElement>('#crewgo');
        if (go) go.disabled = true;
        const choice: CrewChoice = tab === 'create'
          ? { kind: 'create', name: focus.value.trim(), colour: pick }
          : { kind: 'join', invite: focus.value.trim() };
        void submit(choice).then((err) => {
          busy = false;
          if (go) go.disabled = false;
          if (err === null) { hideOnboarding(); resolve(); return; }
          msg.textContent = crewErrorText(err);
          if (err === 'colour') { rejected.push(pick); render(); msg.textContent = crewErrorText(err); }
        });
      });
      const card = el('div', { className: 'card' }, el('h2', { textContent: 'Tu banda' }));
      if (back) {
        const dot = el('span', { className: 'dot' });
        dot.style.cssText = `display:inline-block;width:12px;height:12px;border-radius:50%;margin-right:6px;background:${back.colour}`;
        const rejoin = el('button', { type: 'button', id: 'crewrejoin' }, dot, `Volver a ${back.name}`);
        rejoin.onclick = () => {
          if (busy) return;
          busy = true;
          rejoin.disabled = true;
          void submit({ kind: 'rejoin' }).then((err) => {
            busy = false;
            if (err === null) { hideOnboarding(); resolve(); return; }
            if (err !== 'rate' && err !== 'timeout') back = null; // cannot come back: offer only create/join
            render();
            msg.textContent = crewErrorText(err);
          });
        };
        card.append(rejoin);
      }
      card.append(tabs, form, msg);
      show(card);
      focus.focus();
    };
    const rejected: string[] = [];
    const base = colours;
    colours = () => base().filter((c) => !rejected.includes(c));
    render();
  });
}
