/**
 * English books part C: how English titles and names are compared (the comparison part B's
 * measurement used on the 240 labeled books: english-library-b-stop2.md section 2).
 *
 * Pure functions. Nothing here is used for a Japanese library.
 */

/**
 * The comparison key of a title or a name: accents off, case folded, "&" as "and", apostrophes
 * dropped, every other run of punctuation or spaces one space.
 */
export function normEn(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/ø/g, 'o')
    .replace(/æ/g, 'ae')
    .replace(/œ/g, 'oe')
    .replace(/ł/g, 'l')
    .replace(/đ/g, 'd')
    .replace(/&/g, ' and ')
    .replace(/['’ʼ‘`]/g, '')
    .replace(/[^0-9a-z\u3040-\u9fff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A title's comparison key: "Vol." is "Volume". */
export function titleKeyEn(s: string | null | undefined): string {
  return normEn((s ?? '').replace(/\bVol\.?(?=\s)/gi, 'Volume'));
}

/** Two titles are the same title. */
export function sameTitleEn(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = titleKeyEn(a);
  return x !== '' && x === titleKeyEn(b);
}

/** A name's comparison key ("J. K. Rowling" = "J.K. Rowling" = "JK Rowling"). */
export function nameKeyEn(s: string | null | undefined): string {
  return normEn(s).replace(/\b([a-z]) (?=[a-z]\b)/g, '$1');
}

/** Collapses every kind of space (no-break, thin, ideographic) and trims. */
export function tidySpaces(s: string | null | undefined): string {
  return (s ?? '').replace(/[\s\u00a0\u2000-\u200b\u202f\u205f\u3000\ufeff]+/gu, ' ').trim();
}
