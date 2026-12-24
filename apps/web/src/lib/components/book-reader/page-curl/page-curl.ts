/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { logger } from '$lib/data/logger';
import {
  cssMatrix,
  cssPolygon,
  foldAt,
  multiply,
  tiltForHold,
  tiltForMove,
  type Matrix,
  type Point
} from './fold';
import { drawPageBack } from './page-back';

/**
 * The page curl (Settings > Reader > Turning pages, off by default).
 *
 * The browser takes a picture of the screen (a view transition), the reader turns its page
 * as it always does, and the picture is folded away on top. The page arrived at is the real
 * one from the first moment, so nothing has to be swapped in at the end.
 *
 * The curl never decides what a turn is: `turn` is the reader's own page turn. Whatever goes
 * wrong here (no support, a hidden tab, an error) leaves that turn, without the picture.
 *
 * While a finger holds the page the next one is only `peek`ed at: shown, not turned to. The
 * place, the character count and the tracker move when the finger lets go of a turned page.
 */
export type TurnStep = 1 | -1;

export interface PageCurlHost {
  /** The element holding the book's text. */
  text: () => HTMLElement | undefined;
  /** The curl is wanted and may play now. */
  enabled: () => boolean;
  /** Vertical text turns to the right, horizontal text to the left. */
  verticalMode: () => boolean;
  /** How long a whole turn takes (ms). */
  duration: () => number;
  colors: () => { paper: string; ink: string };
  /** Whether that page is in the chapter on the screen (other chapters load first). */
  canPeek: (step: TurnStep) => boolean;
  peek: (step: TurnStep) => void;
  endPeek: () => void;
  turn: (step: TurnStep) => void;
}

interface Curl {
  step: TurnStep;
  /** 0..1 on the way to the new page. */
  progress: number;
  held: boolean;
  tilt: number;
  heldTilt: number;
  /** What the finger decided before the picture was ready. */
  released?: 'turn' | 'back';
  state: 'waiting' | 'peeking' | 'turned' | 'ended';
  transition?: ViewTransition;
  back?: HTMLElement;
  shade?: HTMLElement;
  animations: Map<string, Animation>;
  offset: Point;
  width: number;
  height: number;
  frame: number;
  watchdog?: ReturnType<typeof setTimeout>;
}

const ROOT_CLASS = 'ttu-page-curl';

/** The picture is ready within a few frames; without it the page turns all the same. */
const PICTURE_TIMEOUT_MS = 600;

const SHORTEST_SETTLE_MS = 90;

export function supportsPageCurl() {
  return (
    typeof document !== 'undefined' &&
    typeof document.startViewTransition === 'function' &&
    typeof Element.prototype.animate === 'function'
  );
}

/** Light text on a dark page, or dark text on a light one. */
function isDark(color: string) {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return false;

  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue] = Array.from(context.getImageData(0, 0, 1, 1).data);
  return red * 0.299 + green * 0.587 + blue * 0.114 < 110;
}

export class PageCurl {
  private curl: Curl | undefined;

  /** The page is moving because of this curl, not of a jump or another feature. */
  private moving = false;

  /** The picture failed while a finger held the page: letting go still turns it. */
  private lost: TurnStep | undefined;

  constructor(private host: PageCurlHost) {}

  /** Turns the page as the reader does, with the curl over it when it can be shown. */
  turn(step: TurnStep, y?: number) {
    this.finish();

    if (!this.canCurl(step)) {
      this.host.turn(step);
      return;
    }

    this.start(step, false, y);
  }

  /** A finger takes the page at `y`. False: this page can't be held (another chapter, off). */
  hold(step: TurnStep, y: number) {
    this.finish();
    this.lost = undefined;

    if (!this.canCurl(step)) return false;

    this.start(step, true, y);
    return !!this.curl;
  }

  /** The held page follows: `progress` 0..1, `dy` px down since it was taken. */
  drag(progress: number, dy: number) {
    const { curl } = this;
    if (!curl?.held) return;

    curl.tilt = tiltForMove(curl.heldTilt, dy, curl.height);
    this.show(curl, progress);
  }

