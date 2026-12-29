/**
 * English books part F: stage 5's question to the models for English books (stage `calibre5en`,
 * tasks `stage5en.*`). The same closed vocabulary as the Japanese question (vocab.ts ids, Q9 (a)),
 * shown with the English labels and, for the nonfiction subjects, what each covers (most of
 * english-library is nonfiction: the subjects need the clearest lines). The Japanese question
 * (../prompt.ts) is unchanged and never used for English books.
 *
 * Adaptations are asked as in Japanese (true only when the evidence says so; never guessed).
 */
import { createHash } from 'crypto';
import type { AiStageSpec } from '../../../ai/types';
import { effectiveVocab, type TagListSetting } from '../tag-list';
import { GENRES, GENRE_IDS, SUBJECTS, SUBJECT_IDS, TAGS, TAG_IDS, type Term } from '../vocab';
import type { Stage5Answer } from '../prompt';
import { EN_LABEL_IDS, EN_LIST_LABELS } from './labels';

/** Raised whenever the prompt, the evidence text or the schema changes. */
export const STAGE5_EN_PROMPT_VERSION = 'calibre5en-v1';
/** Raised when the evidence object's shape changes (the stored items are rebuilt). */
export const STAGE5_EN_EVIDENCE_VERSION = 1;
export const STAGE5_EN_AI_STAGE = 'calibre5en';

/** What each subject covers (the labeling standard's lines, english-f label-guide.md). */
const SUBJECT_HINTS: Readonly<Record<string, string>> = {
  nf_business:
    'business, management, leadership, marketing, sales, entrepreneurship, investing, trading, personal finance, economics',
  nf_selfhelp:
    "meant to change the reader's own life, habits or mindset: productivity, motivation, success, confidence, law of attraction",
  nf_psych:
    'the mind, behaviour and emotion as a subject: cognitive science, popular psychology, psychoanalysis (not only advice that uses the word)',
  nf_relationships: 'dating, love, marriage, sex, couples, family relations',
  nf_history: 'history',
  nf_philosophy: 'philosophy, including stoicism, ethics, existentialism',
  nf_religion: 'faiths, spirituality, meditation as spiritual practice, the esoteric and occult',
  nf_science:
    'natural sciences, medicine and biology as science, computing and programming, engineering',
  nf_society: 'sociology, anthropology, politics, culture, current affairs',
  nf_criticism: 'literary criticism and studies of literature or art',
  nf_essay: 'essay collections, miscellanies, memoir told as essays',
  nf_living: 'health, fitness, diet, breathing, sleep, longevity, cooking, home',
  nf_hobby: 'crafts, games, practical skills not covered by another subject',
  nf_study:
    'learning languages, learning how to learn, study skills, writing for school or work, textbooks',
};

const list = (terms: readonly Term[], hints: Readonly<Record<string, string>> = {}) =>
  terms
    .map((t) => {
      const hint = hints[t.id] ?? t.hint;
      return `  ${t.id}: ${t.en}${hint ? ` (${hint})` : ''}`;
    })
    .join('\n');

const enSystem = (
  tags: readonly Term[],
): string => `You classify ONE English-language book for a personal library's filters. You get its title, authors, format,
the publisher's description, the subjects and categories that catalogs and stores give it, and the first pages of the book.

Choose only ids from these lists. Pick every genre, subject and tag that clearly applies, none that are doubtful. Base it on
the evidence given; do not rely on what you may remember about the title unless the evidence agrees. Store and catalog
categories can be wrong or about another edition: use them only where the book's own description or pages agree.

Fiction genres (several allowed; for novels, light novels and manga only):
${list(GENRES)}

Nonfiction subjects (several allowed; for nonfiction only):
${list(SUBJECTS, SUBJECT_HINTS)}

Tags (several allowed; fiction only):
${list(tags)}

Adaptations: set anime_adaptation / manga_adaptation to true ONLY when the description, the store categories or the
pages say so (an anime adaptation, a manga adaptation); otherwise false. Never guess.

Answer with ONLY this JSON object:
{"genres": [ids], "nonfiction_subjects": [ids], "tags": [ids], "anime_adaptation": bool, "manga_adaptation": bool,
 "confidence": "high"|"low", "basis": "description"|"pages"|"categories"|"title_only"}`;

