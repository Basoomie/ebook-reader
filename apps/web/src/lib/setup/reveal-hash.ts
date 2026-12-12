/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Settings › Setup links to the exact place a setting is set (`#setting-<row>`, `#s-<section>`,
 * `#cleanup-set-<part>`, `#keys`). A page whose controls appear only after it loads calls this
 * once they are on screen: the place named in the address is scrolled into view and marked for
 * a moment (`data-setup-target`), and its first control is focused.
 */
export function revealHash(doc: Document = document, hash = doc.location?.hash ?? ''): boolean {
  const id = decodeURIComponent(hash.replace(/^#/, ''));
  if (!id) return false;
  const el = doc.getElementById(id);
  if (!el) return false;
  el.scrollIntoView({ block: 'start', behavior: 'auto' });
  el.setAttribute('data-setup-target', '');
  setTimeout(() => el.removeAttribute('data-setup-target'), 2500);
  const control = el.matches('input, select, textarea, button')
    ? el
    : el.querySelector<HTMLElement>('input:not([type="hidden"]), select, textarea, button');
  control?.focus({ preventScroll: true });
  return true;
}
