/**
 * Each book's own language, for what the Library shows by it (words or characters): books.language,
 * a short code ('ja', 'en', 'grc'), null when nothing says one (docs/design/reader-languages.md
 * section 18). Decided as the reader does (web `lib/reader-language/book-language.ts`): the
 * user's mark; Calibre's tag, unless the text proves the other of Japanese and English; the text
 * alone. The library a book is in is never looked at, and nothing is guessed.
 *
 * What the text proves comes with a count (char_counts.text_language: 'ja', 'en', '' for
 * nothing, null while not read). A book whose tag isn't Japanese, or that counts in words, is
 * read for it before anything about it changes: Calibre's tags of English books are often wrong
 * (11 of english-library's 526, 2026-12-23). For a Japanese tag not read yet the tag stands (of
 * 55,595 books read by the cleanup, one had English text).
 */
import type Database from 'better-sqlite3';
import { normalizeLangCode, shortLangCode } from '../catalog/tag-terms';
import { catalogVersion, noteFiguresWrite } from '../catalog/catalog-version';
import {
  countingWordUnits,
  countsInWords,
  UNKNOWN_LANGUAGE_KEY,
  WORD_LANGUAGES_KEY,
  type WordUnits,
} from './word-units';

export const BOOK_LANGUAGE_MARK_KIND = 'book-language';

/** Whether a synced record decides books' languages or units: a mark, or one of the settings. */
export const decidesLanguage = (r: { kind: string; id: string }): boolean =>
  r.kind === BOOK_LANGUAGE_MARK_KIND ||
  (r.kind === 'setting' &&
    (r.id === `global:${WORD_LANGUAGES_KEY}` || r.id === `global:${UNKNOWN_LANGUAGE_KEY}`));

/** ISO 639-2's codes that name no language. */
const NO_LANGUAGE = new Set(['und', 'mis', 'mul', 'zxx']);

function tagLanguage(tag: unknown): string | null {
  const code = typeof tag === 'string' ? normalizeLangCode(tag) : null;
  return code && !NO_LANGUAGE.has(code) ? shortLangCode(code) : null;
}

function firstLanguage(json: string | null): string | null {
  if (!json) return null;
  try {
    const tags = JSON.parse(json) as unknown;
    if (Array.isArray(tags))
      for (const tag of tags) {
        const language = tagLanguage(tag);
        if (language) return language;
      }
  } catch {
    // Unreadable: no tag.
  }
  return null;
}

/** `text`: 'ja', 'en', or anything else for "proves nothing". */
export function decideBookLanguage(
  mark: string | null | undefined,
  languages: string | null,
  text: string | null,
): string | null {
  if (mark) return mark;
  if (text === 'ja' || text === 'en') return text;
  return firstLanguage(languages);
}

/** A count (`c`) of a book (`b`) whose text has to be read for its language first. */
export const SQL_TEXT_WANTED = `(c.status = 'ok' AND c.text_language IS NULL
  AND (b.word_count IS NOT NULL OR IFNULL(json_extract(b.languages, '$[0]'), '') <> 'jpn'))`;

interface Row {
  id: string;
  languages: string | null;
  language: string | null;
  word_count: number | null;
  from_pages: number;
  chars: number | null;
  text: string | null;
  text_wanted: number;
  words: number | null;
  failed: number;
}

/** Books looked at in one turn of the event loop. */
const SLICE = 100;

/** The users' marks by book; the newest of two users' is the last word. */
function marksOf(db: Database.Database, bookId?: string): Map<string, string> {
  const rows = db
    .prepare(
      `SELECT id, json_extract(data, '$.language') AS language FROM sync_records
        WHERE user_id IN (SELECT id FROM users) AND kind = '${BOOK_LANGUAGE_MARK_KIND}'
          AND deleted_at IS NULL ${bookId ? 'AND id = ?' : ''} ORDER BY updated_at`,
    )
    .all(...(bookId ? [bookId] : [])) as { id: string; language: string | null }[];
  return new Map(
    rows.flatMap((r) => {
      const language = tagLanguage(r.language);
      return language ? [[r.id, language] as const] : [];
    }),
  );
}

