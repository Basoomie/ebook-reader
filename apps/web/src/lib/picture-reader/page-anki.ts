/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { LookupSentence } from '$lib/anki/lookup-capture';
import { escapeHtml } from '$lib/anki/sentence';
import { fold, type PageText, type ServerPageText } from './page-text';

/**
 * Picture reader package 4 (docs/design/picture-reader.md 8): what "Enrich last card" takes
 * from a picture book. The sentence is a speech bubble's text (the selection, the bubble last
 * looked at, or the card's own sentence found on the pages); the picture is the page it is
 * on, whole or the part the user framed; the link opens that page.
 *
 * Rules only (no DOM but the canvas in `pageJpegBase64`); the reader wires them.
 */

/** A sentence of a picture book: its place is a page (`position` is the page too). */
export interface PageSentence extends LookupSentence {
  /** The page the sentence is on, from 0. */
  page: number;
}

/** A sentence on a page; `marked` (a word inside it) is set in <b>, as lookups are. */
export function pageSentence(text: string, page: number, at: number, marked = ''): PageSentence {
  const clean = text.replace(/\s+/g, ' ').trim();
  const i = marked ? clean.indexOf(marked) : -1;
  const html =
    i < 0
      ? escapeHtml(clean)
      : `${escapeHtml(clean.slice(0, i))}<b>${escapeHtml(marked)}</b>${escapeHtml(
          clean.slice(i + marked.length)
        )}`;
  return { text: clean, html, position: page, at, cueIds: [], page };
}

/** The text of one bubble of a page (its lines joined), or '' when there is none. */
export function bubbleText(page: PageText | undefined, block: number): string {
  return (page?.blocks[block]?.lines ?? []).map((line) => line.t).join('');
}

const tight = (text: string) => fold(text).replace(/\s+/g, '');

/**
 * A card's own sentence found on the book's pages: the bubble that holds it, or the longest
 * bubble it holds (a dictionary may take a sentence across two bubbles); among equals the one
 * nearest the page being read (`within`: only these pages). The sentence stays the card's own
 * words. Null: not on the pages.
 */
export function findOnPages(
  text: Pick<ServerPageText, 'pages'> | null,
  cardText: string,
  near: number,
  at: number,
  within?: { from: number; to: number }
): PageSentence | null {
  const wanted = tight(cardText);
  if (!text || wanted.length < 2) return null;
  let best: { page: number; score: number; distance: number } | null = null;
  for (const page of text.pages) {
    if (within && (page.n < within.from || page.n > within.to)) continue;
    for (let b = 0; b < page.blocks.length; b++) {
      const bubble = tight(bubbleText(page, b));
      if (bubble.length < 2) continue;
      // Holding the whole sentence beats being a part of it.
      const score = bubble.includes(wanted)
        ? 1_000_000
        : wanted.includes(bubble)
          ? bubble.length
          : 0;
      if (!score) continue;
      const distance = Math.abs(page.n - near);
      if (!best || score > best.score || (score === best.score && distance < best.distance)) {
        best = { page: page.n, score, distance };
      }
    }
  }
  return best ? pageSentence(cardText, best.page, at) : null;
}

/** A part of a picture, as fractions of its width and height. */
export interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}

const unit = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));

/** A crop kept inside the picture and at least `least` of each side (else the whole picture). */
export function cropOf(crop: Crop | null | undefined, least = 0.02): Crop | null {
  if (!crop) return null;
  const x = unit(crop.x);
  const y = unit(crop.y);
  const w = Math.min(unit(crop.w), 1 - x);
  const h = Math.min(unit(crop.h), 1 - y);
  if (w < least || h < least) return null;
  if (x === 0 && y === 0 && w === 1 && h === 1) return null;
  return { x, y, w, h };
}

/** The pixels to take from a picture and the size to draw them at (longest side `maxSide`). */
export function pictureCut(
  natural: { width: number; height: number },
  crop: Crop | null,
  maxSide: number
): { sx: number; sy: number; sw: number; sh: number; width: number; height: number } {
  const c = cropOf(crop) ?? { x: 0, y: 0, w: 1, h: 1 };
  const sx = Math.round(c.x * natural.width);
  const sy = Math.round(c.y * natural.height);
  const sw = Math.max(1, Math.min(natural.width - sx, Math.round(c.w * natural.width)));
  const sh = Math.max(1, Math.min(natural.height - sy, Math.round(c.h * natural.height)));
  const scale = Math.min(1, Math.max(1, maxSide) / Math.max(sw, sh));
  return {
    sx,
    sy,
    sw,
    sh,
    width: Math.max(1, Math.round(sw * scale)),
    height: Math.max(1, Math.round(sh * scale))
  };
}

/**
 * The file's name in Anki's media folder: one per book, page and framed part, so the same
 * picture is stored once and another part of the page is another file.
 */
export function pageFileName(bookKey: string, page: number, crop: Crop | null): string {
  const key = bookKey.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || 'book';
  const c = cropOf(crop);
  const part = c
    ? `-${[c.x, c.y, c.w, c.h].map((v) => Math.round(v * 1000).toString(36)).join('_')}`
    : '';
  return `ttsu-page-${key}-${page + 1}${part}.jpg`;
}

/**
 * A field's value with the picture a tap wrote (`written`, an `<img …>`) swapped for another;
 * when the field no longer holds it (changed in Anki meanwhile), the new one is put after
 * what is there, so nothing of the user's is lost.
 */
export function withPictureSwapped(field: string, written: string, next: string): string {
  if (written && field.includes(written)) return field.replace(written, next);
  return field.trim() ? `${field}${next}` : next;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? '');
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('could not read the picture'));
    reader.readAsDataURL(blob);
  });
}

/** Base64 JPEG of a page's picture (or the framed part), scaled down to `maxSide`. */
export async function pageJpegBase64(
  blob: Blob,
  options: { crop: Crop | null; maxSide: number; quality: number }
): Promise<string> {
  let source: CanvasImageSource;
  let natural: { width: number; height: number };
  let done = () => undefined as void;

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    source = bitmap;
    natural = { width: bitmap.width, height: bitmap.height };
    done = () => bitmap.close?.();
  } else {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('the page’s picture could not be read'));
      img.src = url;
    });
    source = img;
    natural = { width: img.naturalWidth, height: img.naturalHeight };
    done = () => URL.revokeObjectURL(url);
  }

  try {
    if (!natural.width || !natural.height) throw new Error('the page’s picture is empty');
    const cut = pictureCut(natural, options.crop, options.maxSide);
    const canvas = document.createElement('canvas');
    canvas.width = cut.width;
    canvas.height = cut.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('this browser cannot draw the picture');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cut.width, cut.height);
    ctx.drawImage(source, cut.sx, cut.sy, cut.sw, cut.sh, 0, 0, cut.width, cut.height);
    const quality = Math.min(1, Math.max(0.3, options.quality / 100));
    const jpeg = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', quality)
    );
    if (!jpeg) throw new Error('the picture could not be converted');
    return blobToBase64(jpeg);
  } finally {
    done();
  }
}
