/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { startedAs } from './tag-kinds';

import type { BookListQuery, RequestOptions } from './api';
import type { CatalogBook, CatalogPage } from './types';

/**
 * The book page's Series row shows the volumes of the book's own format (the user, 2026-12-28):
 * a novel's row has no manga in it, and a manga's no novels. Measured on the live library:
 *
 * - The line is manga or text, never the exact tag: 127 series carry both ライトノベル and 小説
 *   on volumes of one run of novels.
 * - 画像のみ says how the file is made, not what it is (scans of novels and manga both have it),
 *   so its format is not known.
 * - A manga without a format tag has no text in its file. Some novels have none either, so that
 *   counts only in a series that has a tagged manga.
 *
 * A volume is left out only when both its format and the book's own are known and differ.
 */

export type SeriesFormat = 'manga' | 'text';

type FormatFacts = Pick<CatalogBook, 'tags' | 'charCount' | 'charCountEstimated'>;

const MANGA_LABELS: readonly string[] = ['マンガ', 'Manga'];
const TEXT_LABELS: readonly string[] = [
  'ライトノベル',
  '小説',
  'ノンフィクション',
  'Light novel',
  'Novel',
  'Nonfiction'
];
const IMAGE_ONLY_LABELS: readonly string[] = ['画像のみ', 'Image-only', 'Image only'];

/** Up to this many characters an untagged file holds pictures; above `TEXT_MIN_CHARS`, text. */
const NO_TEXT_MAX_CHARS = 100;
const TEXT_MIN_CHARS = 2000;

const hasAny = (book: FormatFacts, labels: readonly string[]) =>
  book.tags.some((tag) => labels.includes(startedAs(tag)));

/** The book's format, or null when it can't be told. */
export function seriesFormat(book: FormatFacts, seriesHasManga: boolean): SeriesFormat | null {
  if (hasAny(book, MANGA_LABELS)) return 'manga';
  if (hasAny(book, TEXT_LABELS)) return 'text';
  if (hasAny(book, IMAGE_ONLY_LABELS)) return null;
  // An estimated count was read off the pages: the file itself holds pictures only.
  const chars = book.charCountEstimated ? 0 : book.charCount;
  if (chars === null) return null;
  if (chars > TEXT_MIN_CHARS) return 'text';
  return chars <= NO_TEXT_MAX_CHARS && seriesHasManga ? 'manga' : null;
}

/** The volumes of a series to show beside `current`, in the order given. */
export function sameFormatVolumes<T extends FormatFacts>(
  current: FormatFacts,
  volumes: readonly T[]
): T[] {
  const hasManga = [current, ...volumes].some((b) => hasAny(b, MANGA_LABELS));
  const own = seriesFormat(current, hasManga);
  if (own === null) return [...volumes];
  return volumes.filter((b) => (seriesFormat(b, hasManga) ?? own) === own);
}

const PAGE = 200;

/** Every volume of a series, in series order (both formats share the numbers: read them all). */
export async function allSeriesVolumes(
  source: {
    books(
      query: BookListQuery & { cursor?: string; limit?: number },
      options?: RequestOptions
    ): Promise<CatalogPage>;
  },
  name: string,
  options?: RequestOptions
): Promise<CatalogBook[]> {
  const out: CatalogBook[] = [];
  let cursor: string | undefined;
  do {
    const page = await source.books(
      { group: { by: 'series', name }, limit: PAGE, cursor },
      options
    );
    out.push(...page.books);
    cursor = page.books.length ? (page.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return out;
}
