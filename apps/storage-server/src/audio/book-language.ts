/**
 * What the audiobook features do with a book's language (docs/design/audiobook-languages.md;
 * how a language is added: docs/design/adding-an-audiobook-language.md).
 *
 * - The language is the book's own, never its Calibre library's (the user: "never rely on the
 *   calibre library"): the user's mark, else Calibre's tag unless the text proves another, else
 *   the setting "Books with no known language".
 * - The folders are those of the libraries whose recordings are in that language.
 * - A feature that can't work for a language yet refuses and says so. It never runs as Japanese.
 */
import { canonicalTags, namesJson } from '../cleanup/stage5/tag-names';
import type Database from 'better-sqlite3';
import { getLibrary, listLibraries, type Library } from '../calibre/libraries';
import { bookLanguageNow, languageProven } from '../counts/book-languages';
import {
  DEFAULT_UNKNOWN_LANGUAGE,
  primaryLanguage,
  UNKNOWN_LANGUAGE_KEY,
} from '../counts/word-units';
import { globalSetting } from '../sync/global-setting';

/** What makes a book's subtitles on the PC: SubPlz's usual command, or its recognition. */
export type SubtitleMaker = { language: string | null };

interface LanguageEntry {
  /** null: SubPlz as it always ran (Japanese); a code: what is given to its `--language`. */
  subtitles?: SubtitleMaker;
  /** The PC's voices, sentence and dialogue rules can read it. */
  tts?: true;
  /** The PC can work out who speaks in it (voices per character). */
  speakers?: true;
}

/** The languages measured so far. Everything not named here is refused, by name. */
export const AUDIO_LANGUAGES: Readonly<Record<string, LanguageEntry>> = {
  ja: { subtitles: { language: null }, tts: true, speakers: true },
  en: { subtitles: { language: 'en' }, tts: true, speakers: true },
};

export type AudioFeature = keyof LanguageEntry;

/** The first program on the PC that is told a book's language (WORKER_VERSION, gpu-worker). */
export const LANGUAGE_WORKER_VERSION = '1.6.0';

/** The languages the PC's voices can read, Japanese first. */
export function voiceLanguages(): string[] {
  return Object.keys(AUDIO_LANGUAGES).filter((l) => canDo(l, 'tts'));
}

/** The first program on the PC with voices for languages other than Japanese. */
export const VOICE_LANGUAGE_WORKER_VERSION = '1.8.0';
/** The first with their described voices and with models the user added. */
export const VOICE_MODELS_WORKER_VERSION = '1.10.0';

/** The book's language as a short code ('ja', 'en', 'grc'). */
export function audioLanguage(db: Database.Database, userId: string, bookId: string): string {
  return (
    bookLanguageNow(db, bookId) ??
    (primaryLanguage(globalSetting(db, userId, UNKNOWN_LANGUAGE_KEY)) || DEFAULT_UNKNOWN_LANGUAGE)
  );
}

export function canDo(language: string, feature: AudioFeature): boolean {
  return AUDIO_LANGUAGES[language]?.[feature] !== undefined;
}

/** "English", "Ancient Greek"; the code itself when it has no name. */
export function languageLabel(language: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(language) ?? language;
  } catch {
    return language;
  }
}

/** Why `feature` can't be used for a book in `language`; null when it can. */
export function whyNot(language: string, feature: AudioFeature): string | null {
  if (canDo(language, feature)) return null;
  const name = languageLabel(language);
  if (feature === 'subtitles')
    return `Your PC can't make subtitles for books in ${name} yet. You can still choose a subtitle file.`;
  return feature === 'speakers'
    ? `Your PC can't work out who speaks in books in ${name} yet.`
    : `Text-to-speech can't read books in ${name} yet.`;
}

/**
 * The libraries whose folders hold recordings in `language`, the book's own library first when it
 * is one of them. Without any: every library with folders (`matched` false).
 */
export function audioLibraries(
  db: Database.Database,
  language: string,
  bookId?: string,
): { libraries: Library[]; matched: boolean } {
  const all = listLibraries(db).filter((l) => l.audioDir || l.srtArchivePath);
  const own = bookId
    ? (db.prepare('SELECT library_id FROM books WHERE id = ?').get(bookId) as
        | { library_id: string }
        | undefined)
    : undefined;
  const inLanguage = all
    .filter((l) => primaryLanguage(l.language) === language)
    .sort((a, b) => Number(b.id === own?.library_id) - Number(a.id === own?.library_id));
  return inLanguage.length > 0
    ? { libraries: inLanguage, matched: true }
    : { libraries: all, matched: false };
}

