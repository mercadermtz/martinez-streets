/** Shared DOM plumbing for the crew and shop panels (`#panel` overlay, same look as the onboarding cards). */

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}

function host(): HTMLElement | null {
  return document.getElementById('panel');
}

/** Shows `card` in the overlay; a click on the dim backdrop (not the card) calls `onBackdrop`. */
export function showPanel(card: HTMLElement, onBackdrop: () => void): void {
  const box = host();
  if (!box) return;
  box.onclick = (e) => {
    if (e.target === box) onBackdrop();
    // A clicked button keeps focus: blur it so a later Enter/Space does not press it again.
    else if (e.target instanceof HTMLButtonElement) e.target.blur();
  };
  box.replaceChildren(card);
  box.hidden = false;
}

export function hidePanel(): void {
  const box = host();
  if (!box) return;
  box.hidden = true;
  box.replaceChildren();
}

export function copyText(text: string, field: HTMLInputElement, done: () => void): void {
  field.select();
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => { document.execCommand('copy'); done(); });
  else { document.execCommand('copy'); done(); }
}
