/**
 * English books part E: stage 4's AI check for English books (setup E on the shared framework,
 * like the Japanese stage 4's, ai-prompt.ts beside it). Its own stage key, prompt, tasks and
 * versions: nothing here is used for a Japanese library, and nothing Japanese is used here but
 * the framework's language-free blocks (never invent, confidence).
 *
 * The models read one book's evidence: Calibre's record, the file's own metadata, the text of its
 * front and copyright pages, and the records part D's rules judged to be this book (with the
 * people each credits and the role it names, and the store's categories). They answer the six
 * fields of the plan's stage-4 bars (title, authors, illustrators, series and number, format,
 * edition kind) and the publisher, which is only scored (the user's answers, 2026-12-06).
 *
 * Pure.
 */
import { evidenceForm } from '../../../ai/evidence-check';
import type { AiStageSpec } from '../../../ai/types';
import { CONFIDENCE_RULE, NEVER_INVENT_RULE, systemPrompt } from '../../ai-decide/prompt-blocks';
import type { AiField } from '../../ai-decide/types';
import { nameKeyEn, normEn, tidySpaces, titleKeyEn } from '../../en/text';
import type { EnInputs } from './inputs';
import type { EnRecord } from './parse';
import { cleanSeriesName, sq, type EnHeard } from './rules';

/** Raised whenever the prompt, the evidence text or the schema changes. */
export const EN4_PROMPT_VERSION = 'calibre4en-v1';
/** Raised when the evidence object's shape changes (the stored items are rebuilt). */
export const EN4_EVIDENCE_VERSION = 1;
/** The stage key of the questions and the decided values (ai_items, ai_requests, ai_values). */
export const EN4_AI_STAGE = 'calibre4en';

/** The front and copyright pages' text the models read (characters). */
export const EN4_PAGES_CHARS = 5000;
/** The right records the models read (the rules' order: ids first). */
export const EN4_RECORDS = 8;

const INTRO = `You check metadata for an English ebook library (mostly nonfiction, novels, some translated Japanese
light novels). You get evidence about ONE EPUB file: its current Calibre record (it may be wrong), the
file's own metadata, the text of its first pages and copyright page, and records from Open Library,
Google Books, Amazon.com, Goodreads, J-Novel Club and RanobeDB that rules judged to be this book. A
record may still be another edition, another volume, an omnibus or a different book with the same name.`;

const RULES = [
  "- Title: the book's title as its title page prints it, with the subtitle the title page prints " +
    'right after it (12 Rules for Life: An Antidote to Chaos). Leave out what is not part of the ' +
    'printed title: edition notes (Kindle Edition, Illustrated, Deluxe Edition, Revised Edition, 2nd ' +
    'Edition), store notes, a series name in brackets ("(The Empyrean Book 1)"), "A Novel", an author ' +
    'name, a file name. A light novel keeps its volume as printed (Kunon the Sorcerer Can See, Vol. 3).',
  '- Authors: the writers of this book, as the book prints their names (First Last). Translators, ' +
    'editors, illustrators, artists, foreword or introduction writers, narrators, publishers and ' +
    'companies are NOT authors. The creator of an original work this book adapts is not its author ' +
    'unless the book credits them as an author.',
  '- Illustrators: the people credited for illustrations, art or the cover made for this book ' +
    '("illustrated by", Illustrator, Artist, Cover art). An author is not an illustrator unless a ' +
    'record or the book credits them for the art too. Translators, photographers of reproduced ' +
    'photos and old artworks reproduced in the book are not illustrators. Empty list if nobody is ' +
    'credited for art.',
  '- Series: the name of the series this book belongs to as published, or null for a standalone. A ' +
    "publisher's line or imprint (Penguin Classics, Oxford World's Classics) is not a series. A store " +
    'list of "books by this author" is not a series.',
  "- Series index: this book's number in the series as the book prints it, else as the store's own " +
    'series list gives it (decimals allowed: 0.5, 9.5). null when not in a series. An omnibus or box ' +
    'set of several volumes has no number (null).',
  '- Format: "light novel" for translated Japanese light novels (prose with anime-style illustrations, ' +
    'usually from J-Novel Club, Yen Press, Seven Seas, Cross Infinite World, Airship); "novel" for other ' +
    'fiction in prose (short stories and plays too); "nonfiction"; "manga" for comics and graphic ' +
    'novels; "image-only" for books that are almost all pictures with little text (art books, drawing ' +
    'courses, picture books) and are not comics.',
  '- Edition kind: "full" (the whole book), "sample" (a free preview or excerpt), "bonus" (a short ' +
    'bonus story given with another book), "special edition" (an enhanced, deluxe, annotated, ' +
    'illustrated or anniversary edition, or one with added material such as a study guide), ' +
    '"omnibus" (several books in one: box sets, "3 Books in 1", a trilogy in one volume, collected ' +
    'works).',
  '- Publisher: the publisher or imprint printed in THIS book (its title page or copyright page), as ' +
    'printed (Penguin Books, not a group name such as Penguin Random House). null when the book ' +
    'prints none.',
];

