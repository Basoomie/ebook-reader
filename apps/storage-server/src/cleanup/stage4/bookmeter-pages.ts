/**
 * More Bookmeter matches: a listing that is another edition's volume (the user, 2026-12-22:
 * "Build and measure", after manga-library's first run failed its spot check on two of 雷火).
 *
 * A work printed more than once is often cut into a different number of volumes each time, and
 * volume N of one cut is not volume N of another. 雷火 (National Diet Library): バーガーSC 12
 * volumes of about 315 pages (the last 505), スコラSC 21 of about 186, 角川 15 of about 260. The
 * library's 15 files of 258 to 274 pictures are 角川's cut; the card's rules, the AI check and
 * the second search matched nine of them to バーガーSC's and スコラSC's listings of the same
 * number (title, author and number all agree). 三食昼寝付き生活を約束してください、公爵様 2 and 4,
 * comics of 202 and 129 pictures, were matched to the novel's listings of 304 pages.
 *
 * What tells them apart is the file itself: a book whose file is pictures only has about one
 * picture a page, so its picture count is the edition's page count.
 *
 * For a book Calibre holds in a series, or tags マンガ (the card, BookmeterMore.otherCut):
 *
 *  1. `pagesFar`: a pictures-only book and a listing whose page count is known (over 1) are far
 *     apart when pictures / pages is under PAGES_LOW or PAGES_HIGH and over. Such a match is not
 *     listed and never written.
 *  2. `pagesUnknown` in a series with a far match: Bookmeter gives many listings no page count
 *     (雷火 14 and 15 of スコラSC: 0 pages), so a pictures-only book of a series whose other
 *     volume's match is far, with a listing that has no page count, is not listed either.
 *
 * Both only ever hold a match back: nothing is matched or written that was not before. A book
 * with text, a book whose file has not been read, a listing without a page count outside such a
 * series, and a book in no series that is no comic are decided as before. The last because a single book cannot
 * be another cut's volume and its counts differ for other reasons: of japanese-library's matches
 * written before, the 6 far ones in no series all carry the listing's own title (a magazine's
 * digital issue, picture books of a few pages, a scan of two-page spreads).
 *
 * Measured on manga-library's Preview of 2026-12-22 (525 matches listed, each with its file's
 * picture count from stage 3 and the listing's page count; `.claude/rules/cleanup-store-links.md`
 * "More Bookmeter coverage" has the numbers). The known wrong matches sit at 0.42 to 0.88 and the
 * matches read as right at 0.93 to 1.17, with 323 of the 385 that have both counts at 1.00 to
 * 1.10: the lower bound is the gap's middle. Above 1.15 are listings of a thinner edition
 * (タブロウ・ゲート I: 秋田書店's 194 pictures, あすかコミックスDX's 149 pages) beside Bookmeter's own
 * wrong counts; those cannot be told apart, and a held right match loses nothing.
 */

/** Under this many pictures a listed page: another edition's (thicker) volume. */
export const PAGES_LOW = 0.9;
/** This many pictures a listed page and over: another edition's (thinner) volume. */
export const PAGES_HIGH = 1.15;

/** What stage 3 read from the book's file (cleanup.db `text_facts`). */
export interface FilePictures {
  /** The file is pictures only (stage 3's `image_only`). */
  imageOnly: boolean;
  /** The pictures in the file's reading order (`image_entries`). */
  pictures: number | null;
}

const known = (pages: number | null | undefined): pages is number =>
  typeof pages === 'number' && Number.isFinite(pages) && pages > 1;

const picturesOf = (file: FilePictures | null | undefined): number | null =>
  file && file.imageOnly && typeof file.pictures === 'number' && file.pictures > 0
    ? file.pictures
    : null;

/** A pictures-only book and a listing whose page count is far from the file's picture count. */
export function pagesFar(
  file: FilePictures | null | undefined,
  pages: number | null | undefined,
): boolean {
  const pictures = picturesOf(file);
  if (pictures === null || !known(pages)) return false;
  const ratio = pictures / pages;
  return ratio < PAGES_LOW || ratio >= PAGES_HIGH;
}

/** A pictures-only book and a listing that gives no page count to compare (0 or 1 on Bookmeter). */
export function pagesUnknown(
  file: FilePictures | null | undefined,
  pages: number | null | undefined,
): boolean {
  return picturesOf(file) !== null && !known(pages);
}
