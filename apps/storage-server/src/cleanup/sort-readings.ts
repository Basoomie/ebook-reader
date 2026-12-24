/**
 * Calibre's title sort and author sort readings (the katakana a publisher gives, e.g.
 * 「トナリノセキノモトアイドル…002」) kept across the cleanup's own title and authors writes
 * (2026-12-23, the user: "As recommended", decisions.md "Sort readings kept by stages 2 and 4").
 *
 * Until then a stage-2/4 title write sent the plain title as the sort and an authors write sent
 * the author sort empty (D5), so Calibre replaced the reading with the plain text. A reading now
 * stays only when it is proven right for the new value:
 * - it is a reading: after NFKC no hiragana or kanji, at least 60 % katakana (a file-name sort
 *   such as 「…の磨き方 (PHPビジネス新書) - 和田秀樹」 is not one and still follows the title);
 * - a title: the change is cosmetic (equal once width, spaces, brackets and punctuation are
 *   folded), every kana run of the new title (2+ characters) appears in the reading in order,
 *   and the reading's numbers are exactly the title's (live dry run of 2026-12-23: 580 readings
 *   carried another number, such as the series place 「…06」 on このすば 5, or none);
 * - authors: the same people in the same order (names equal once folded), one reading part per
 *   author, each name's kana in its part.
 * Anything else follows the new value as before (a title that really changes, other people).
 * Pure; shared by the write path (stage2-batches.ts) and the restore list (data-repair.ts).
 */

const nf = (s: string): string => (s ?? '').normalize('NFKC');

/** Width, spaces, brackets and punctuation folded away: what a cosmetic title change keeps. */
const FOLD =
  /[\s\u3000()（）「」『』【】〈〉《》[\]［］〔〕｛｝{}<>＜＞・･、。,，.．!！?？…‥:：;；~〜～\-‐‑–—―─ー'"’“”]/gu;
export const foldText = (s: string): string => nf(s).replace(FOLD, '').toLowerCase();

const KATA = /[\u30A1-\u30FA\u30FC\u30FD\u30FE\u31F0-\u31FF]/u;

/** A reading: no hiragana or kanji, at least two katakana, 60 % katakana or more. */
export function isReading(s: string): boolean {
  const t = nf(s).replace(/[\s,&]/gu, '');
  if (t.length < 2) return false;
  if (/[\u3040-\u309F\u3400-\u4DBF\u4E00-\u9FFF]/u.test(t)) return false;
  const chars = [...t];
  const k = chars.filter((c) => KATA.test(c)).length;
  return k >= 2 && k / chars.length >= 0.6;
}

const toKata = (s: string): string =>
  nf(s).replace(/[\u3041-\u3096]/gu, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
const SMALL: Record<string, string> = {
  ァ: 'ア',
  ィ: 'イ',
  ゥ: 'ウ',
  ェ: 'エ',
  ォ: 'オ',
  ッ: 'ツ',
  ャ: 'ヤ',
  ュ: 'ユ',
  ョ: 'ヨ',
  ヮ: 'ワ',
  ヵ: 'カ',
  ヶ: 'ケ',
};
const kanaFold = (s: string): string =>
  toKata(s)
    .replace(/[ァィゥェォッャュョヮヵヶ]/gu, (c) => SMALL[c])
    .replace(/ヅ/gu, 'ズ')
    .replace(/ヂ/gu, 'ジ')
    .replace(/ヴ/gu, 'ブ')
    .replace(/[ー・\s]/gu, '');
const esc = (c: string): string => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Readings spell the particles は, へ, を as they sound.
const runPattern = (run: string): string =>
  [...run]
    .map((c) => (c === 'ハ' ? '[ハワ]' : c === 'ヘ' ? '[ヘエ]' : c === 'ヲ' ? '[ヲオ]' : esc(c)))
    .join('');

/** Every kana run (2+ characters) of `text` appears in `reading`, in order. */
export function kanaInOrder(text: string, reading: string): boolean {
  const runs = (toKata(text).match(/[\u30A1-\u30FA\u30FC]+/gu) ?? [])
    .map(kanaFold)
    .filter((r) => r.length >= 2);
  if (!runs.length) return true;
  return new RegExp(runs.map(runPattern).join('.*'), 'u').test(kanaFold(reading));
}

/**
 * The numbers of `text` and of `reading` are the same (digit runs after NFKC, leading zeros
 * dropped, in order): 「…7」 and 「…007」 agree, 「…7」 and 「…008」 or a reading with no number don't.
 */
export function numbersAgree(text: string, reading: string): boolean {
  const nums = (s: string): string =>
    (nf(s).match(/\d+/gu) ?? []).map((d) => String(Number(d))).join(',');
  return nums(text) === nums(reading);
}

/**
 * The title sort a stage's title write keeps: Calibre's current sort when it is a reading proven
 * right for the new title (see above), else null (the default follows the new title).
 */
export function keptReadingForTitle(
  currentTitle: string,
  currentSort: string,
  newTitle: string,
): string | null {
  if (!isReading(currentSort)) return null;
  if (foldText(currentTitle) !== foldText(newTitle)) return null;
  return kanaInOrder(newTitle, currentSort) && numbersAgree(newTitle, currentSort)
    ? currentSort
    : null;
}

/**
 * The author sort a stage's authors write keeps: Calibre's current author sort when it is a
 * reading of the same people (see above), else null (sent empty: Calibre computes one).
 */
export function keptReadingForAuthors(
  currentAuthors: string[],
  currentAuthorSort: string,
  newAuthors: string[],
): string | null {
  if (!isReading(currentAuthorSort)) return null;
  if (currentAuthors.length !== newAuthors.length || newAuthors.length === 0) return null;
  if (currentAuthors.some((a, i) => foldText(a) !== foldText(newAuthors[i]))) return null;
  const parts = currentAuthorSort.split(' & ');
  if (parts.length !== newAuthors.length) return null;
  return newAuthors.every((n, i) => kanaInOrder(n, parts[i]) && numbersAgree(n, parts[i]))
    ? currentAuthorSort
    : null;
}