const ANSWER = `Answer with ONLY this JSON object, no prose:
{"title": str, "authors": [str], "illustrators": [str], "series": str|null, "series_index": number|null,
 "format": str, "edition_kind": str, "publisher": str|null,
 "confidence": {"title": "high|low", "authors": "high|low", "illustrators": "high|low",
                "series": "high|low", "series_index": "high|low", "format": "high|low",
                "edition_kind": "high|low", "publisher": "high|low"}}`;

export const EN4_SYSTEM = systemPrompt({
  intro: INTRO,
  rules: RULES,
  answerFormat: ANSWER,
  // The Japanese name-form and volume-marker blocks don't apply to English books.
  shared: [NEVER_INVENT_RULE, CONFIDENCE_RULE],
});

export const EN_FORMATS = ['light novel', 'novel', 'nonfiction', 'manga', 'image-only'] as const;
export const EN_KINDS = ['full', 'sample', 'bonus', 'special edition', 'omnibus'] as const;

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] });
const conf = { type: 'string', enum: ['high', 'low'] };
const CONF_KEYS = [
  'title',
  'authors',
  'illustrators',
  'series',
  'series_index',
  'format',
  'edition_kind',
  'publisher',
];

export const EN4_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'title',
    'authors',
    'illustrators',
    'series',
    'series_index',
    'format',
    'edition_kind',
    'publisher',
    'confidence',
  ],
  properties: {
    title: nullable({ type: 'string' }),
    authors: nullable({ type: 'array', items: { type: 'string' } }),
    illustrators: nullable({ type: 'array', items: { type: 'string' } }),
    series: nullable({ type: 'string' }),
    series_index: nullable({ type: 'number' }),
    format: nullable({ type: 'string', enum: [...EN_FORMATS] }),
    edition_kind: nullable({ type: 'string', enum: [...EN_KINDS] }),
    publisher: nullable({ type: 'string' }),
    confidence: {
      type: 'object',
      additionalProperties: false,
      required: CONF_KEYS,
      properties: Object.fromEntries(CONF_KEYS.map((k) => [k, conf])),
    },
  },
};

// ---------------------------------------------------------------------------------------------
// the evidence object (kept in ai_items, so an upgrade asks without reading anything again)

export interface En4AiRecord {
  source: string;
  /** How it was reached: by the book's own ISBN or Kindle id, an id another record gave, a search. */
  via: string;
  title: string;
  people: { name: string; role: string }[];
  series: string;
  number: string;
  publisher: string;
  format: string;
  categories: string[];
}

export interface En4AiEvidence {
  v: number;
  calibre: {
    title: string;
    authors: string[];
    series: string | null;
    seriesIndex: number | null;
    illustrators: string[] | null;
    publisher: string | null;
  };
  file: {
    title: string | null;
    creators: { name: string; role: string | null }[];
    publishers: string[];
    isbns: string[];
    asin: string | null;
    series: string | null;
    chars: number | null;
    images: number | null;
  };
  pages: string;
  records: En4AiRecord[];
}

/** Calibre's record as the evidence shows it. */
export interface En4CalibreRecord {
  title: string;
  authors: string[];
  series: string | null;
  seriesIndex: number | null;
  illustrators: string[] | null;
  publisher: string | null;
}

const VIA: Record<string, string> = {
  isbn: "by the book's ISBN",
  asin: "by the book's Kindle id",
  id: 'by an id another record gave',
  search: 'by a title search',
};

const SOURCE: Record<string, string> = {
  openlibrary: 'Open Library (edition)',
  'openlibrary-search': 'Open Library (search)',
  google: 'Google Books',
  goodreads: 'Goodreads',
  'amazon-dp': 'Amazon.com (product page)',
  'amazon-search': 'Amazon.com (search result)',
  jnovel: 'J-Novel Club',
  ranobedb: 'RanobeDB',
};

/** The people a record credits, with roles where it names them (else as authors). */
function peopleOf(r: EnRecord): { name: string; role: string }[] {
  if (r.credits?.length) return r.credits.map((c) => ({ name: c.name, role: c.role || '' }));
  return r.authors.map((name) => ({ name, role: r.noPeople ? '' : 'Author' }));
}

