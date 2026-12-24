/**
 * Which books count in words (English library, part G; since reading in several languages, step 7,
 * by the book's own language: docs/design/reader-languages.md section 18).
 *
 * A book counts in words when its language (books.language, book-languages.ts) is one of the synced
 * global setting `wordCountLanguages` (the web app's `lib/library/count-unit.ts`: a JSON list of
 * primary language subtags, English by default); every other book counts in characters. A book
 * with no known language follows the setting "Books with no known language". A picture book whose
 * length was read off its pages (char_count_ocr) has no word count and stays in characters, and so
 * does a book with next to no text of its own (MIN_WORD_BOOK_CHARS).
 * The library a book is in is never looked at (the user, 2026-12-22).
 *
 * The count service counts words for every book some user has set to count in words (one user in
 * practice). Searches and lists use the asking user's own settings.
 */
import type Database from 'better-sqlite3';
import { globalSetting } from '../sync/global-setting';

/** The synced settings' keys (`global:<key>`) and defaults. Kept equal to the web app's. */
export const WORD_LANGUAGES_KEY = 'wordCountLanguages';
export const DEFAULT_WORD_LANGUAGES: readonly string[] = ['en'];
export const UNKNOWN_LANGUAGE_KEY = 'unknownBookLanguage';
export const DEFAULT_UNKNOWN_LANGUAGE = 'ja';

/** The primary subtag of a language tag, lower case ('en-GB' → 'en'); '' for none. */
export function primaryLanguage(tag: string | null | undefined): string {
  if (!tag) return '';
  return tag.trim().split(/[-_]/)[0].toLowerCase();
}

/** A setting's text (a JSON list) as primary subtags; the default when unset or unreadable. */
export function parseWordLanguages(raw: string | null): string[] {
  if (raw === null) return [...DEFAULT_WORD_LANGUAGES];
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [...DEFAULT_WORD_LANGUAGES];
    return [
      ...new Set(
        value
          .filter((v): v is string => typeof v === 'string')
          .map(primaryLanguage)
          .filter(Boolean),
      ),
    ];
  } catch {
    return [...DEFAULT_WORD_LANGUAGES];
  }
}

/** What decides a book's unit besides the book: the languages, and whether "none known" is one. */
export interface WordUnits {
  languages: ReadonlySet<string>;
  unknown: boolean;
}

/** One user's settings. */
export function wordUnitsOf(db: Database.Database, userId: string): WordUnits {
  const languages = new Set(parseWordLanguages(globalSetting(db, userId, WORD_LANGUAGES_KEY)));
  const unknown = globalSetting(db, userId, UNKNOWN_LANGUAGE_KEY) || DEFAULT_UNKNOWN_LANGUAGE;
  return { languages, unknown: languages.has(primaryLanguage(unknown)) };
}

/** Every user's settings together (the defaults when there is no user yet). */
export function countingWordUnits(db: Database.Database): WordUnits {
  const users = db.prepare('SELECT id FROM users').all() as { id: string }[];
  if (users.length === 0) return { languages: new Set(DEFAULT_WORD_LANGUAGES), unknown: false };
  const all = users.map((u) => wordUnitsOf(db, u.id));
  return {
    languages: new Set(all.flatMap((u) => [...u.languages])),
    unknown: all.some((u) => u.unknown),
  };
}

/**
 * A book with fewer characters is pictures: nothing in it to count in words, nor to check its tag
 * against. Japanese comics tagged English would say "1 word" (131 books of 0 to 2 characters on
 * the live library, the next one has 131: 2026-12-23). The web app's `lib/library/count-unit.ts`
 * has the same number.
 */
export const MIN_WORD_BOOK_CHARS = 20;

/** Whether a book counts in words. `chars` is null while it isn't counted. */
export function countsInWords(
  units: WordUnits,
  language: string | null,
  fromPages: boolean,
  chars: number | null,
): boolean {
  if (fromPages || (chars !== null && chars < MIN_WORD_BOOK_CHARS)) return false;
  return language === null ? units.unknown : units.languages.has(language);
}

/** The same in SQL for books aliased as `b`, with wordUnitParams(units). */
const SQL_HAS_TEXT = `b.char_count_ocr = 0
  AND IFNULL(b.char_count, ${MIN_WORD_BOOK_CHARS}) >= ${MIN_WORD_BOOK_CHARS}`;
export const SQL_COUNTS_IN_WORDS = `(${SQL_HAS_TEXT} AND CASE WHEN b.language IS NULL
  THEN @unknownInWords ELSE b.language IN (SELECT value FROM json_each(@wordLanguages)) END)`;

export function wordUnitParams(units: WordUnits) {
  return {
    unknownInWords: units.unknown ? 1 : 0,
    wordLanguages: JSON.stringify([...units.languages]),
  };
}

/** A user's setting's text (or `fallback`) in SQL, for the user bound to its one `?`. */
const settingSql = (key: string, fallback: string) =>
  `COALESCE((SELECT NULLIF(json_extract(r.data, '$.value'), '') FROM sync_records r
              WHERE r.user_id = ? AND r.kind = 'setting'
                AND r.id = 'global:${key}' AND r.deleted_at IS NULL), '${fallback}')`;

/**
 * SQL for "the book `b` counts in words for the user bound to both `?`", for searches that run
 * where only the database is at hand (the search worker). Mirrors wordUnitsOf: an unset or
 * unreadable setting is the default.
 */
export function wordBookSql(): string {
  const defaults = JSON.stringify(DEFAULT_WORD_LANGUAGES);
  return `(${SQL_HAS_TEXT}
    AND IFNULL(b.language, (SELECT lower(substr(u.v, 1, instr(replace(u.v, '_', '-') || '-', '-') - 1))
                              FROM (SELECT ${settingSql(UNKNOWN_LANGUAGE_KEY, DEFAULT_UNKNOWN_LANGUAGE)} AS v) u))
     IN (SELECT lower(je.value) FROM json_each((
           SELECT CASE WHEN json_valid(v.value) AND json_type(v.value) = 'array'
                       THEN v.value ELSE '${defaults}' END
             FROM (SELECT ${settingSql(WORD_LANGUAGES_KEY, defaults)} AS value) v)) je
         WHERE je.type = 'text'))`;
}
