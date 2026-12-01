/**
 * Manga part C held books, plan F (2026-12-01): another scan of a volume the library has. D1 calls
 * two copies the same book when their pages agree within 4 bits (look-alike templated books meet
 * at 6-10), so a scan made from another print (フルーツバスケット 1: 3040 px against the library's
 * 1200 px) is "different" there, and the identification then holds it ("the library has this
 * volume"). Here the identification has already shown, on its own, that the book is that volume;
 * with that, pages present both ways at `presentBits` (10) make it the same book, and D1's
 * better-copy rule decides (decided with the user 2026-12-01, once labeled pairs show 0 wrong):
 * the library's copy is replaced only by a copy that has every one of its pages and is sharper on
 * every page that differs; the new copy is not added when the library's has every one of its
 * pages and is at least as sharp; anything else stays for you to look at.
 */
import {
  buildPictureIndex,
  colourShare,
  measurePictures,
  type PictureMeasure,
  type PictureRuleSettings,
} from '../stage3-pictures';
import type { ImageFact } from '../stage3-rules';

/** Pages present both ways at this share (with the volume identified) make the same book. */
export const OTHER_SCAN_SHARE = 0.95;

export type OtherScan = 'better' | 'copy' | 'look' | 'different';

/** The verdict for a new copy and the library's copy of the volume it was identified as (pure). */
export function otherScanVerdict(
  newPictures: ImageFact[],
  libraryPictures: ImageFact[],
  s: PictureRuleSettings,
): { verdict: OtherScan; measure: PictureMeasure | null; reason: string } {
  const books = [
    { id: 0, pictures: newPictures },
    { id: 1, pictures: libraryPictures },
  ];
  const index = buildPictureIndex(books, { commonBooks: 50 });
  const m = measurePictures(books[0], books[1], index, { maxDistance: s.presentBits });
  const share = `${Math.round(m.aInB * 100)} % / ${Math.round(m.bInA * 100)} % of the pages`;
  if (m.matched < s.minPages || Math.min(m.aInB, m.bInA) < OTHER_SCAN_SHARE)
    return { verdict: 'different', measure: m, reason: `Not the same pages (${share})` };
  const ca = colourShare(books[0], index.counted.get(0) ?? [], s);
  const cb = colourShare(books[1], index.counted.get(1) ?? [], s);
  if (ca !== null && cb !== null && Math.abs(ca - cb) >= s.colourApart)
    return {
      verdict: 'different',
      measure: m,
      reason: 'A colour and a black-and-white edition: both stay',
    };
  const { a, b, tradeoff } = m.sharper;
  if (m.unmatchedB.length === 0 && a > 0 && b === 0 && tradeoff === 0)
    return {
      verdict: 'better',
      measure: m,
      reason: `Another scan of the same book (${share}), sharper on every page that differs and with every page of the library's copy`,
    };
  if (m.unmatchedA.length === 0 && a === 0 && tradeoff === 0)
    return {
      verdict: 'copy',
      measure: m,
      reason: `Another scan of the same book (${share}); the library's copy has every page and is at least as sharp`,
    };
  return {
    verdict: 'look',
    measure: m,
    reason: `Another scan of the same book (${share}), but neither copy has every page of the other and is at least as sharp`,
  };
}