/** One book's evidence: its inputs (part D), its right records, Calibre's record, its text size. */
export function en4Evidence(x: {
  inputs: EnInputs;
  heard: readonly EnHeard[];
  calibre: En4CalibreRecord;
  creators: { name: string; role: string | null }[];
  text: { chars: number | null; images: number | null } | null;
}): En4AiEvidence {
  const f = x.inputs.facts;
  const pages = f.pages.map((p) => tidySpaces(p)).filter((p) => p !== '');
  let text = '';
  for (const p of pages) {
    if (text.length >= EN4_PAGES_CHARS) break;
    text += (text ? '\n---\n' : '') + p;
  }
  return {
    v: EN4_EVIDENCE_VERSION,
    calibre: {
      title: x.calibre.title,
      authors: [...x.calibre.authors],
      series: x.calibre.series,
      seriesIndex: x.calibre.seriesIndex,
      illustrators: x.calibre.illustrators ? [...x.calibre.illustrators] : null,
      publisher: x.calibre.publisher,
    },
    file: {
      title: f.fileTitle,
      creators: x.creators.map((c) => ({ name: c.name, role: c.role ?? null })),
      publishers: [...f.filePublishers],
      isbns: f.fileIsbns.map((i) => i.isbn),
      asin: f.fileAsin,
      series: f.fileSeries
        ? `${f.fileSeries.name}${f.fileSeries.number !== null ? ` #${f.fileSeries.number}` : ''}`
        : null,
      chars: x.text?.chars ?? null,
      images: x.text?.images ?? null,
    },
    pages: text.slice(0, EN4_PAGES_CHARS),
    records: x.heard.slice(0, EN4_RECORDS).map((h) => ({
      source: h.record.source,
      via: h.via,
      title: h.record.title,
      people: peopleOf(h.record),
      series: h.record.series,
      number: h.record.number,
      publisher: h.record.publisher,
      format: h.record.format,
      categories: h.record.categories ?? [],
    })),
  };
}

const show = (v: unknown) =>
  v === null || v === undefined || v === '' ? '(none)' : String(v as string);

/** The user message. Labels are never in it. */
export function en4UserText(e: En4AiEvidence): string {
  const c = e.calibre;
  const lines = [
    '## Calibre record (may be wrong)',
    `title: ${show(c.title)}`,
    `authors: ${c.authors.length ? c.authors.join(' & ') : '(none)'}`,
    `series: ${c.series ? `${c.series} #${show(c.seriesIndex)}` : '(none)'}`,
    `illustrators: ${c.illustrators?.length ? c.illustrators.join(' & ') : '(none)'}`,
    `publisher: ${show(c.publisher)}`,
    '## EPUB file metadata',
    `title: ${show(e.file.title)}`,
    'creators: ' +
      (e.file.creators.length
        ? e.file.creators.map((x) => `${x.name} (${x.role || 'no role'})`).join(', ')
        : '(none)'),
    `publisher: ${e.file.publishers.length ? e.file.publishers.join(', ') : '(none)'}`,
    `ISBNs: ${e.file.isbns.length ? e.file.isbns.join(', ') : '(none)'}`,
    `Kindle id: ${show(e.file.asin)}`,
    `series: ${show(e.file.series)}`,
    `text characters: ${show(e.file.chars)}, images: ${show(e.file.images)}`,
    "## The book's first pages and copyright page (excerpt)",
    e.pages || '(none)',
    '## Records judged to be this book',
  ];
  if (!e.records.length) lines.push('none');
  e.records.forEach((r, i) => {
    lines.push(
      `### ${i + 1}. ${SOURCE[r.source] ?? r.source} (${VIA[r.via] ?? r.via})`,
      `title: ${show(r.title)}`,
      'people: ' +
        (r.people.length
          ? r.people.map((p) => (p.role ? `${p.name} (${p.role})` : p.name)).join(', ')
          : '(none)'),
      `series: ${r.series ? `${r.series}${r.number ? ` #${r.number}` : ''}` : '(none)'}`,
      `publisher: ${show(r.publisher)}`,
      `format: ${show(r.format)}`,
      `categories: ${r.categories.length ? r.categories.join(' > ') : '(none)'}`,
    );
  });
  return lines.join('\n');
}

/** Everything a model may take values from (the never-invent check). */
export function en4EvidenceText(e: En4AiEvidence): string {
  return evidenceForm(en4UserText(e));
}

