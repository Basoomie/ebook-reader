/**
 * Stage 2 decisions for one book (WP20b, plan section 4, decided 2026-11-14): what the EPUB's
 * own metadata proposes for each field, with its class (auto / review) and source.
 *
 * Pure functions only: the analysis (stage2.ts), the gate (stage2-gate.ts) and the
 * reproduction of the measurement (scripts/measure-stage2.ts) all run this same code.
 */
import {
  N,
  NA,
  cleanTitle,
  isUnknownName,
  lightNormalize,
  looksLikeImprint,
  looksLikeMojibake,
  normalizeName,
  nfkc,
  pyStrip,
  repeatsItself,
  titleSort,
} from './title-rules';
import { CALIBRE_AUTHOR_WORDS, NAME_MAX_BYTES, calibreNameBytes } from './calibre-names';
import { fitTitle } from './title-fit';
import type { EnFileEvidence } from './en/file-facts';

export { NAME_MAX_BYTES, calibreNameBytes };

export const STAGE2_FIELDS = [
  'title',
  'authors',
  'cover',
  'identifiers',
  'publisher',
  'languages',
  'illustrator',
] as const;
export type Stage2Field = (typeof STAGE2_FIELDS)[number];

/** How a value was decided (applied_values.source). */
export type Stage2Source = 'file-unconfirmed' | 'file' | 'normalize';
/** Which of the decided apply groups a book's title or authors fall in. */
export type ApplyGroup = 'unknown' | 'processed' | 'agree' | 'conflict';

export interface CoverFacts {
  width: number;
  height: number;
  /** 64-bit difference hash as 16 hex digits, or null when it couldn't be computed. */
  dhash: string | null;
}

export interface FileCover extends CoverFacts {
  entry: string;
  mediaType: string;
  bytes: number;
  sha256: string;
}

export interface FileCreator {
  name: string;
  /** MARC relator code (aut, ill, trl, edt …) or null when the file gives none. */
  role: string | null;
}

/** What stage 2 reads from an EPUB (stored as evidence for later stages too). */
export interface FileFacts {
  /** The author field held story text: left out (file-metadata.ts). */
  storyAuthor?: boolean;
  /** The title field was never filled in: no title. */
  placeholderTitle?: boolean;
  title: string | null;
  creators: FileCreator[];
  publishers: string[];
  languages: string[];
  identifiers: string[];
  asin: string | null;
  cover: FileCover | null;
  frontText?: string;
  colophonText?: string;
  /** Stage 3 only (readFileMetadata's `layout` option). */
  layout?: EpubLayout;
  /** English libraries only (part C): what the English rules read beside the fields above. */
  en?: EnFileEvidence;
}

/** Stage 3: how the EPUB is laid out and which images it holds. */
export interface EpubLayout {
  /** The spine's page-progression-direction. */
  pageDirection: string | null;
  /** true = vertical, false = horizontal, null = the file doesn't say. */
  vertical: boolean | null;
  /** Every image entry of the manifest (path in the ZIP, size). */
  images: { entry: string; bytes: number }[];
  /** The declared cover's entry. */
  coverEntry: string | null;
}

/** The book's current Calibre record, as far as stage 2 reads or writes it. */
export interface CalibreFacts {
  title: string;
  titleSort: string | null;
  authors: string[];
  authorSort: string | null;
  tags: string[];
  hasCover: boolean;
  /** Calibre's cover.jpg, when it has one and it could be read. */
  cover: CoverFacts | null;
  identifiers: Record<string, string>;
  publisher: string | null;
  languages: string[];
  /** #illustrator values, or null when the library has no such column. */
  illustrators: string[] | null;
  /** The Google run's marks recorded before stage 5 removed them (marks.ts). */
  marks?: readonly string[];
  /**
   * Fields whose value Calibre holds now was written by a later cleanup stage (stage 4's online
   * sources, the user's edits, …): that value is Calibre's own, not the Google run's, so for that
   * field the book is never treated as "Unknown" or "metadata-processed" (found 2026-11-24: a new
   * analysis would have written 179 file values back over stage 4's, nearly all wrong).
   */
  owned?: readonly Stage2Field[];
  /**
   * English libraries (part C): fields whose value Calibre holds now is the one stage 2 itself
   * wrote. It stands for the file's own value (better rules may write it again); it is never
   * "Calibre's own".
   */
  wroteHere?: readonly Stage2Field[];
  /** The languages are the user's own (user_fields): they say nothing about the other values. */
  languageYours?: boolean;
}

