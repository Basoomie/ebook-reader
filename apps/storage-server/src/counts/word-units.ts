/**
 * Which books count in words (English library, part G; english-library-plan.md section 5).
 *
 * A book counts in words when its library's language is one of the synced global setting
 * `wordCountLanguages` (the web app's `lib/library/count-unit.ts`: a JSON list of primary language
 * subtags, English by default); every other book counts in characters, as before. The language is
 * the reader's own record of the library (`libraries.language`, `cli library set --language`),
 * compared by its primary subtag (en-GB is en). Uploads follow the library they were added to.
 *
 * The count service counts words for the books of every library some user has set to count in
 * words (one user in practice). Searches and lists use the asking user's own setting.
 */
import type Database from 'better-sqlite3';
import { globalSetting } from '../sync/global-setting';

/** The synced setting's key (`global:wordCountLanguages`). Kept equal to the web app's. */
export const WORD_LANGUAGES_KEY = 'wordCountLanguages';
/** Its default: English. */
export const DEFAULT_WORD_LANGUAGES: readonly string[] = ['en'];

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

/** One user's word languages. */
export function wordLanguagesOf(db: Database.Database, userId: string): string[] {
  return parseWordLanguages(globalSetting(db, userId, WORD_LANGUAGES_KEY));
}

/** Every user's word languages together (the default when there is no user yet). */
export function countingWordLanguages(db: Database.Database): Set<string> {
  const users = db.prepare('SELECT id FROM users').all() as { id: string }[];
  if (users.length === 0) return new Set(DEFAULT_WORD_LANGUAGES);
  const out = new Set<string>();
  for (const u of users) for (const lang of wordLanguagesOf(db, u.id)) out.add(lang);
  return out;
}

/** The libraries whose language is one of `languages`. */
export function wordLibraryIds(db: Database.Database, languages: Iterable<string>): string[] {
  const set = new Set([...languages].map(primaryLanguage));
  if (set.size === 0) return [];
  return (
    db.prepare('SELECT id, language FROM libraries').all() as {
      id: string;
      language: string | null;
    }[]
  )
    .filter((l) => set.has(primaryLanguage(l.language)))
    .map((l) => l.id);
}

/** The libraries the count service counts words in. */
export function countingWordLibraryIds(db: Database.Database): string[] {
  return wordLibraryIds(db, countingWordLanguages(db));
}

/**
 * SQL for "the library `column` counts in words for the user bound to the one `?`", for searches
 * that run where only the database is at hand (the search worker). Mirrors wordLanguagesOf: an
 * unset or unreadable setting is the default.
 */
export function wordLibrarySql(column: string): string {
  const defaults = JSON.stringify(DEFAULT_WORD_LANGUAGES);
  return `${column} IN (
    SELECT wl.id FROM libraries wl
     WHERE lower(substr(wl.language, 1, instr(replace(wl.language, '_', '-') || '-', '-') - 1))
       IN (SELECT lower(je.value) FROM json_each((
             SELECT CASE WHEN json_valid(v.value) AND json_type(v.value) = 'array'
                         THEN v.value ELSE '${defaults}' END
               FROM (SELECT COALESCE((
                       SELECT json_extract(r.data, '$.value') FROM sync_records r
                        WHERE r.user_id = ? AND r.kind = 'setting'
                          AND r.id = 'global:${WORD_LANGUAGES_KEY}' AND r.deleted_at IS NULL),
                       '${defaults}') AS value) v)) je
           WHERE je.type = 'text'))`;
}