// ---------------------------------------------------------------------------------------------
// the answer

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const strList = (v: unknown): string[] | null =>
  Array.isArray(v) ? v.map(str).filter((x): x is string => x !== null) : null;
const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v)
    ? v
    : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))
      ? Number(v)
      : null;
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | null =>
  typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : null;

export function parseEn4Answer(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const a = raw as Record<string, unknown>;
  if (!('title' in a) || !('series' in a)) return null;
  return {
    title: str(a.title),
    authors: a.authors === null ? null : strList(a.authors),
    illustrators: a.illustrators === null ? null : strList(a.illustrators),
    series: str(a.series),
    series_index: num(a.series_index),
    format: oneOf(a.format, EN_FORMATS),
    edition_kind: oneOf(a.edition_kind, EN_KINDS),
    publisher: str(a.publisher),
    confidence: a.confidence && typeof a.confidence === 'object' ? a.confidence : {},
  };
}

// ---------------------------------------------------------------------------------------------
// fields

/** A series value: { name: null } is a real answer, "no series" (the framework's null is "can't tell"). */
export interface EnSeriesAi {
  name: string | null;
}
/** A number value: { n: null } = no number. */
export interface EnNumberAi {
  n: number | null;
}

const peopleKey = (l: readonly string[]) =>
  [...new Set(l.map((x) => nameKeyEn(x)).filter((x) => x !== ''))].sort().join('|');
const tidyList = (v: unknown): string[] =>
  ((v as string[] | null) ?? []).map((x) => tidySpaces(x)).filter((x) => x !== '');

/** The fields the models answer (the plan's stage-4 fields and the publisher, scored only). */
export const EN4_AI_FIELDS: {
  t: AiField<string>;
  au: AiField<string[]>;
  il: AiField<string[]>;
  se: AiField<EnSeriesAi>;
  ix: AiField<EnNumberAi>;
  fmt: AiField<string>;
  ed: AiField<string>;
  pub: AiField<string>;
} = {
  t: {
    name: 'title',
    fromAnswer: (a) => str(a.title) ?? undefined,
    same: (x, y) => titleKeyEn(x) === titleKeyEn(y),
    strings: (v) => [v],
  },
  au: {
    name: 'authors',
    // A null list is "can't tell"; an empty list is a real answer (nobody), as in Japanese.
    fromAnswer: (a) => (Array.isArray(a.authors) ? tidyList(a.authors) : undefined),
    same: (x, y) => peopleKey(x) === peopleKey(y),
    strings: (v) => v,
  },
  il: {
    name: 'illustrators',
    fromAnswer: (a) =>
      Array.isArray(a.illustrators) || a.illustrators === null
        ? tidyList(a.illustrators)
        : undefined,
    same: (x, y) => peopleKey(x) === peopleKey(y),
    strings: (v) => v,
  },
  se: {
    name: 'series',
    fromAnswer: (a) => ({ name: str(a.series) }),
    same: (x, y) =>
      (x.name ? sq(cleanSeriesName(x.name)) : null) ===
      (y.name ? sq(cleanSeriesName(y.name)) : null),
    strings: (v) => (v.name ? [v.name] : []),
  },
  ix: {
    name: 'number',
    fromAnswer: (a) => ({ n: num(a.series_index) }),
    same: (x, y) => x.n === y.n,
  },
  fmt: {
    name: 'format',
    fromAnswer: (a) => oneOf(a.format, EN_FORMATS) ?? undefined,
    same: (x, y) => x === y,
  },
  ed: {
    name: 'edition',
    fromAnswer: (a) => oneOf(a.edition_kind, EN_KINDS) ?? undefined,
    same: (x, y) => x === y,
  },
  pub: {
    name: 'publisher',
    fromAnswer: (a) => str(a.publisher) ?? undefined,
    same: (x, y) => normEn(x) === normEn(y),
    strings: (v) => [v],
  },
};

/** The stage as the AI framework asks it (task keys: settings.models stage4en.*). */
export const EN4_SPEC: AiStageSpec<En4AiEvidence> = {
  stage: EN4_AI_STAGE,
  promptVersion: EN4_PROMPT_VERSION,
  tasks: {
    primary: 'stage4en.primary',
    secondary: 'stage4en.secondary',
    upgradePrimary: 'stage4en.upgradePrimary',
    upgradeSecondary: 'stage4en.upgradeSecondary',
  },
  system: EN4_SYSTEM,
  userText: en4UserText,
  schema: EN4_SCHEMA,
  schemaName: 'english_book_metadata',
  parseAnswer: parseEn4Answer,
  evidenceText: en4EvidenceText,
};
