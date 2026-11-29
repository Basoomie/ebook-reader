/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Tier lists (2026-11-28): the list as one image, drawn on a canvas with the app's bundled
 * fonts and the device's library theme (not a screenshot of the page). `layoutTierImage`
 * is pure (tested); `drawTierImage` follows it.
 */

import { fileTitle, localStamp } from '$lib/functions/download-blob';
import {
  drawText,
  ellipsized,
  MINCHO,
  SANS,
  type CoverImage,
  type Ctx
} from '$lib/image/canvas-text';
import { stackedRankName } from './tier-lists';

export const IMAGE_WIDTH = 1600;
/** Browsers draw canvases up to about 16,384 px on a side on every platform we target. */
export const MAX_IMAGE_HEIGHT = 16000;

const PAD = 48;
const LABEL_W = 168;
const COVER_W = 100;
const COVER_H = 150;
const GAP = 12;
const TITLE_LINE = 30;
const BAND_PAD = 18;
const MIN_BAND = COVER_H + BAND_PAD * 2;
const FOOTER_H = 64;

export interface ImageItem {
  title: string;
  coverUrl: string | null;
}

export interface ImageRank {
  name: string;
  items: ImageItem[];
}

export interface ImageContent {
  name: string;
  subtitle: string;
  ranks: ImageRank[];
  /** The footer's left side, e.g. "12 books". */
  count: string;
  date: string;
}

export interface ImageOptions {
  /** Ranks without books stay (otherwise they are left out). */
  keepEmpty: boolean;
  /** A short title under each cover. */
  showTitles: boolean;
}

export interface CoverBox {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Index into the rank's items. */
  index: number;
}

export interface BandBox {
  rank: number;
  y: number;
  h: number;
  covers: CoverBox[];
}

export interface TierImageLayout {
  width: number;
  height: number;
  /** Drawn at this scale (1 unless a very long list had to fit MAX_IMAGE_HEIGHT). */
  scale: number;
  headerH: number;
  bands: BandBox[];
  footerY: number;
  perLine: number;
}

export function coversPerLine(width = IMAGE_WIDTH): number {
  return Math.max(1, Math.floor((width - PAD * 2 - LABEL_W + GAP) / (COVER_W + GAP)));
}

export function layoutTierImage(content: ImageContent, options: ImageOptions): TierImageLayout {
  const perLine = coversPerLine();
  const headerH = PAD + 64 + (content.subtitle.trim() ? 40 : 0) + 28;
  const cellH = COVER_H + (options.showTitles ? TITLE_LINE : 0);
  const bands: BandBox[] = [];
  let y = headerH;
  content.ranks.forEach((rank, r) => {
    if (!rank.items.length && !options.keepEmpty) return;
    const lines = Math.max(1, Math.ceil(rank.items.length / perLine));
    const h = Math.max(MIN_BAND, lines * cellH + (lines - 1) * GAP + BAND_PAD * 2);
    const covers = rank.items.map((_, i) => ({
      x: PAD + LABEL_W + (i % perLine) * (COVER_W + GAP),
      y: y + BAND_PAD + Math.floor(i / perLine) * (cellH + GAP),
      w: COVER_W,
      h: COVER_H,
      index: i
    }));
    bands.push({ rank: r, y, h, covers });
    y += h;
  });
  if (!bands.length) y += MIN_BAND;
  const footerY = y;
  const height = y + FOOTER_H;
  const scale = height > MAX_IMAGE_HEIGHT ? MAX_IMAGE_HEIGHT / height : 1;
  return { width: IMAGE_WIDTH, height, scale, headerH, bands, footerY, perLine };
}

export interface ImageColors {
  page: string;
  card: string;
  ink: string;
  muted: string;
  line: string;
  accent: string;
}

const FALLBACK_COLORS: ImageColors = {
  page: '#f3ede0',
  card: '#fcf9f2',
  ink: '#1a2233',
  muted: '#545c6b',
  line: '#d6c9ae',
  accent: '#b8361f'
};

/** The library theme's colours on this page right now. */
export function themeColors(doc: Document = document): ImageColors {
  try {
    const style = getComputedStyle(doc.body ?? doc.documentElement);
    const read = (name: string, fallback: string) =>
      style.getPropertyValue(name).trim() || fallback;
    return {
      page: read('--c-bg', FALLBACK_COLORS.page),
      card: read('--c-raised', FALLBACK_COLORS.card),
      ink: read('--c-ink', FALLBACK_COLORS.ink),
      muted: read('--c-muted', FALLBACK_COLORS.muted),
      line: read('--c-line', FALLBACK_COLORS.line),
      accent: read('--c-seal', FALLBACK_COLORS.accent)
    };
  } catch {
    return FALLBACK_COLORS;
  }
}

/** The largest font from `max` down to `min` px whose text fits `maxWidth`. */
function fit(
  ctx: Ctx,
  text: string,
  maxWidth: number,
  max: number,
  min: number,
  font: (px: number) => string
): string {
  let px = max;
  ctx.font = font(px);
  while (px > min && ctx.measureText(text).width > maxWidth) {
    px -= 2;
    ctx.font = font(px);
  }
  return font(px);
}

