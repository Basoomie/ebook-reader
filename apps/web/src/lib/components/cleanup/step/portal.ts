/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Moves a node to the end of <body>: a panel opened from inside a panel is placed by the window.
 *
 * The node becomes its own layer at 49: above the app's header (40) and the notices (45), under
 * the dialog layer (50, `.c-modal-layer`). A confirmation opened from a panel is drawn by the
 * layout earlier in the page at 50, so without this the panel (also 50, later in the page) would
 * cover it. Panels stack among themselves in the order they open (each is added last).
 */
export function portal(node: HTMLElement) {
  node.style.position = 'relative';
  node.style.zIndex = '49';
  document.body.appendChild(node);
  return {
    destroy() {
      node.remove();
    }
  };
}