export const STAGE5_EN_SYSTEM = enSystem(TAGS);

const enSchema = (tags: readonly Term[]): Record<string, unknown> => ({
  type: 'object',
  additionalProperties: false,
  required: [
    'genres',
    'nonfiction_subjects',
    'tags',
    'anime_adaptation',
    'manga_adaptation',
    'confidence',
    'basis',
  ],
  properties: {
    genres: { type: 'array', items: { type: 'string', enum: GENRES.map((t) => t.id) } },
    nonfiction_subjects: {
      type: 'array',
      items: { type: 'string', enum: SUBJECTS.map((t) => t.id) },
    },
    tags: { type: 'array', items: { type: 'string', enum: tags.map((t) => t.id) } },
    anime_adaptation: { type: 'boolean' },
    manga_adaptation: { type: 'boolean' },
    confidence: { type: 'string', enum: ['high', 'low'] },
    basis: { type: 'string', enum: ['description', 'pages', 'categories', 'title_only'] },
  },
});

export const STAGE5_EN_SCHEMA: Record<string, unknown> = enSchema(TAGS);

/** What a model is shown about one English book (kept in ai_items). */
export interface Stage5EnEvidence {
  v: number;
  title: string;
  authors: string[];
  format: string | null;
  description: string | null;
  /** Each source's own categories or subjects, source first ("Goodreads: Psychology"). */
  categories: string[];
  /** The book's first pages (front matter left out where it can be told). */
  pages: string | null;
}

/** The user message (present keys only). */
export function stage5EnUserText(e: Stage5EnEvidence): string {
  const x: Record<string, unknown> = {};
  if (e.title) x.title = e.title;
  if (e.authors.length) x.authors = e.authors;
  if (e.format) x.format = e.format;
  if (e.description) x.description = e.description;
  if (e.categories.length) x.categories = e.categories;
  if (e.pages) x.pages = e.pages;
  return JSON.stringify(x, null, 1);
}

/** An answer's term as an id: the id itself or its English label (case-insensitive). */
function enTermId(raw: unknown, allowed: ReadonlySet<string>): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (allowed.has(s)) return s;
  const bare = s.replace(/\s*\([^)]*\)\s*$/, '').trim();
  if (allowed.has(bare.toLowerCase())) return bare.toLowerCase();
  const id = EN_LABEL_IDS.get(bare.toLowerCase());
  return id && allowed.has(id) ? id : null;
}

/** A measured list tag as its id: the id itself or its English label (case-insensitive). */
function listTagId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (EN_LIST_LABELS.has(s)) return s;
  for (const [id, label] of EN_LIST_LABELS) if (label.toLowerCase() === s.toLowerCase()) return id;
  return null;
}

function ids(
  raw: unknown,
  allowed: ReadonlySet<string>,
  out: { dropped: number },
  /** The question had the list's tags (stage5EnSpecFor): those among `listed` are kept. */
  listed: ReadonlySet<string> | null = null,
): string[] {
  if (!Array.isArray(raw)) return [];
  const got = new Set<string>();
  for (const r of raw) {
    const id = enTermId(r, allowed);
    const l = id || !listed ? null : listTagId(r);
    if (id) got.add(id);
    else if (l && listed!.has(l)) got.add(l);
    else out.dropped += 1;
  }
  return [...got].sort();
}

/** Validates an answer; a genre given among the subjects (or the other way round) is kept where it belongs. */
export function parseStage5EnAnswer(raw: unknown): Stage5Answer | null {
  return parseEn(raw, null);
}

