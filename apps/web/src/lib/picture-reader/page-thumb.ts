/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Small pictures of pages for the picture overview. A page's own picture is a full-size
 * file (megabytes once decoded), so the overview never puts it on screen: each is drawn
 * small once and kept as a small JPEG for as long as the overview is open.
 */

/** The size a picture is drawn at: `width` wide, its own proportions, never larger than it is. */
export function thumbSize(
  naturalWidth: number,
  naturalHeight: number,
  width: number
): { width: number; height: number } | null {
  if (!(naturalWidth > 0) || !(naturalHeight > 0) || !(width > 0)) return null;
  const w = Math.min(Math.round(width), Math.round(naturalWidth));
  return { width: w, height: Math.max(1, Math.round((naturalHeight * w) / naturalWidth)) };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The picture could not be read'));
    image.src = url;
  });
}

/**
 * An object URL of the picture drawn `width` CSS pixels wide (the caller revokes it), or
 * null when the browser cannot draw it. The picture is decoded at the small size where the
 * browser can do that, else once at full size and released at once.
 */
export async function makeThumb(blob: Blob, width: number): Promise<string | null> {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return null;

  let drawn = false;
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { resizeWidth: width, resizeQuality: 'medium' });
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      context.drawImage(bitmap, 0, 0);
      bitmap.close?.();
      drawn = true;
    } catch {
      // An older browser (no resizing here, or no picture from a file): drawn the other way.
    }
  }
  if (!drawn) {
    const url = URL.createObjectURL(blob);
    try {
      const image = await loadImage(url);
      const size = thumbSize(image.naturalWidth, image.naturalHeight, width);
      if (!size) return null;
      canvas.width = size.width;
      canvas.height = size.height;
      context.drawImage(image, 0, 0, size.width, size.height);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  if (!canvas.width || !canvas.height) return null;

  const small = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob(resolve, 'image/jpeg', 0.72);
    } catch {
      resolve(null);
    }
  });
  canvas.width = 0;
  canvas.height = 0;
  return small ? URL.createObjectURL(small) : null;
}

/**
 * Runs `work` for the keys asked for, a few at a time, newest request first (what was
 * scrolled to last is on screen now). Each key is worked on once.
 */
export class ThumbQueue<K> {
  private readonly waiting: K[] = [];
  private readonly seen = new Set<K>();
  private running = 0;
  private stopped = false;

  constructor(
    private readonly work: (key: K) => Promise<void>,
    private readonly atOnce = 2
  ) {}

  ask(key: K): void {
    if (this.stopped || this.seen.has(key)) return;
    this.seen.add(key);
    this.waiting.push(key);
    this.next();
  }

  /** No longer on screen and not started yet: it may be asked for again later. */
  drop(key: K): void {
    const at = this.waiting.indexOf(key);
    if (at < 0) return;
    this.waiting.splice(at, 1);
    this.seen.delete(key);
  }

  stop(): void {
    this.stopped = true;
    this.waiting.length = 0;
  }

  private next() {
    while (!this.stopped && this.running < this.atOnce && this.waiting.length) {
      const key = this.waiting.pop() as K;
      this.running += 1;
      void this.work(key)
        .catch(() => undefined)
        .finally(() => {
          this.running -= 1;
          this.next();
        });
    }
  }
}
