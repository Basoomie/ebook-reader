/**
 * Manga part C held books, plan C (2026-12-01): two copies of one volume, one with its two-page
 * spreads joined into one wide picture ([単ページ+見開き結合]) and one with them as single pages.
 * D1 counts a joined spread as a page the other copy lacks, so neither "has every page" and the
 * pair was held (FAIRY TAIL 54 and 55: 96/91 % in common). Here a joined spread counts as its two
 * halves (the extras' hashes, extras.ts): when every page of each copy is in the other, whole or as
 * half of a spread, the two are the same content in two layouts. Decided with the user
 * (2026-12-01, "keep both"): both stay, like two editions. Anything not shown to be there keeps
 * the pair held.
 */
import fs from 'fs/promises';
import { ZipFile } from '../../migration/zip-read';
import { decideExtras, pageHashes, type PageHashes } from './extras';

const PICTURE = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;
/** A page of a picture book is never this big (a broken entry is not read whole). */
const MAX_PAGE_BYTES = 64 * 1024 * 1024;

/**
 * Whether two copies hold the same pages in two layouts (pure). Every page of each must be in the
 * other within `sameBits`, whole or as half of a joined spread, and at least one copy must join a
 * spread the other has as two pages (else D1's own rules decide the pair).
 */
export function sameInTwoLayouts(a: PageHashes[], b: PageHashes[], sameBits: number): boolean {
  if (!a.length || !b.length) return false;
  const aInB = decideExtras(b, a, sameBits);
  const bInA = decideExtras(a, b, sameBits);
  if (aInB.keep.length || bInA.keep.length) return false;
  // A single page of one copy that is half of a spread in the other (the halves are compared
  // only for wide pages, so a match through a half is a joined spread).
  return aInB.all.some((m) => m.half !== null) || bInA.all.some((m) => m.half !== null);
}

/** The page hashes of a stored EPUB's pictures, in the EPUB's entry order. */
export async function epubPageHashes(file: string): Promise<PageHashes[]> {
  const zip = await ZipFile.open(file, (f) => fs.open(f, 'r'));
  try {
    const out: PageHashes[] = [];
    for (const e of zip.entries) {
      if (e.name.endsWith('/') || !PICTURE.test(e.name)) continue;
      out.push(await pageHashes(await zip.readBytes(e, MAX_PAGE_BYTES)));
    }
    return out;
  } finally {
    await zip.close();
  }
}
