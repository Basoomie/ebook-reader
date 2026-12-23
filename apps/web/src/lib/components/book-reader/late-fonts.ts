/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { reservedFontNames } from '$lib/data/fonts';

/** The parts of `document.fonts` used here (tests bring their own). */
export interface FontSet {
  forEach(callback: (face: FontFace) => void): void;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface LateFontOptions<T> {
  /** Whether the book's text can be drawn with a font of this name. */
  uses: (family: string) => boolean;
  /** Reads what the screen shows now; undefined while nothing is shown. */
  look: () => T | undefined;
  /** A font landed after the page was measured. `shown` is what the screen showed before it. */
  landed: (shown: T | undefined) => void;
}

const nameOf = (face: FontFace) => face.family.replace(/^["']|["']$/g, '');

/** The reader's two fonts, and any font that isn't one of the app's own (a book's). */
export function usesFont(family: string, groupOne: string, groupTwo: string) {
  return family === groupOne || family === groupTwo || !reservedFontNames.has(family);
}

/**
 * Fonts still loading when the page was measured.
 *
 * The reader can't wait for them all before it opens: `document.fonts.check` answers "loaded"
 * for a font that is also installed on the device, while the page's own file of that name is
 * on its way, and a bold file is only asked for once bold text is laid out. When such a font
 * lands, every measured position is the old font's. By then the old layout is gone, so what
 * the screen shows is noted while the font loads (`note`, after every move).
 */
export class LateFonts<T> {
  /** Loading since the page was measured. */
  private readonly loading = new Set<FontFace>();

  /** Drawn with when the page was measured. */
  private readonly measuredWith = new Set<FontFace>();

  private shown: T | undefined;

  /** A font landed: what the screen shows is no longer the measured layout. */
  private stale = false;

  private measuredOnce = false;

  private readonly onEvent = () => this.check();

  constructor(
    private readonly options: LateFontOptions<T>,
    private readonly fonts: FontSet | undefined = typeof document === 'undefined'
      ? undefined
      : document.fonts
  ) {
    // Without the font loading API there is nothing to follow.
    this.fonts?.addEventListener?.('loading', this.onEvent);
    this.fonts?.addEventListener?.('loadingdone', this.onEvent);
  }

  destroy() {
    this.fonts?.removeEventListener?.('loading', this.onEvent);
    this.fonts?.removeEventListener?.('loadingdone', this.onEvent);
    this.loading.clear();
    this.measuredOnce = false;
  }

  /** A font has landed and `landed` is about to be called: the positions are the old font's. */
  get landing() {
    for (const face of this.loading) {
      if (face.status === 'loaded') return true;
    }

    return false;
  }

  /** The positions were just measured. */
  measured() {
    this.loading.clear();
    this.measuredWith.clear();
    this.shown = undefined;
    this.stale = false;
    this.measuredOnce = true;
    this.fonts?.forEach?.((face) => {
      if (face.status === 'loaded') this.measuredWith.add(face);
      else this.follow(face);
    });
  }

  /** The screen shows something else now (moved, or measured). */
  note() {
    if (this.loading.size && !this.stale && !this.landing) {
      this.shown = this.options.look();
    }
  }

  private follow(face: FontFace) {
    if (face.status !== 'loading' || this.loading.has(face) || !this.options.uses(nameOf(face))) {
      return;
    }

    this.loading.add(face);
    const done = () => {
      // Measured again meanwhile: this font was drawn with, or is followed anew.
      if (!this.loading.has(face) || face.status === 'loading') return;
      this.loading.delete(face);
      if (face.status === 'loaded') this.land(face);
    };
    // A file that can't be loaded changes nothing on the page.
    face.loaded.then(done, done);
  }

  private land(face: FontFace) {
    this.measuredWith.add(face);
    this.stale = true;
    this.options.landed(this.shown);
  }

  /** Fonts asked for after the page was measured, also those that landed before the event. */
  private check() {
    if (!this.measuredOnce) return;

    const known = this.loading.size;
    let unseen: FontFace | undefined;
    this.fonts?.forEach((face) => {
      this.follow(face);

      if (
        face.status === 'loaded' &&
        !this.measuredWith.has(face) &&
        !this.loading.has(face) &&
        this.options.uses(nameOf(face))
      ) {
        this.measuredWith.add(face);
        unseen = face;
      }
    });

    if (unseen) this.land(unseen);
    else if (!known) this.note();
  }
}