/** One book's language as it is now: what books.language becomes with the next pass. */
export function bookLanguageNow(db: Database.Database, bookId: string): string | null {
  const row = db
    .prepare(
      `SELECT b.languages, c.text_language AS text FROM books b
         LEFT JOIN char_counts c ON c.book_id = b.id WHERE b.id = ?`,
    )
    .get(bookId) as { languages: string | null; text: string | null } | undefined;
  return row ? decideBookLanguage(marksOf(db, bookId).get(bookId), row.languages, row.text) : null;
}

/** Whether the language is settled, or the book's text could still prove another. */
export function languageSettled(db: Database.Database, bookId: string): boolean {
  if (marksOf(db, bookId).has(bookId)) return true;
  const row = db
    .prepare('SELECT text_language AS text FROM char_counts WHERE book_id = ?')
    .get(bookId) as { text: string | null } | undefined;
  return row != null && row.text !== null;
}

/** Whether the user's mark or the book's own text says `language`, not only its tag. */
export function languageProven(db: Database.Database, bookId: string, language: string): boolean {
  if (marksOf(db, bookId).has(bookId)) return true;
  const row = db
    .prepare('SELECT text_language AS text FROM char_counts WHERE book_id = ?')
    .get(bookId) as { text: string | null } | undefined;
  return row?.text === language;
}

export class BookLanguages {
  private seen = '';

  constructor(
    private readonly db: Database.Database,
    /** The word spec whose stored words are current; null when no words are counted. */
    private readonly wordSpec: string | null,
  ) {}

  /**
   * Brings every book's language and word count up to date, a slice at a time; returns how many
   * books changed. Without a change of the catalog, a mark or a setting it looks at no book.
   */
  async refresh(stopped: () => boolean = () => false): Promise<number> {
    const state = this.state();
    if (state === this.seen) return 0;
    const units = countingWordUnits(this.db);
    const marks = marksOf(this.db);
    let after = '';
    let changed = 0;
    for (;;) {
      const rows = this.read('b.id > ? ORDER BY b.id LIMIT ?', after, SLICE);
      changed += this.write(rows, units, marks);
      if (rows.length < SLICE) break;
      after = rows[rows.length - 1].id;
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (stopped()) return changed;
    }
    // What changed while the slices ran (its own writes too) is looked at next time.
    this.seen = state;
    return changed;
  }

  /** One book, right after its count was stored. */
  refreshBook(bookId: string): void {
    this.write(this.read('b.id = ?', bookId), countingWordUnits(this.db), marksOf(this.db, bookId));
  }

  private state(): string {
    const records = this.db
      .prepare(
        `SELECT COUNT(*) AS n, MAX(rev) AS rev FROM sync_records
          WHERE user_id IN (SELECT id FROM users) AND kind = '${BOOK_LANGUAGE_MARK_KIND}'`,
      )
      .get();
    const units = countingWordUnits(this.db);
    return JSON.stringify([catalogVersion(this.db), records, [...units.languages], units.unknown]);
  }

  private read(where: string, ...params: unknown[]): Row[] {
    return this.db
      .prepare(
        `SELECT b.id, b.languages, b.language, b.word_count, b.char_count_ocr AS from_pages,
                b.char_count AS chars,
                c.text_language AS text, IFNULL(${SQL_TEXT_WANTED}, 0) AS text_wanted,
                CASE WHEN c.status = 'ok' AND c.word_spec = ? THEN c.words END AS words,
                c.status IS 'error' AS failed
           FROM books b LEFT JOIN char_counts c ON c.book_id = b.id
          WHERE ${where}`,
      )
      .all(this.wordSpec, ...params) as Row[];
  }

  private write(rows: Row[], units: WordUnits, marks: ReadonlyMap<string, string>): number {
    const changes: { id: string; language: string | null; words: number | null }[] = [];
    for (const r of rows) {
      const mark = marks.get(r.id);
      // Its text comes first: until then everything about it stays.
      const language =
        r.text_wanted && !mark ? r.language : decideBookLanguage(mark, r.languages, r.text);
      const inWords =
        this.wordSpec !== null && countsInWords(units, language, r.from_pages === 1, r.chars);
      const words = inWords && !r.failed ? (r.words ?? r.word_count) : null;
      if (language !== r.language || words !== r.word_count)
        changes.push({ id: r.id, language, words });
    }
    if (changes.length === 0) return 0;
    const update = this.db.prepare(
      'UPDATE books SET language = @language, word_count = @words WHERE id = @id',
    );
    this.db.transaction(() => changes.forEach((c) => update.run(c)))();
    noteFiguresWrite(this.db);
    return changes.length;
  }
}