/** Calibre's value of this field came from a later cleanup stage and is still there. */
export const owns = (cal: CalibreFacts, field: Stage2Field) => cal.owned?.includes(field) ?? false;

export interface FieldProposal {
  field: Stage2Field;
  old: unknown;
  new: unknown;
  class: 'auto' | 'review';
  source: Stage2Source;
  group: ApplyGroup | null;
  /** Plain words for the review list / the page. */
  reason: string | null;
  /** Extra values written with this field (title: sort; authors: author_sort). */
  extra?: Record<string, { old: unknown; new: unknown }>;
  /** A title too long for Calibre's names, fitted (title-fit.ts): what it was and how. */
  fit?: TitleFitNote;
  /**
   * R5: corrects another language's edition's value. Stage 2 proposes it even over a value stage
   * 2 itself wrote earlier (its first runs copied these from the files), never over yours.
   */
  corrects?: true;
}

/** How a title too long for Calibre's names was fitted (kept with the proposal's evidence). */
export interface TitleFitNote {
  from: string;
  step: 'cleaned' | 'shortened' | 'cut';
  rules: string[];
}

/** Existing spelling of a shared name (author, publisher, #illustrator), matched ignoring case. */
export type SpellingLookup = (kind: 'author' | 'publisher' | 'illustrator', name: string) => string;
const keepSpelling: SpellingLookup = (_k, n) => n;

export interface Stage2Options {
  /** Calibre matches shared names ignoring case and would rename the shared row (D4). */
  spelling?: SpellingLookup;
  /** dHash distance above which two covers are different pictures (measured: re-encodes 1-5). */
  coverSameDistance?: number;
  /** The file cover is "larger" when its longest side is at least this factor bigger. */
  coverLargerFactor?: number;
  /** The book's Calibre id (its folder name ends with it); unknown = the longest, 6 digits. */
  calibreId?: number;
  /**
   * English libraries: whether another book's file or Calibre record carries this Amazon id
   * (two books carry one id only when they are the same book: the user, 2026-11-28).
   */
  amazonElsewhere?: ((asin: string) => boolean) | null;
}

export const PROCESSED_TAG = 'metadata-processed';
/** Amazon JP identifier key in Calibre. */
export const AMAZON_JP = 'amazon_jp';

/** Calibre's record came from the Google Books run: tagged so, or recorded so (marks.ts). */
export function isProcessed(tags: readonly string[], marks: readonly string[] = []): boolean {
  return [...tags, ...marks].some((t) => t.trim().toLowerCase() === PROCESSED_TAG);
}

export function calibreAuthorsUnknown(authors: readonly string[]): boolean {
  return authors.length === 0 || authors.every((a) => isUnknownName(a));
}

/** The file's author-role creators (`aut` or no role), in file order (measured: role none = aut). */
export function fileAuthors(file: Pick<FileFacts, 'creators'>): string[] {
  return file.creators
    .filter((c) => c.role === null || c.role === 'aut')
    .map((c) => pyStrip(c.name))
    .filter((n) => n !== '');
}

export function fileIllustrators(file: Pick<FileFacts, 'creators'>): string[] {
  return file.creators
    .filter((c) => c.role === 'ill')
    .map((c) => pyStrip(c.name))
    .filter((n) => n !== '');
}

