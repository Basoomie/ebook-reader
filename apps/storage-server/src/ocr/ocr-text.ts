/**
 * Manga part E: the OCR text of a book and its character count, counted the reader's way.
 *
 * The count rule is the reader's own (apps/web/src/lib/functions/get-character-count.ts:
 * every character not removed by isNotJapaneseRegex, counted in code points); a test keeps the
 * two regexes equal. The text is the `.mokuro`-shaped file's: per page, per block, the block's
 * lines joined (every engine's result is stored in that shape too).
 */

/** Must stay equal to the web app's isNotJapaneseRegex (tests/ocr-build.test.ts checks). */
export const NOT_JAPANESE =
  /[^0-9A-Z○◯々-〇〻ぁ-ゖゝ-ゞァ-ヺー０-９Ａ-Ｚｦ-ﾝ\p{Radical}\p{Unified_Ideograph}]+/gimu;

export function countText(text: string): number {
  return Array.from(text.replace(NOT_JAPANESE, '')).length;
}

/** A `.mokuro`-shaped document (mokuro 0.2.5's keys; only the ones read here). */
export interface MokuroDoc {
  version?: string;
  pages: MokuroPage[];
  [key: string]: unknown;
}

export interface MokuroPage {
  img_path: string;
  img_width?: number;
  img_height?: number;
  blocks: { box: number[]; vertical?: boolean; lines: string[]; [key: string]: unknown }[];
  [key: string]: unknown;
}

/** The book's text in reading order: pages in order, blocks in order, lines joined. */
export function mokuroText(doc: MokuroDoc): string {
  return doc.pages
    .map((p) => p.blocks.map((b) => (Array.isArray(b.lines) ? b.lines.join('') : '')).join('\n'))
    .join('\n');
}
