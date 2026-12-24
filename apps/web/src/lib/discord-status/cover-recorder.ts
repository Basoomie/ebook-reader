/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * TEMPORARY (2026-12-24, remove once read): closing the Boox's case cover doesn't hide the page,
 * so the Discord status stays. This notes what the page does get then: events, late timers, and
 * whether the screen still draws. It goes to the reader's own web server as the query of a small
 * file, so it lands in that container's request log. No titles, text or typed characters.
 */

const STOPS_AT = Date.UTC(2026, 11, 28);
const SEND_MS = 5000;
/** After the last touch: how long quiet lines ("still running") are worth sending. */
const QUIET_MS = 4 * 60_000;
const MAX_LINES = 200;
const LINES_PER_SEND = 25;

export function startCoverRecorder(): () => void {
  if (Date.now() >= STOPS_AT || !matchMedia('(pointer: coarse)').matches) return () => {};
  const visit = Math.random().toString(36).slice(2, 6);
  const lines: string[] = [];
  const stops: (() => void)[] = [];
  let lastTouch = Date.now();
  let lastTick = Date.now();
  let frameAsked = 0;
  let slowestFrame = 0;
  let slowestTick = 0;
  let sending = false;

  const note = (what: string) => {
    lines.push(`${new Date().toISOString().slice(11, 21)}_${what}`);
    if (lines.length > MAX_LINES) lines.shift();
  };
  const listen = (target: EventTarget, names: string[], describe?: (e: Event) => string) => {
    for (const name of names) {
      const heard = (e: Event) => note(name + (describe?.(e) ?? ''));
      target.addEventListener(name, heard, { capture: true, passive: true });
      stops.push(() => target.removeEventListener(name, heard, { capture: true }));
    }
  };
  // Focus moving between the page's own elements isn't the window's.
  for (const name of ['blur', 'focus']) {
    const heard = (e: Event) => e.target === window && note(name);
    window.addEventListener(name, heard);
    stops.push(() => window.removeEventListener(name, heard));
  }
  listen(document, ['visibilitychange'], () => `-${document.visibilityState}`);
  listen(document, ['freeze', 'resume', 'pointercancel', 'touchcancel', 'fullscreenchange']);
  listen(window, ['pagehide', 'pageshow', 'online', 'offline']);
  listen(window, ['resize'], () => `-${innerWidth}x${innerHeight}`);
  // Named keys only (a cover may send one), never a character.
  listen(window, ['keydown'], (e) => {
    const { key } = e as KeyboardEvent;
    return key && key.length > 1 ? `-${key}` : '';
  });
  const touched = () => {
    lastTouch = Date.now();
    note('touch');
  };
  document.addEventListener('pointerdown', touched, { capture: true, passive: true });
  stops.push(() => document.removeEventListener('pointerdown', touched, { capture: true }));

  const send = async () => {
    if (sending || !lines.length) return;
    sending = true;
    const part = lines.slice(0, LINES_PER_SEND);
    try {
      const query = encodeURIComponent(part.join('~'));
      await fetch(`/_app/version.json?cover=${visit}&l=${query}`, {
        cache: 'no-store',
        keepalive: true
      });
      lines.splice(0, part.length);
    } catch {
      // Kept for the next time.
    } finally {
      sending = false;
    }
  };

  const tick = setInterval(() => {
    const now = Date.now();
    slowestTick = Math.max(slowestTick, now - lastTick);
    lastTick = now;
    if (frameAsked) slowestFrame = Math.max(slowestFrame, now - frameAsked);
    else {
      frameAsked = now;
      requestAnimationFrame(() => {
        slowestFrame = Math.max(slowestFrame, Date.now() - frameAsked);
        frameAsked = 0;
      });
    }
  }, 1000);
  const sender = setInterval(() => {
    const now = Date.now();
    if (now - lastTouch < QUIET_MS) {
      note(
        `run-tick${slowestTick}-frame${slowestFrame}-focus${Number(document.hasFocus())}-${document.visibilityState}-net${Number(navigator.onLine)}`
      );
    }
    slowestTick = 0;
    slowestFrame = 0;
    void send();
  }, SEND_MS);
  note(`start-${screen.width}x${screen.height}`);

  return () => {
    clearInterval(tick);
    clearInterval(sender);
    for (const stop of stops) stop();
    note('stop');
    void send();
  };
}