export function hammingHex(a: string | null, b: string | null): number | null {
  if (!a || !b || a.length !== b.length) return null;
  let d = 0;
  for (let i = 0; i < a.length; i += 4) {
    let x = parseInt(a.slice(i, i + 4), 16) ^ parseInt(b.slice(i, i + 4), 16);
    while (x) {
      d += x & 1;
      x >>>= 1;
    }
  }
  return d;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** The title group of the measurement (also used for authors when Calibre is Unknown/processed). */
export function titleGroup(cal: CalibreFacts, file: FileFacts): ApplyGroup {
  if (!owns(cal, 'title')) {
    if (calibreAuthorsUnknown(cal.authors)) return 'unknown';
    if (isProcessed(cal.tags, cal.marks)) return 'processed';
  }
  const names = [...fileAuthors(file), ...cal.authors];
  return N(cleanTitle(file.title, names)) === N(cleanTitle(cal.title, names))
    ? 'agree'
    : 'conflict';
}

export function authorGroup(cal: CalibreFacts, file: FileFacts): ApplyGroup {
  if (!owns(cal, 'authors')) {
    if (calibreAuthorsUnknown(cal.authors)) return 'unknown';
    if (isProcessed(cal.tags, cal.marks)) return 'processed';
  }
  const first = fileAuthors(file)[0];
  if (first === undefined) return 'agree';
  // "Already the same after normalization": Calibre's names are exactly the file's first author.
  const own = new Set(cal.authors.map((a) => NA(normalizeName(a))));
  return own.size === 1 && own.has(NA(normalizeName(first))) ? 'agree' : 'conflict';
}

function normalizedNames(names: readonly string[], spelling: SpellingLookup): string[] {
  const out: string[] = [];
  for (const n of names) {
    const v = spelling('author', normalizeName(n));
    if (v !== '' && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out;
}

function titleProposals(cal: CalibreFacts, file: FileFacts): FieldProposal[] {
  const out: FieldProposal[] = [];
  const names = [...fileAuthors(file), ...cal.authors];
  const group = titleGroup(cal, file);
  const proposal = (
    value: string,
    cls: 'auto' | 'review',
    source: Stage2Source,
    reason: string | null,
  ): FieldProposal => ({
    field: 'title',
    old: cal.title,
    new: value,
    class: cls,
    source,
    group,
    reason,
    extra: { sort: { old: cal.titleSort, new: titleSort(value) } },
  });
  const calClean = looksLikeMojibake(cal.title) ? null : cleanTitle(cal.title, names);
  const normalizeOwn = () => {
    // A later stage's title is left exactly as it wrote it.
    if (owns(cal, 'title')) return;
    if (calClean && calClean !== cal.title) out.push(proposal(calClean, 'auto', 'normalize', null));
  };
  const raw = file.title ?? '';
  const fileClean = cleanTitle(raw, names);
  let fileProblem: string | null = null;
  if (looksLikeMojibake(raw)) fileProblem = "The file's title is garbled (wrong text encoding)";
  else if (fileClean === '') fileProblem = 'The file has no title';
  else if (repeatsItself(fileClean)) fileProblem = REPEAT_REASON;

  if (group === 'unknown' || group === 'processed') {
    if (fileProblem) {
      normalizeOwn();
      if (fileClean !== '' && fileClean !== cal.title) {
        out.push(proposal(fileClean, 'review', 'file-unconfirmed', fileProblem));
      }
    } else if (fileClean !== cal.title) {
      out.push(proposal(fileClean, 'auto', 'file-unconfirmed', null));
    }
  } else if (group === 'agree') {
    normalizeOwn();
  } else {
    normalizeOwn();
    if (!fileProblem && N(fileClean) !== N(calClean ?? cal.title)) {
      out.push(
        proposal(
          fileClean,
          'review',
          'file-unconfirmed',
          "Calibre has its own title, different from the file's",
        ),
      );
    }
  }
  return out;
}

function authorProposals(
  cal: CalibreFacts,
  file: FileFacts,
  spelling: SpellingLookup,
): FieldProposal[] {
  const out: FieldProposal[] = [];
  const group = authorGroup(cal, file);
  const first = fileAuthors(file)[0];
  const proposal = (
    value: string[],
    cls: 'auto' | 'review',
    source: Stage2Source,
    reason: string | null,
  ): FieldProposal => ({
    field: 'authors',
    old: cal.authors,
    new: value,
    class: cls,
    source,
    group,
    reason,
    // Calibre keeps a stale author_sort unless it is sent empty (then it computes its own).
    extra: { author_sort: { old: cal.authorSort, new: '' } },
  });
  const normalizeOwn = () => {
    // A later stage's names are left exactly as it wrote them.
    if (owns(cal, 'authors')) return;
    if (calibreAuthorsUnknown(cal.authors)) return;
    if (cal.authors.some((a) => looksLikeMojibake(a))) return;
    const own = normalizedNames(cal.authors, spelling);
    if (own.length > 0 && !sameList(own, cal.authors)) {
      out.push(proposal(own, 'auto', 'normalize', null));
    }
  };
  let fileProblem: string | null = null;
  if (first === undefined) fileProblem = null;
  else if (isUnknownName(first)) fileProblem = 'The file names its author "Unknown"';
  else if (looksLikeMojibake(first))
    fileProblem = "The file's author is garbled (wrong text encoding)";
  else if (looksLikeImprint(first))
    fileProblem = "The file's author looks like a publisher or label";
  else if (first.includes('&')) fileProblem = "The file's author contains &, which Calibre splits";
  // Seen in the dry run (326 books, 1 of 5 labeled right): author and illustrator in one
  // creator, "あずみ圭/マツモトミツアキ", "原作:志倉千代丸/MAGES./Nitroplus".
  else if (/[/／、，,＆]/u.test(first)) fileProblem = "The file's author holds more than one name";
  // Calibre turns " and " / " with " into two authors (29728 "Tôwa and Huuka Kazabana": the
  // author and the illustrator in one creator; the write then never showed).
  else if (CALIBRE_AUTHOR_WORDS.test(first))
    fileProblem = `The file's author holds more than one name ("and" or "with", which Calibre splits)`;

  if (first === undefined) {
    normalizeOwn();
    return out;
  }
  const fileValue = normalizedNames([first], spelling);
  if (group === 'unknown' || group === 'processed') {
    if (fileProblem) {
      normalizeOwn();
      if (!isUnknownName(first) && !sameList(fileValue, cal.authors)) {
        out.push(proposal(fileValue, 'review', 'file-unconfirmed', fileProblem));
      }
    } else if (!sameList(fileValue, cal.authors)) {
      out.push(proposal(fileValue, 'auto', 'file-unconfirmed', null));
    }
  } else if (group === 'agree') {
    normalizeOwn();
  } else {
    normalizeOwn();
    if (!fileProblem) {
      out.push(
        proposal(
          fileValue,
          'review',
          'file-unconfirmed',
          "Calibre has its own author, different from the file's",
        ),
      );
    }
  }
  return out;
}

export function coverProposal(
  cal: CalibreFacts,
  file: FileFacts,
  o: Required<Stage2Options>,
): FieldProposal | null {
  const fc = file.cover;
  if (!fc) return null;
  const make = (reason: string): FieldProposal => ({
    field: 'cover',
    old: cal.hasCover
      ? {
          width: cal.cover?.width ?? null,
          height: cal.cover?.height ?? null,
          dhash: cal.cover?.dhash ?? null,
        }
      : null,
    new: {
      sha256: fc.sha256,
      width: fc.width,
      height: fc.height,
      mediaType: fc.mediaType,
      bytes: fc.bytes,
    },
    class: 'auto',
    source: 'file',
    group: null,
    reason,
  });
  if (!cal.hasCover) return make('Calibre has no cover');
  const cc = cal.cover;
  if (!cc) return null; // Calibre lists a cover we couldn't read: leave it.
  const longest = (c: CoverFacts) => Math.max(c.width, c.height);
  if (longest(fc) >= longest(cc) * o.coverLargerFactor) return make("The file's cover is larger");
  if (isProcessed(cal.tags, cal.marks) && !owns(cal, 'cover')) {
    const d = hammingHex(fc.dhash, cc.dhash);
    if (d !== null && d > o.coverSameDistance)
      return make("Calibre's cover is a different picture");
  }
  return null;
}

/** ASIN forms seen in files: a bare B0…, urn:asin:…, ASIN:…, mobi-asin:…, amazon:… */
export function asinFromIdentifiers(ids: readonly string[]): string | null {
  for (const raw of ids) {
    const s = nfkc(raw).trim();
    const m =
      /^(?:urn:)?(?:asin|mobi-asin|amazon|amazon_jp)[:\s]+([A-Z0-9]{10})$/i.exec(s) ??
      /^(B0[A-Z0-9]{8})$/i.exec(s);
    if (m && /^B0[A-Z0-9]{8}$/i.test(m[1])) return m[1].toUpperCase();
  }
  return null;
}

function identifierProposal(cal: CalibreFacts, file: FileFacts): FieldProposal | null {
  const next: Record<string, string> = { ...cal.identifiers };
  let cls: 'auto' | 'review' = 'auto';
  const reasons: string[] = [];
  const asin = file.asin;
  const current = cal.identifiers[AMAZON_JP];
  if (asin && !(current && current.toUpperCase() === asin)) {
    next[AMAZON_JP] = asin;
    if (current) {
      cls = 'review';
      reasons.push(`Calibre already has another Amazon JP id (${current})`);
    }
  }
  // R5: another language's edition's ISBN gives way to the file's own Japanese ISBN; with none in
  // the file it is taken off when it is a Chinese or Korean edition's, else reviewed.
  const other = otherLanguageEdition(cal, file);
  const isbn = cal.identifiers.isbn;
  let corrects = false;
  if (other && isbn && !/^9784/.test(isbn.replace(/[-\s]/g, ''))) {
    corrects = true;
    const own = fileJapaneseIsbn(file);
    if (own) next.isbn = own;
    else {
      delete next.isbn;
      if (!ZH_KO_ISBN.test(isbn.replace(/[-\s]/g, ''))) {
        cls = 'review';
        reasons.push(`${OTHER_EDITION}; the file names no Japanese ISBN`);
      }
    }
  }
  if (JSON.stringify(next) === JSON.stringify(cal.identifiers)) return null;
  return {
    field: 'identifiers',
    old: cal.identifiers,
    new: next,
    class: cls,
    source: 'file',
    group: null,
    reason: reasons.length ? reasons.join('; ') : null,
    ...(corrects ? { corrects: true as const } : {}),
  };
}

/** ISO 639-1 → the 639-2 codes calibre stores. */
const LANGS: Record<string, string> = {
  ja: 'jpn',
  en: 'eng',
  zh: 'zho',
  ko: 'kor',
  fr: 'fra',
  de: 'deu',
};
export function calibreLanguage(code: string): string | null {
  const c = code.trim().toLowerCase().split(/[-_]/)[0];
  if (!c) return null;
  if (c.length === 3) return c;
  return LANGS[c] ?? null;
}

// ------------------------------------------------- R5: another language's edition (series audit)

/** The ISBN registration groups of Chinese and Korean editions (978-957/986/626, 978-7, 978-89, 979-11). */
const ZH_KO_ISBN = /^(?:978957|978986|978626|9787|97889|97911)/;

/**
 * The book's own text is Japanese (R5, series audit 2026-12-03), read from its front matter and
 * colophon (40 letters or more): Chinese and Japanese letters are at least 20 % of the letters and
 * kana at least 10 % of those. Measured on the 931 books of japanese-library whose Calibre ISBN,
 * publisher or language is another edition's (m19): every Japanese text 14 % kana or more of its
 * CJK letters (金閣寺, 究極のお伊勢参り: kanji-heavy), Chinese translations 0 % (狼と香辛料XXI: 0 of
 * 1,203), English translations under 1 % CJK letters. The declared language is not read: converters
 * write wrong ones.
 */
export function japaneseText(file: FileFacts): boolean {
  const n = scriptCounts(file);
  return n.letters >= 40 && n.cjk >= n.letters * 0.2 && n.kana >= n.cjk * 0.1;
}

/** The letters of the book's front matter and colophon by script. */
function scriptCounts(file: FileFacts): {
  letters: number;
  cjk: number;
  kana: number;
  latin: number;
} {
  const n = { letters: 0, cjk: 0, kana: 0, latin: 0 };
  for (const ch of `${file.frontText ?? ''}${file.colophonText ?? ''}`) {
    if (!/\p{L}/u.test(ch)) continue;
    n.letters++;
    if (/\p{Script=Hiragana}|\p{Script=Katakana}/u.test(ch)) {
      n.kana++;
      n.cjk++;
    } else if (/\p{Script=Han}/u.test(ch)) n.cjk++;
    else if (/\p{Script=Latin}/u.test(ch)) n.latin++;
  }
  return n;
}

/**
 * The text is in large part Latin letters (40 % or more of its front matter and colophon): the
 * language Calibre has is kept after Japanese (ShINC's photo books, IBC's 対訳 readers).
 */
function muchLatin(file: FileFacts): boolean {
  const n = scriptCounts(file);
  return n.letters > 0 && n.latin >= n.letters * 0.4;
}

/** A publisher's name compared without width, case, spaces and 株式会社. */
function publisherKey(name: string): string {
  return nfkc(name)
    .toLowerCase()
    .replace(/株式会社|\(株\)|㈱|[\s・]/gu, '');
}

/** An ISBN-10 as ISBN-13. */
function isbn13(ten: string): string {
  const core = `978${ten.slice(0, 9)}`;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(core[i]) * (i % 2 === 0 ? 1 : 3);
  return `${core}${(10 - (sum % 10)) % 10}`;
}

/** The Japanese (978-4) ISBN the file's own identifiers give, or null. */
export function fileJapaneseIsbn(file: FileFacts): string | null {
  for (const raw of file.identifiers) {
    const s = nfkc(raw)
      .replace(/^(?:urn:)?isbn[:\s]*/i, '')
      .replace(/[-\s]/g, '');
    if (/^9784\d{9}$/.test(s)) return s;
    if (/^4\d{8}[\dX]$/i.test(s)) return isbn13(s);
  }
  return null;
}

/**
 * Calibre's metadata is another language's edition of this Japanese book (R5): its language names
 * no Japanese, or its ISBN is a Chinese or Korean edition's. Calibre's Google run took a
 * translation's record (台灣角川 終物語, Yen Press Re:ゼロ, Scholastic ハリー・ポッター). Pottermore's and
 * KDP's own ISBNs (978-1, 979-8) on a book Calibre has as Japanese are never this.
 */
function otherLanguageEdition(cal: CalibreFacts, file: FileFacts): 'language' | 'isbn' | null {
  if (!japaneseText(file)) return null;
  if (!cal.languageYours && cal.languages.length > 0 && !cal.languages.includes('jpn'))
    return 'language';
  const isbn = cal.identifiers.isbn;
  if (isbn && ZH_KO_ISBN.test(isbn.replace(/[-\s]/g, ''))) return 'isbn';
  return null;
}

const OTHER_EDITION = "Calibre's metadata is another language's edition of this Japanese book";

function publisherProposal(
  cal: CalibreFacts,
  file: FileFacts,
  spelling: SpellingLookup,
): FieldProposal | null {
  const raw = file.publishers.map((p) => pyStrip(p)).find((p) => p !== '' && !looksLikeMojibake(p));
  if (cal.publisher && cal.publisher.trim() !== '') {
    // R5: another language's edition's publisher gives way to the file's own; with none in the
    // file its removal is reviewed (absence is no evidence).
    if (!otherLanguageEdition(cal, file)) return null;
    // Calibre's publisher is the book's own when it is the file's, width, case and 株式会社 aside
    // (株式会社ＫＡＤＯＫＡＷＡ). Not when the text merely names it: a list of the author's other
    // books does (ねじまき鳥クロニクル names 講談社; its publisher is 新潮社).
    if (raw && publisherKey(raw) === publisherKey(cal.publisher)) return null;
    // With no publisher in the file, a name in kana is a Japanese publisher's: left as it is
    // (アイビーシーパブリッシング's ドラキュラ translation).
    if (!raw && /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(cal.publisher)) return null;
    const own = raw ? spelling('publisher', lightNormalize(raw)) : null;
    if (own === cal.publisher) return null;
    return {
      field: 'publisher',
      old: cal.publisher,
      new: own,
      class: own ? 'auto' : 'review',
      source: 'file',
      group: null,
      reason: own ? null : `${OTHER_EDITION}; the file names no publisher`,
      corrects: true,
    };
  }
  if (!raw) return null;
  const value = spelling('publisher', lightNormalize(raw));
  return {
    field: 'publisher',
    old: cal.publisher,
    new: value,
    class: 'auto',
    source: 'file',
    group: null,
    reason: null,
  };
}

function languageProposal(cal: CalibreFacts, file: FileFacts): FieldProposal | null {
  // R5: a Japanese text Calibre has in another language is Japanese (the old language kept after
  // it when much of the text is Latin letters: a bilingual book loses nothing).
  if (otherLanguageEdition(cal, file) === 'language')
    return {
      field: 'languages',
      old: cal.languages,
      new: muchLatin(file) ? ['jpn', ...cal.languages] : ['jpn'],
      class: 'auto',
      source: 'file',
      group: null,
      reason: null,
      corrects: true,
    };
  if (cal.languages.length > 0) return null;
  let langs = [...new Set(file.languages.map(calibreLanguage).filter((l): l is string => !!l))];
  // Cleanup leftovers, item 5: an empty language is filled from the file's declared one, but a
  // Japanese text the file declares another language is Japanese, as R5 decides by the text's own
  // characters (the declared language kept after it when much of the text is Latin letters).
  if (langs.length > 0 && japaneseText(file) && !langs.includes('jpn'))
    langs = muchLatin(file) ? ['jpn', ...langs] : ['jpn'];
  if (langs.length === 0) return null;
  return {
    field: 'languages',
    old: cal.languages,
    new: langs,
    class: 'auto',
    source: 'file',
    group: null,
    reason: null,
  };
}

function illustratorProposal(
  cal: CalibreFacts,
  file: FileFacts,
  spelling: SpellingLookup,
): FieldProposal | null {
  if (cal.illustrators === null || cal.illustrators.length > 0) return null;
  const names: string[] = [];
  for (const n of fileIllustrators(file)) {
    const v = spelling('illustrator', normalizeName(n));
    if (v && !names.some((x) => x.toLowerCase() === v.toLowerCase()) && !v.includes(','))
      names.push(v);
  }
  if (names.length === 0) return null;
  return {
    field: 'illustrator',
    old: [],
    new: names,
    class: 'auto',
    source: 'file',
    group: null,
    reason: null,
  };
}

export const REPEAT_REASON = "The file's title says itself twice (series name added)";
export const LONG_AUTHOR_REASON =
  "The first author alone is too long for a folder name in Calibre's library";

/**
 * Every write makes Calibre rename the book's folder and file from its title and first author
 * (lessons 2). When those names would be too long for the disk, the title is fitted (cleaned,
 * shortened or cut: title-fit.ts) instead of going to review: the title change stage 2 proposes,
 * or Calibre's own title when stage 2 proposes none. A title that fits is never touched (user,
 * 2026-11-22). A first author too long on its own is bad data: that author change goes to review,
 * and with Calibre's own first author too long nothing is fitted (review, as before).
 */
export function keepNamesShort(
  cal: CalibreFacts,
  file: FileFacts,
  out: FieldProposal[],
  calibreId: number,
  group: (cal: CalibreFacts, file: FileFacts) => ApplyGroup = titleGroup,
): void {
  const first = () => (valueAfterAuto('authors', cal, out) as string[])[0] ?? 'Unknown';
  const bytes = () =>
    calibreNameBytes(calibreId, valueAfterAuto('title', cal, out) as string, first());
  const anyLong = out.some(
    (p) =>
      p.field === 'title' && calibreNameBytes(calibreId, p.new as string, first()) > NAME_MAX_BYTES,
  );
  if (bytes() <= NAME_MAX_BYTES && !anyLong) return;
  const longReason = (n: number) =>
    `Too long for a folder name in Calibre's library (${n} bytes; the disk takes ${NAME_MAX_BYTES})`;
  if (calibreNameBytes(calibreId, '', first()) > NAME_MAX_BYTES) {
    for (const p of out) {
      if (p.field !== 'authors' || p.class !== 'auto') continue;
      p.class = 'review';
      p.reason = LONG_AUTHOR_REASON;
    }
  }
  const author = first();
  if (calibreNameBytes(calibreId, '', author) > NAME_MAX_BYTES) {
    const n = bytes();
    for (const p of out) {
      if (p.field !== 'title' || p.class !== 'auto') continue;
      p.class = 'review';
      p.reason = longReason(n);
    }
    return;
  }
  const authors = [...new Set([...fileAuthors(file), ...cal.authors])];
  const fit = (p: FieldProposal) => {
    const from = p.new as string;
    const f = fitTitle(from, { calibreId, firstAuthor: author, authors });
    if (f.step === 'none' || f.step === 'author_too_long') return f;
    p.new = f.title;
    p.extra = { ...(p.extra ?? {}), sort: { old: cal.titleSort, new: titleSort(f.title) } };
    p.fit = { from, step: f.step, rules: f.rules };
    return f;
  };
  // Every title change whose value is too long carries the fitted value (one in review too, so
  // that approving it writes a title the disk takes); a title said twice that the fit made whole
  // is no longer a problem.
  for (const p of out) {
    if (p.field !== 'title') continue;
    if (calibreNameBytes(calibreId, p.new as string, author) <= NAME_MAX_BYTES) continue;
    const f = fit(p);
    if (p.class === 'review' && p.reason === REPEAT_REASON && f.rules.includes('repeat')) {
      p.class = 'auto';
      p.reason = null;
    }
  }
  if (bytes() <= NAME_MAX_BYTES) return;
  // No automatic title change: Calibre's own title is fitted.
  const own: FieldProposal = {
    field: 'title',
    old: cal.title,
    new: cal.title,
    class: 'auto',
    source: 'normalize',
    group: group(cal, file),
    reason: null,
    extra: { sort: { old: cal.titleSort, new: titleSort(cal.title) } },
  };
  fit(own);
  if (own.new !== cal.title) out.push(own);
}

/** Every change stage 2 proposes for one book. */
export function proposeStage2(
  cal: CalibreFacts,
  file: FileFacts,
  options: Stage2Options = {},
): FieldProposal[] {
  const o: Required<Stage2Options> = {
    spelling: options.spelling ?? keepSpelling,
    coverSameDistance: options.coverSameDistance ?? 5,
    coverLargerFactor: options.coverLargerFactor ?? 1.1,
    calibreId: options.calibreId ?? 999999,
    amazonElsewhere: null,
  };
  const out: FieldProposal[] = [
    ...titleProposals(cal, file),
    ...authorProposals(cal, file, o.spelling),
  ];
  for (const p of [
    coverProposal(cal, file, o),
    identifierProposal(cal, file),
    publisherProposal(cal, file, o.spelling),
    languageProposal(cal, file),
    illustratorProposal(cal, file, o.spelling),
  ]) {
    if (p) out.push(p);
  }
  keepNamesShort(cal, file, out, o.calibreId);
  return out;
}

/**
 * The value a field will have in Calibre once every auto proposal is applied (the gate scores
 * this), or Calibre's current value when nothing auto touches it.
 */
export function valueAfterAuto(
  field: 'title' | 'authors',
  cal: CalibreFacts,
  proposals: FieldProposal[],
): unknown {
  const auto = proposals.filter((p) => p.field === field && p.class === 'auto');
  const last = auto[auto.length - 1];
  if (last) return last.new;
  return field === 'title' ? cal.title : cal.authors;
}