  /** The finger lets go: the page goes over, or falls back. */
  release(turn: boolean) {
    const { curl, lost } = this;
    this.lost = undefined;

    if (!curl?.held) {
      if (turn && lost) this.host.turn(lost);
      return;
    }

    curl.held = false;
    curl.released = turn ? 'turn' : 'back';

    if (curl.state === 'waiting') return;

    if (turn) this.commit(curl);
    this.settle(curl, turn ? 1 : 0);
  }

  /** Something else is about to move or measure the page: put everything in order now. */
  interrupt() {
    if (!this.moving) this.finish();
  }

  destroy() {
    this.finish();
  }

  private canCurl(step: TurnStep) {
    return (
      this.host.enabled() &&
      supportsPageCurl() &&
      document.visibilityState === 'visible' &&
      !!this.host.text() &&
      this.host.canPeek(step)
    );
  }

  private move(action: () => void) {
    this.moving = true;
    try {
      action();
    } finally {
      this.moving = false;
    }
  }

  private commit(curl: Curl) {
    if (curl.state === 'turned' || curl.state === 'ended') return;

    const wasPeeking = curl.state === 'peeking';
    curl.state = 'turned';
    this.move(() => {
      if (wasPeeking) this.host.endPeek();
      this.host.turn(curl.step);
    });
  }

  private start(step: TurnStep, held: boolean, y = window.innerHeight * 0.72) {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const tilt = tiltForHold(y, height);
    const curl: Curl = {
      step,
      progress: 0,
      held,
      tilt,
      heldTilt: tilt,
      state: 'waiting',
      animations: new Map(),
      offset: [0, 0],
      width,
      height,
      frame: 0
    };
    const root = document.documentElement;
    this.curl = curl;
    root.classList.add(ROOT_CLASS);

    try {
      curl.transition = document.startViewTransition(() => this.changePage(curl));
    } catch (error) {
      this.fail(curl, error);
      return;
    }

    curl.watchdog = setTimeout(() => this.giveUp(curl), PICTURE_TIMEOUT_MS);
    curl.transition.ready
      .then(() => {
        clearTimeout(curl.watchdog);
        if (curl.state === 'ended') return;

        this.readOffset(curl);
        this.show(curl, curl.progress);

        if (!curl.held) this.settle(curl, curl.released === 'back' ? 0 : 1);
      })
      .catch((error) => this.fail(curl, error));
    // The browser drops the picture by itself when the tab is hidden or the window resized.
    curl.transition.finished.catch(() => undefined).then(() => this.end(curl));
  }

  /** Runs once the browser has its picture of the old page: only now may the page change. */
  private changePage(curl: Curl) {
    if (curl.state !== 'waiting') return;

    document.documentElement.style.setProperty('view-transition-name', 'none');

    // Going on, the page left is the one that turns; going back, the page arrived at.
    if (curl.step === 1) this.drawBack(curl);

    if (curl.held || curl.released === 'back') {
      curl.state = 'peeking';
      this.move(() => this.host.peek(curl.step));
    } else {
      this.commit(curl);
    }

    if (curl.step === -1) this.drawBack(curl);
  }

  private drawBack(curl: Curl) {
    const text = this.host.text();
    if (!text) return;

    try {
      const { paper, ink } = this.host.colors();
      const dark = isDark(paper);
      const back = drawPageBack(text, curl.width, curl.height, {
        paper,
        ink,
        tint: dark ? 'rgba(255,255,255,0.04)' : 'rgba(70,45,10,0.05)',
        verticalMode: this.host.verticalMode()
      });
      back.className = 'ttu-page-curl-back';
      back.style.width = `${curl.width}px`;
      back.style.height = `${curl.height}px`;

      const shade = document.createElement('div');
      shade.className = 'ttu-page-curl-shade';
      shade.style.width = `${Math.hypot(curl.width, curl.height)}px`;

      document.documentElement.classList.toggle('ttu-page-curl-dark', dark);
      document.body.append(back, shade);
      curl.back = back;
      curl.shade = shade;
    } catch (error) {
      logger.warn(`Page curl: ${(error as Error)?.message ?? error}`);
    }
  }

  /** On phones the picture also covers the address bar: how far the page starts below it. */
  private readOffset(curl: Curl) {
    const { transform } = getComputedStyle(
      document.documentElement,
      '::view-transition-group(ttu-page-curl-back)'
    );
    if (!transform || transform === 'none') return;

    const { e, f } = new DOMMatrixReadOnly(transform);
    curl.offset = [e, f];
  }

