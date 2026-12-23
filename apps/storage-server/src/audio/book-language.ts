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
import type Database from 'better-sqlite3';
import { getLibrary, listLibraries, type Library } from '../calibre/libraries';
import { bookLanguageNow } from '../counts/book-languages';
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
}

/** The languages measured so far. Everything not named here is refused, by name. */
export const AUDIO_LANGUAGES: Readonly<Record<string, LanguageEntry>> = {
  ja: { subtitles: { language: null }, tts: true },
  en: { subtitles: { language: 'en' } },
};

export type AudioFeature = keyof LanguageEntry;

/** The first program on the PC that is told a book's language (WORKER_VERSION, gpu-worker). */
export const LANGUAGE_WORKER_VERSION = '1.6.0';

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
  return feature === 'subtitles'
    ? `Your PC can't make subtitles for books in ${name} yet. You can still choose a subtitle file.`
    : `Text-to-speech can't read books in ${name} yet.`;
}

/**
 * The libraries whose folders hold recordings in `language`, the book's own library first when it
 * is one of them. Without any: every library with folders (`matched` false), so a recording can
 * still be suggested.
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
