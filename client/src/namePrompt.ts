import { parseStoredCode } from './screens/onboarding';

/** What the first screen returns: a name to register a new player, or a login code typed by hand. */
export type LoginChoice = { kind: 'name'; name: string } | { kind: 'code'; code: string };

/**
 * Shows the HTML name overlay. Enter on the name resolves with the trimmed name (empty = let the
 * server pick a default); "Tengo un código" swaps to a code field so a returning player can log in
 * from any browser. Key events stop at the inputs so the game's key capture never sees them.
 */
export function askLogin(): Promise<LoginChoice> {
  const box = document.getElementById('nameprompt');
  const form = document.getElementById('nameform') as HTMLFormElement | null;
  const input = document.getElementById('nameinput') as HTMLInputElement | null;
  if (!box || !form || !input) return Promise.resolve({ kind: 'name', name: '' });
  return new Promise((resolve) => {
    const stop = (e: Event): void => e.stopPropagation();
    const code = document.createElement('input');
    Object.assign(code, { id: 'codeinput', type: 'text', placeholder: 'Tu código', ariaLabel: 'Tu código', spellcheck: false, autocomplete: 'off', hidden: true });
    const toggle = document.createElement('button');
    Object.assign(toggle, { type: 'button', id: 'havecode', textContent: 'Tengo un código' });
    const go = document.createElement('button');
    Object.assign(go, { type: 'submit', id: 'namego', textContent: 'Entrar' });
    const msg = document.createElement('p');
    Object.assign(msg, { id: 'codemsg', className: 'err' });
    form.querySelector('#codeinput')?.remove();
    form.querySelector('#havecode')?.remove();
    form.querySelector('#codemsg')?.remove();
    form.querySelector('#namego')?.remove();
    form.append(code, go, msg, toggle);
    for (const i of [input, code]) { i.addEventListener('keydown', stop); i.addEventListener('keyup', stop); }
    let mode: 'name' | 'code' = 'name';
    const setMode = (m: 'name' | 'code'): void => {
      mode = m;
      input.hidden = m === 'code';
      code.hidden = m === 'name';
      msg.textContent = '';
      toggle.textContent = m === 'name' ? 'Tengo un código' : 'Soy nuevo';
      (m === 'name' ? input : code).focus();
    };
    toggle.onclick = () => setMode(mode === 'name' ? 'code' : 'name');
    box.hidden = false;
    input.hidden = false;
    input.focus();
    const onSubmit = (e: Event): void => {
      e.preventDefault();
      if (mode === 'code') {
        const c = parseStoredCode(code.value);
        if (!c) { msg.textContent = 'Ese código no tiene el formato correcto'; return; }
        code.value = '';
        done({ kind: 'code', code: c });
        return;
      }
      done({ kind: 'name', name: input.value.trim() });
    };
    const done = (r: LoginChoice): void => {
      form.removeEventListener('submit', onSubmit);
      box.hidden = true;
      input.blur();
      code.blur();
      resolve(r);
    };
    form.addEventListener('submit', onSubmit);
  });
}