function parseEn(raw: unknown, listed: ReadonlySet<string> | null): Stage5Answer | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const a = raw as Record<string, unknown>;
  if (!Array.isArray(a.genres) && !Array.isArray(a.tags) && !Array.isArray(a.nonfiction_subjects))
    return null;
  const both = new Set([...GENRE_IDS, ...SUBJECT_IDS]);
  const c = { dropped: 0 };
  const mixed = [...ids(a.genres, both, c), ...ids(a.nonfiction_subjects, both, c)];
  return {
    genres: [...new Set(mixed.filter((x) => GENRE_IDS.has(x)))].sort(),
    subjects: [...new Set(mixed.filter((x) => SUBJECT_IDS.has(x)))].sort(),
    tags: ids(a.tags, TAG_IDS, c, listed),
    anime: a.anime_adaptation === true,
    manga: a.manga_adaptation === true,
    dropped: c.dropped,
  };
}

const ALL_LISTED: ReadonlySet<string> = new Set(EN_LIST_LABELS.keys());

export const STAGE5_EN_SPEC: AiStageSpec<Stage5EnEvidence> = {
  stage: STAGE5_EN_AI_STAGE,
  promptVersion: STAGE5_EN_PROMPT_VERSION,
  tasks: {
    primary: 'stage5en.primary',
    secondary: 'stage5en.secondary',
    upgradePrimary: 'stage5en.upgradePrimary',
    upgradeSecondary: 'stage5en.upgradeSecondary',
  },
  system: STAGE5_EN_SYSTEM,
  userText: stage5EnUserText,
  schema: STAGE5_EN_SCHEMA,
  schemaName: 'genres_and_tags',
  parseAnswer: parseStage5EnAnswer,
  // An answer to a new book's question with the list's tags (stage5EnSpecFor), collected while
  // this question is the one stepping: its list tags are kept.
  parseVersion: (version, raw) =>
    version.startsWith(`${STAGE5_EN_PROMPT_VERSION}-list-`) ? parseEn(raw, ALL_LISTED) : undefined,
  // Ids are never in the evidence text: no never-invent check (the vocabulary is closed instead).
  evidenceText: () => '',
};

/**
 * The list tags an English book is asked about. None: the paid test of 2026-12-28
 * (scripts/three-tags-test.ts, all 493 English books) gave none of the three to any book, and 5
 * books gained a wrong other term with the longer question (4 when the same question was asked
 * twice). Held until measured on English books that have these tropes.
 */
export const EN_LIST_MEASURED: ReadonlySet<string> = new Set();

/**
 * A new English book's question (2026-12-28, the user's "add ヤンデレ, ツンデレ, and 逆ハーレム so that
 * future runs apply them automatically"): the library's question plus the measured tags of "Tags
 * you can pick" that are on the list now (EN_LIST_LABELS), under their English labels. With none
 * of them on the list it is exactly the library's question (same version, same stored answers);
 * with any, its own version, for the new arrivals only: the library's own stage never asks it, so
 * the list never re-asks or re-tags the library (as for Japanese books, ../prompt.ts).
 */
export function stage5EnSpecFor(
  tagList: TagListSetting,
  measured: ReadonlySet<string> = EN_LIST_MEASURED,
): AiStageSpec<Stage5EnEvidence> {
  const extra: Term[] = effectiveVocab(tagList)
    .tags.filter((t) => measured.has(t.id) && EN_LIST_LABELS.has(t.id))
    .map((t) => ({ id: t.id, ja: t.ja, en: EN_LIST_LABELS.get(t.id)! }));
  if (!extra.length) return STAGE5_EN_SPEC;
  const listed = new Set(extra.map((t) => t.id));
  const hash = createHash('sha1')
    .update(JSON.stringify([...listed].sort()))
    .digest('hex')
    .slice(0, 10);
  const tags = [...TAGS, ...extra];
  return {
    ...STAGE5_EN_SPEC,
    promptVersion: `${STAGE5_EN_PROMPT_VERSION}-list-${hash}`,
    system: enSystem(tags),
    schema: enSchema(tags),
    parseAnswer: (raw: unknown) => parseEn(raw, listed),
  };
}