  private show(curl: Curl, progress: number) {
    curl.progress = Math.max(0, Math.min(1, progress));

    if (curl.state === 'waiting' || curl.state === 'ended' || !curl.back || !curl.shade) return;

    const { width, height, offset } = curl;
    const fold = foldAt(
      curl.step === 1 ? curl.progress : 1 - curl.progress,
      curl.tilt,
      width,
      height,
      !this.host.verticalMode()
    );
    const toScreen: Matrix = [1, 0, 0, 1, offset[0], offset[1]];
    // The shading is a 2 px strip pulled out to the height of the fold.
    const reach = Math.hypot(width, height);

    this.style(curl, 'group(root)', {
      clipPath: cssPolygon(curl.step === 1 ? fold.flat : fold.uncovered, offset)
    });
    this.style(curl, 'group(ttu-page-curl-back)', {
      transform: cssMatrix(multiply(toScreen, fold.over))
    });
    this.style(curl, 'image-pair(ttu-page-curl-back)', { clipPath: cssPolygon(fold.lifted) });
    this.style(curl, 'group(ttu-page-curl-shade)', {
      transform: `${cssMatrix(multiply(toScreen, fold.shade))} translateY(${-reach}px) scaleY(${reach})`
    });
    this.style(curl, 'image-pair(ttu-page-curl-shade)', {
      clipPath: cssPolygon(fold.shaded, [0, reach], 1 / reach)
    });
  }

  /** A paused animation per part: it also keeps the transition open while a finger rests. */
  private style(curl: Curl, part: string, keyframe: Keyframe) {
    const animation = curl.animations.get(part);

    if (animation) {
      (animation.effect as KeyframeEffect).setKeyframes([keyframe, keyframe]);
      return;
    }

    const created = document.documentElement.animate([keyframe, keyframe], {
      duration: 1000,
      fill: 'both',
      pseudoElement: `::view-transition-${part}`
    });
    created.pause();
    curl.animations.set(part, created);
  }

  private settle(curl: Curl, to: 0 | 1) {
    cancelAnimationFrame(curl.frame);

    const from = curl.progress;
    const distance = Math.abs(to - from);
    const duration = Math.max(SHORTEST_SETTLE_MS, this.host.duration() * distance);
    const fromRest = from === 0;
    let startedAt = 0;

    const step = (now: number) => {
      if (curl.state === 'ended') return;

      startedAt = startedAt || now;
      const x = Math.min(1, (now - startedAt) / duration);
      const slowIn = x < 0.5 ? 2 * x * x : 1 - 2 * (1 - x) ** 2;
      const eased = fromRest ? slowIn : 1 - (1 - x) ** 2;

      try {
        this.show(curl, from + (to - from) * eased);
      } catch (error) {
        this.fail(curl, error);
        return;
      }

      if (x < 1) {
        curl.frame = requestAnimationFrame(step);
      } else {
        this.end(curl);
      }
    };
    curl.frame = requestAnimationFrame(step);
  }

  private fail(curl: Curl, error: unknown) {
    if (curl.state !== 'ended') {
      logger.warn(`Page curl: ${(error as Error)?.message ?? error}`);
    }
    this.giveUp(curl);
  }

  private giveUp(curl: Curl) {
    if (curl.held && curl.state !== 'ended') this.lost = curl.step;
    this.end(curl);
  }

  private finish() {
    if (this.curl) this.end(this.curl);
  }

  /** Leaves the page turned, or back where it was, and takes the picture away. */
  private end(curl: Curl) {
    if (curl.state === 'ended') return;

    clearTimeout(curl.watchdog);
    cancelAnimationFrame(curl.frame);

    if (curl.state === 'waiting' && !curl.held && curl.released !== 'back') this.commit(curl);
    if (curl.state === 'peeking') this.move(() => this.host.endPeek());

    curl.state = 'ended';
    // Left alone they would still place the parts of the next page turned.
    curl.animations.forEach((animation) => animation.cancel());
    curl.animations.clear();
    curl.back?.remove();
    curl.shade?.remove();
    if (this.curl === curl) this.curl = undefined;

    const root = document.documentElement;
    root.classList.remove(ROOT_CLASS, 'ttu-page-curl-dark');
    root.style.removeProperty('view-transition-name');
    curl.transition?.skipTransition();
  }
}
