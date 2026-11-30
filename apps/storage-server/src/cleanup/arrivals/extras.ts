/**
 * Manga part C: a volume folder with a subfolder of extras (単ページ, 見開き, (+color), 特典,
 * leaflet…). Decided with the user 2026-11-30 ("page by page": no duplicates, no lost content): the
 * book is the volume's own pages plus each extra page that is not already one of them; a single
 * page that is half of a joined spread counts as already there. Pages are compared as D1 compares
 * copies (pHash, greyscale). The original kept beside the EPUB holds every page, extras included.
 */
import sharp from 'sharp';
import { chromaOfPixels, phashOfPixels } from '../stage3-images';

/** A page's hashes: the whole picture, and a wide one's (a joined spread's) left and right halves. */
export interface PageHashes {
  whole: string | null;
  halves: string[];
  /** How coloured the page is (D1's measure: digital black-and-white 0-0.3, tinted scans 3-6). */
  chroma: number;
}

/** A page wider than this (width / height) is a joined spread: its halves are pages too. */
export const SPREAD_ASPECT = 1.1;

async function hashOf(img: ReturnType<typeof sharp>): Promise<string | null> {
  try {
    const { data } = await img
      .greyscale()
      .resize(32, 32, { fit: 'fill' })
      .raw()
      .toBuffer({ resolveWithObject: true });
    return phashOfPixels(data);
  } catch {
    return null;
  }
}

/** A page's hashes (a broken picture: none, so it is never "already there"). */
export async function pageHashes(bytes: Buffer): Promise<PageHashes> {
  const open = () => sharp(bytes, { failOn: 'none', limitInputPixels: 200_000_000 });
  try {
    const m = await open().metadata();
    const whole = await hashOf(open());
    const rgb = await open()
      .removeAlpha()
      .toColourspace('srgb')
      .resize(16, 16, { fit: 'fill' })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const chroma = chromaOfPixels(rgb.data, rgb.info.channels);
    const halves: string[] = [];
    if (m.width && m.height && m.width / m.height > SPREAD_ASPECT) {
      const hw = Math.floor(m.width / 2);
      for (const left of [0, m.width - hw]) {
        const h = await hashOf(open().extract({ left, top: 0, width: hw, height: m.height }));
        if (h) halves.push(h);
      }
    }
    return { whole, halves, chroma };
  } catch {
    return { whole: null, halves: [], chroma: 0 };
  }
}

function distance(a: string, b: string): number {
  let n = 0;
  for (let i = 0; i < 16; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      n += x & 1;
      x >>= 1;
    }
  }
  return n;
}

/** An extra page's nearest page of the volume (or half of a spread), in bits of 64. */
export interface ExtraMatch {
  /** The extra page (its index among the extras). */
  index: number;
  /** The nearest volume page (its index), null when nothing could be compared. */
  page: number | null;
  half: 'left' | 'right' | null;
  bits: number | null;
}

/**
 * Which extra pages are new (pure). An extra page is already in the volume when its whole picture
 * is within `sameBits` of a volume page, of half of a joined spread, or (a spread among the extras)
 * when both its halves are within `sameBits` of volume pages. Everything else is kept: a page that
 * can't be shown to be there is never left out.
 */
export function decideExtras(
  volume: PageHashes[],
  extras: PageHashes[],
  sameBits: number,
  /**
   * A colour page that is a volume page in colour (decided with the user 2026-11-30, "swap in
   * the colour"): within `swapBits` of a black-and-white volume page, whole picture to whole
   * picture, it takes that page's place (the black-and-white one stays in the original).
   */
  colour: { swapBits: number; chroma: number; bwChroma: number } = {
    swapBits: -1,
    chroma: Infinity,
    bwChroma: -1,
  },
): {
  keep: number[];
  same: ExtraMatch[];
  swap: { index: number; page: number; bits: number }[];
  all: ExtraMatch[];
} {
  const nearest = (h: string | null): Omit<ExtraMatch, 'index'> => {
    let best: Omit<ExtraMatch, 'index'> = { page: null, half: null, bits: null };
    if (!h) return best;
    volume.forEach((v, i) => {
      const cands: [string | null, 'left' | 'right' | null][] = [
        [v.whole, null],
        ...v.halves.map((x, k) => [x, k ? 'right' : 'left'] as [string, 'left' | 'right']),
      ];
      for (const [vh, half] of cands) {
        if (!vh) continue;
        const d = distance(h, vh);
        if (best.bits === null || d < best.bits) best = { page: i, half, bits: d };
      }
    });
    return best;
  };
  const all: ExtraMatch[] = extras.map((e, index) => {
    const whole = { index, ...nearest(e.whole) };
    if (whole.bits !== null && whole.bits <= sameBits) return whole;
    // A spread among the extras whose two halves are both volume pages is already there too.
    if (e.halves.length === 2) {
      const [l, r] = e.halves.map((h) => nearest(h));
      if (l.bits !== null && r.bits !== null && l.bits <= sameBits && r.bits <= sameBits)
        return { index, page: l.page, half: null, bits: Math.max(l.bits, r.bits) };
    }
    return whole;
  });
  const isSame = (m: ExtraMatch) => m.bits !== null && m.bits <= sameBits;
  // Colour versions: each black-and-white volume page takes the closest colour page, at most one.
  const offers: { index: number; page: number; bits: number }[] = [];
  for (const m of all) {
    const e = extras[m.index];
    // (Before "already there": a colour page identical in grey to its black-and-white page is
    // that page in colour, never set aside.)
    if (!e.whole || e.chroma < colour.chroma) continue;
    let best: { page: number; bits: number } | null = null;
    volume.forEach((v, i) => {
      // A black-and-white page: below bwChroma (scans on tinted paper read 3-6; stop 1).
      if (!v.whole || v.chroma >= colour.bwChroma) return;
      const d = distance(e.whole!, v.whole);
      if (d <= colour.swapBits && (!best || d < best.bits)) best = { page: i, bits: d };
    });
    if (best) offers.push({ index: m.index, ...(best as { page: number; bits: number }) });
  }
  const swap: { index: number; page: number; bits: number }[] = [];
  for (const o of offers.sort((a, b) => a.bits - b.bits || a.index - b.index))
    if (!swap.some((x) => x.page === o.page)) swap.push(o);
  const swapped = new Set(swap.map((x) => x.index));
  return {
    keep: all.filter((m) => !isSame(m) && !swapped.has(m.index)).map((m) => m.index),
    same: all.filter((m) => isSame(m) && !swapped.has(m.index)),
    swap: swap.sort((a, b) => a.index - b.index),
    all,
  };
}
