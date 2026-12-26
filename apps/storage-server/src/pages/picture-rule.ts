/**
 * The picture-book rule's two numbers: synced global settings (web: Settings › Reader › Picture
 * books, lib/picture-reader/settings.ts), read here as `global:<key>` like the other
 * thresholds the server uses (catalog/series-figures.ts). Unset or out of range: the default.
 */
import type Database from 'better-sqlite3';
import { globalSetting } from '../sync/global-setting';
import {
  DEFAULT_PICTURE_RULE,
  isPictureBook,
  MAX_RULE_CHARS,
  OLDER_RULES_STILL_ANSWERING,
  PAGE_RULE_VERSION,
  type PictureRule,
} from './book-pages';

export const PICTURE_RULE_KEYS: Record<keyof PictureRule, string> = {
  minSharePercent: 'pictureBookMinSharePercent',
  maxChars: 'pictureBookMaxChars',
};

/** Each number's allowed range (the web's fields use the same). */
export const PICTURE_RULE_LIMITS: Record<keyof PictureRule, { min: number; max: number }> = {
  minSharePercent: { min: 50, max: 100 },
  maxChars: { min: 0, max: MAX_RULE_CHARS },
};

export function pictureRule(db: Database.Database, userId: string): PictureRule {
  const out = { ...DEFAULT_PICTURE_RULE };
  for (const key of Object.keys(PICTURE_RULE_KEYS) as (keyof PictureRule)[]) {
    const raw = globalSetting(db, userId, PICTURE_RULE_KEYS[key]);
    const n = raw === null || raw.trim() === '' ? NaN : Number(raw);
    const { min, max } = PICTURE_RULE_LIMITS[key];
    if (Number.isFinite(n) && n >= min && n <= max) out[key] = n;
  }
  return out;
}

/**
 * The rule's answer for each of these books whose pages the server has read (the stored facts:
 * no file is read here). A book without facts has no entry: nothing is known of it yet, and
 * "Automatic" leaves it where it is. A file that could not be read is not a picture book.
 * Asked for a page of library rows at a time (catalog/queries.ts attachLists), by primary key.
 */
export function pictureBookAnswers(
  db: Database.Database,
  userId: string,
  bookIds: readonly string[],
): Map<string, boolean> {
  const out = new Map<string, boolean>();
  if (bookIds.length === 0) return out;
  // This rule's facts, and an older rule's whose answer still stands (book-pages.ts).
  const answering = [PAGE_RULE_VERSION, ...OLDER_RULES_STILL_ANSWERING];
  const rows = db
    .prepare(
      `SELECT book_id, status, docs, single_docs, multi_docs, chars, complete FROM book_page_facts
        WHERE rule IN (${answering.map(() => '?').join(',')})
          AND book_id IN (${bookIds.map(() => '?').join(',')})`,
    )
    .all(...answering, ...bookIds) as {
    book_id: string;
    status: 'ok' | 'error';
    docs: number;
    single_docs: number;
    multi_docs: number;
    chars: number;
    complete: number;
  }[];
  if (rows.length === 0) return out;
  const rule = pictureRule(db, userId);
  for (const r of rows) {
    out.set(
      r.book_id,
      r.status === 'ok' &&
        isPictureBook(
          {
            docs: r.docs,
            singleDocs: r.single_docs,
            multiDocs: r.multi_docs,
            chars: r.chars,
            complete: r.complete === 1,
          },
          rule,
        ),
    );
  }
  return out;
}