function drawRankName(
  ctx: Ctx,
  name: string,
  x: number,
  y: number,
  h: number,
  colors: ImageColors,
  top: boolean
) {
  const cx = x + LABEL_W / 2 - 8;
  ctx.fillStyle = top ? colors.accent : colors.ink;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (stackedRankName(name)) {
    // Two characters per column line, top to bottom (横綱, 名作): one per line.
    const glyphs = [...name];
    const size = Math.min(56, Math.floor((h - 24) / glyphs.length));
    ctx.font = `700 ${size}px ${MINCHO}`;
    const start = y + h / 2 - ((glyphs.length - 1) * size) / 2;
    glyphs.forEach((g, i) => ctx.fillText(g, cx, start + i * size));
    return;
  }
  ctx.font = fit(ctx, name, LABEL_W - 32, 72, 22, (px) => `italic 600 ${px}px ${MINCHO}`);
  ctx.fillText(name, cx, y + h / 2);
}

function drawCover(ctx: Ctx, img: CoverImage, box: CoverBox, title: string, colors: ImageColors) {
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.18)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = colors.card;
  ctx.fillRect(box.x, box.y, box.w, box.h);
  ctx.restore();
  if (img) {
    // Cover-fit into the 2:3 box.
    const iw = (img as HTMLImageElement).naturalWidth || (img as { width: number }).width;
    const ih = (img as HTMLImageElement).naturalHeight || (img as { height: number }).height;
    if (iw && ih) {
      const s = Math.max(box.w / iw, box.h / ih);
      const sw = box.w / s;
      const sh = box.h / s;
      ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, box.x, box.y, box.w, box.h);
      return;
    }
  }
  // No cover: the title on a plain card.
  ctx.strokeStyle = colors.line;
  ctx.lineWidth = 1;
  ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
  ctx.fillStyle = colors.ink;
  ctx.font = `500 14px ${SANS}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const lines: string[] = [];
  let line = '';
  for (const ch of title) {
    if (ctx.measureText(line + ch).width > box.w - 16) {
      lines.push(line);
      line = ch;
      if (lines.length === 6) break;
    } else line += ch;
  }
  if (lines.length < 6 && line) lines.push(line);
  lines.forEach((l, i) => ctx.fillText(l, box.x + 8, box.y + 10 + i * 20));
}

/**
 * Draws the list. `covers[r][i]` is the loaded cover of rank r's item i (null: drawn as a
 * plain card). The canvas is sized by the caller from the layout.
 */
export function drawTierImage(
  ctx: Ctx,
  content: ImageContent,
  options: ImageOptions,
  covers: CoverImage[][],
  colors: ImageColors,
  layout = layoutTierImage(content, options)
): void {
  ctx.save();
  ctx.scale(layout.scale, layout.scale);
  const { width } = layout;
  ctx.fillStyle = colors.page;
  ctx.fillRect(0, 0, width, layout.height);

  // Header: name, subtitle, a heavy rule.
  const nameFont = fit(ctx, content.name, width - PAD * 2, 60, 28, (px) => `700 ${px}px ${MINCHO}`);
  drawText(ctx, content.name, PAD, PAD + 52, nameFont, colors.ink);
  if (content.subtitle.trim()) {
    ctx.font = `400 26px ${SANS}`;
    const sub = ellipsized(ctx, content.subtitle, width - PAD * 2);
    drawText(ctx, sub, PAD, PAD + 96, `400 26px ${SANS}`, colors.muted);
  }
  ctx.fillStyle = colors.ink;
  ctx.fillRect(PAD, layout.headerH - 6, width - PAD * 2, 3);

  layout.bands.forEach((band, b) => {
    const rank = content.ranks[band.rank];
    if (b > 0) {
      ctx.fillStyle = colors.line;
      ctx.fillRect(PAD, band.y, width - PAD * 2, 1);
    }
    drawRankName(ctx, rank.name, PAD, band.y, band.h, colors, band.rank === 0);
    ctx.fillStyle = colors.line;
    ctx.fillRect(PAD + LABEL_W - 14, band.y + 12, 1, band.h - 24);
    for (const box of band.covers) {
      const item = rank.items[box.index];
      drawCover(ctx, covers[band.rank]?.[box.index] ?? null, box, item.title, colors);
      if (options.showTitles) {
        ctx.fillStyle = colors.muted;
        ctx.font = `400 14px ${SANS}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(ellipsized(ctx, item.title, box.w), box.x, box.y + box.h + 8);
      }
    }
  });

  ctx.fillStyle = colors.ink;
  ctx.fillRect(PAD, layout.footerY, width - PAD * 2, 1);
  const small = `500 18px ${SANS}`;
  drawText(ctx, content.count, PAD, layout.footerY + 40, small, colors.muted);
  drawText(ctx, content.date, width - PAD, layout.footerY + 40, small, colors.muted, 'right');
  ctx.restore();
}

export function canvasToJpeg(canvas: HTMLCanvasElement, quality = 0.92): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('No image data'))),
        'image/jpeg',
        quality
      );
    } catch (error) {
      reject(error);
    }
  });
}

export function tierImageFileName(now: Date, name: string): string {
  return `${fileTitle(name, 60) || 'Tier list'} ${localStamp(now)}.jpg`;
}