/**
 * What is suggested for a book: `rank` over its language's folders, by its language's rules.
 * - Where the language has no folder, or only a tag says it (the text not read yet, or too short
 *   to prove anything), the other folders are looked in too, but only for this very title or
 *   volume, so a wrong tag hides nothing.
 * - A picture-only book gets only this very title or volume too: a scanned novel finds its
 *   recording, an art book of a series doesn't get the series' novels.
 */
export function suggestions<T extends { score: number; tier: string }>(
  db: Database.Database,
  language: string,
  bookId: string,
  rank: (libraries: Library[], by: string) => T[],
): T[] {
  const pictures = picturesOnly(db, bookId);
  if (pictures === 'manga') return [];
  const { title } = db.prepare('SELECT title FROM books WHERE id = ?').get(bookId) as {
    title: string;
  };
  // An art book of a series has its title too, but no volume of its own.
  const byVolume = !pictures || /[0-9０-９]/.test(title);
  const same = (list: T[]) =>
    list.filter((s) => SAME_BOOK.has(s.tier) || (byVolume && (s.score === 80 || s.score === 70)));
  const { libraries, matched } = audioLibraries(db, language, bookId);
  const found = matched ? rank(libraries, language) : [];
  if (found.length > 0 || (matched && languageProven(db, bookId, language)))
    return pictures ? same(found) : found;
  // Each folder by the rules of its own recordings' language (English: also the author).
  const seen = new Set(matched ? libraries.map((l) => l.id) : []);
  const others = listLibraries(db)
    .filter((l) => (l.audioDir || l.srtArchivePath) && !seen.has(l.id))
    .flatMap((l) => rank([l], primaryLanguage(l.language)));
  return same(others).sort((a, b) => b.score - a.score);
}

/** match.ts: the title itself; its scores 80 and 70 are a title or series whose volume agrees. */
const SAME_BOOK: ReadonlySet<string> = new Set(['exact', 'loose']);

/** Under this many letters of its own a book tagged as pictures has no text to follow. */
const TEXT_LETTERS = 5000;

/**
 * 'manga': no text a recording could follow, and a novel's recording with its title is another
 * work. 'images': tagged '画像のみ' (a scanned novel, an art book). null: a book of text, also
 * one tagged wrongly whose file holds a book's worth of it (char_count_ocr: read off pages).
 */
export function picturesOnly(db: Database.Database, bookId: string): 'manga' | 'images' | null {
  const tags = db
    .prepare(
      `SELECT t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id JOIN books b ON b.id = bt.book_id
        WHERE bt.book_id = ? AND t.name IN (SELECT value FROM json_each(?))
          AND (IFNULL(b.char_count, 0) < ${TEXT_LETTERS} OR b.char_count_ocr = 1)`,
    )
    .pluck()
    .all(bookId, namesJson('マンガ', 'Manga', '画像のみ', 'Image only')) as string[];
  if (tags.length === 0) return null;
  return canonicalTags(tags).some((t) => t === 'マンガ' || t === 'Manga') ? 'manga' : 'images';
}

/** Where an audiobook made for a book in `language` goes: that language's own folder only. */
export function audioFolderLibrary(
  db: Database.Database,
  language: string,
  bookId: string,
): Library | null {
  const { libraries, matched } = audioLibraries(db, language, bookId);
  const lib = matched ? libraries.find((l) => l.audioDir) : undefined;
  return lib ? getLibrary(db, lib.id) : null;
}

/**
 * A library's subtitle folder: the one set for it, else `<audio folder>-srt` beside its audio
 * folder (as `-generated` and `-merged`), made when the first subtitles are.
 */
export function subtitleDir(lib: Pick<Library, 'audioDir' | 'srtArchivePath'>): string | null {
  if (lib.srtArchivePath) return lib.srtArchivePath;
  return lib.audioDir ? `${lib.audioDir.replace(/\/+$/, '')}-srt` : null;
}
