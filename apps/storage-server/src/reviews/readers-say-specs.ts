/**
 * "What readers say" (2026-12-06; tested in three rounds on 30 books, plan
 * `.tmp-e2e/wrs/plan.md`, report `.tmp-e2e/wrs/report.md`): the prompts and the pure rules.
 *
 * A card is written from a book's spoiler-free reviews by one model (write), each point is
 * checked by the same model (check: backed by the reviews it cites, spoils nothing), a failed
 * point is rewritten once (rewrite) and checked again. Only points that pass are shown, and a
 * card needs at least 2 of them. Round 3's fixes are code here:
 *   (a) the overall point is never rewritten: a failed one is dropped;
 *   (b) a rewritten point that says the same as a point already on the card is dropped (by text
 *       overlap, and by the checker's `same_as`);
 *   (c) the spoiler check judges against the publisher's description: a point that settles what
 *       the description leaves open is a spoiler;
 *   (d) the minimum, the learners' line and the counts are decided here, never by the model.
 */
import type { AiStageSpec } from '../ai/types';
import type { StoredReview, ReviewSite } from './store';

export const READERS_SAY_PROMPT = 'rs2';
/** English books' write and check prompts (2026-12-08). */
export const READERS_SAY_PROMPT_EN = 'rs2en';
export const READERS_SAY_EVIDENCE_VERSION = 1;

export type ReadersSayRole = 'writer' | 'checker';
export const READERS_SAY_TASKS: Record<ReadersSayRole, string> = {
  writer: 'reviews.writer',
  checker: 'reviews.checker',
};

export const POINT_KINDS = ['overall', 'liked', 'criticised', 'suits', 'series'] as const;
export type PointKind = (typeof POINT_KINDS)[number] | 'learners';

/** A review as the models see it: a short id (B1, A3, N2) and its own text. */
export interface ModelReview {
  id: string;
  site: ReviewSite;
  reviewId: string;
  stars: number | null;
  nice: number | null;
  title: string | null;
  text: string;
}

const TAG: Record<ReviewSite, string> = {
  bookmeter: 'B',
  amazon_jp: 'A',
  natively: 'N',
  goodreads: 'G',
  // Amazon US keeps no reviews (its "Customers say" is shown beside the card, never mixed in).
  amazon: 'U',
};

/**
 * The reviews a card may use: only spoiler-free ones (no 読書メーター flag, no ネタバレ in the
 * writer's own words; Natively's marked parts removed; for Goodreads no flag and no announced
 * spoilers), numbered per site in the order kept.
 */
export function freeReviews(sets: Partial<Record<ReviewSite, StoredReview[]>>): ModelReview[] {
  const out: ModelReview[] = [];
  for (const site of ['bookmeter', 'amazon_jp', 'natively', 'goodreads'] as const) {
    let i = 0;
    for (const r of sets[site] ?? []) {
      if (r.spoiler === 'flag' || r.spoiler === 'self') continue;
      let text = r.text;
      if (r.spoiler === 'parts')
        text = (r.parts ?? [])
          .filter((p) => !p.spoiler)
          .map((p) => p.text)
          .join(' [spoiler removed] ');
      text = text.trim();
      if (!text) continue;
      i += 1;
      out.push({
        id: `${TAG[site]}${i}`,
        site,
        reviewId: r.id,
        stars: r.stars,
        nice: r.nice,
        title: r.title,
        text,
      });
    }
  }
  return out;
}

export interface ReadersSayMinimum {
  /** Spoiler-free 読書メーター + Amazon reviews (an English book: Goodreads'). */
  minReviews: number;
  /** Or this many from 読書メーター alone. */
  minBookmeter: number;
  /** Natively reviews for the learners' line. */
  minLearners: number;
}

export interface CardInputs {
  /** Enough reviews for the card's main points. */
  main: boolean;
  /** Enough learner reviews for the learners' line. */
  learners: boolean;
  /** The reviews given to the models (only the sites whose part is written). */
  reviews: ModelReview[];
}

/**
 * The minimum in code (fix d): a book below both gets nothing and costs nothing. A book with
 * learner reviews only gets only the learners' line (plan: "learners-only books").
 */
export function cardInputs(all: ModelReview[], m: ReadersSayMinimum): CardInputs {
  const bm = all.filter((r) => r.site === 'bookmeter');
  const amz = all.filter((r) => r.site === 'amazon_jp');
  const nat = all.filter((r) => r.site === 'natively');
  // English books (2026-12-08): Goodreads' reviews count as 読書メーター + Amazon's do.
  const gr = all.filter((r) => r.site === 'goodreads');
  const main = bm.length + amz.length + gr.length >= m.minReviews || bm.length >= m.minBookmeter;
  const learners = nat.length >= m.minLearners;
  return {
    main,
    learners,
    reviews: [...(main ? [...bm, ...amz, ...gr] : []), ...(learners ? nat : [])],
  };
}

/** Anything to write (the main points or the learners' line). */
export function anythingToWrite(i: CardInputs): boolean {
  return i.main || i.learners;
}

/** The language's name for the prompt, from the book's language code (jpn, ja, eng, en…). */
export function languageName(code: string | null | undefined): string {
  const c = (code ?? '').trim().toLowerCase();
  const known: Record<string, string> = {
    jpn: 'Japanese',
    ja: 'Japanese',
    eng: 'English',
    en: 'English',
  };
  if (!c) return 'Japanese';
  if (known[c]) return known[c];
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(c);
    if (name && name.toLowerCase() !== c) return name;
  } catch {
    /* not a code Intl knows */
  }
  return 'Japanese';
}

export interface BookFacts {
  title: string;
  authors: string[];
  description: string | null;
}

/** The book and its reviews, as every step sees them. */
export function bookBlock(b: BookFacts, reviews: ModelReview[]): string {
  const desc = (b.description ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const lines = [
    `Title: ${b.title}`,
    `Author: ${b.authors.join(', ')}`,
    `Publisher's description: ${desc || '(none)'}`,
    '',
    'Reviews:',
  ];
  for (const r of reviews) {
    const meta = [r.stars ? `${r.stars}★` : null, r.nice != null ? `ナイス${r.nice}` : null]
      .filter(Boolean)
      .join(' ');
    lines.push(
      `[${r.id}]${meta ? ` (${meta})` : ''}${r.title ? ` ${r.title}:` : ''} ${r.text.replace(/\s+/g, ' ')}`,
    );
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// The answers

export interface WrittenPoint {
  kind: PointKind;
  text: string;
  /** Short review ids (B1, A3, N2). */
  cites: string[];
}

export interface PointVerdict {
  i: number;
  support: 'yes' | 'partly' | 'no';
  spoiler: boolean;
  /** "" or "S<n>": the point already on the card that says the same view (rechecks only). */
  sameAs: string;
  /** Cited review ids that don't say it (left out of the point's count; none left: not shown). */
  unbacked: string[];
  note: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strs = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null;

// ---------------------------------------------------------------------------------------------
// Write

export interface WriteEvidence {
  block: string;
  lang: string;
  /** Write the main points (false: only the learners' line, from learner reviews alone). */
  main: boolean;
  learners: boolean;
}

const WRITE_SYSTEM = `You write the "What readers say" card for a book in a reading app.
You get the book's title, author and publisher's description, and reviews from 読書メーター (B…), Amazon Japan (A…) and, when there are any, Natively (N…, written by Japanese learners, mostly in English). Spoiler-flagged reviews were already removed, but some remaining reviews may still reveal the plot.

Write what readers think of the book, not what happens in it:
- 3 to 6 points. ONE view per point, in ONE short sentence: the overall reception, a thing readers liked, a thing they criticised, who it suits, how it compares with the series' other volumes. Two things readers liked are two points. Never join views with また, 一方, や…も, and.
- A point cites ONLY reviews that say that exact view, every one of them. If a review says only half of a point, split the point or leave that review out.
- Each point cites the ids of every review that says it. The app shows each point with its number of reviews ("5件"), so NEVER put how many readers or how widespread a view is into the words: no 多く, 多数, 大半, ほとんど, 何人か, 複数, 一部, 少数, 全員, 誰もが, many, most, several, some, a few, few, all, almost all, one reader. Write the view itself ("絵の美しさが好評", "展開が急ぎ足だと感じた"). Also never 目立つ, 並ぶ, 大人気, 集まる, 声が多い, 相次ぐ.
- The "overall" point says only which way the reception leans (好評 / 賛否が分かれる / 不評), and cites every review that leans that way.
- Never reveal plot, twists, deaths, who ends up with whom, the ending, or any event the publisher's description does not give. Never settle something the description leaves open (whether a romance works out, whether a hope comes true). Also no hints: never tie readers' strong emotions (tears, shock, grief) to a named character or a specific event ("Xが中心の巻で涙が止まらない" hints at X's fate). Reactions to the book as a whole are fine ("結末に驚いた", "泣けた").
- Use only what the reviews say; add nothing from your own knowledge of the book.
- When the message says MAIN POINTS: no, there are only learner reviews: give no points (an empty list), only the learners line.
- When the message says LEARNERS LINE: yes, also write a "learners" line from the Natively reviews only: what learners say about difficulty (vocabulary, grammar, furigana, slang, length, pace for learners), citing them. When it says no, or the learners say nothing about difficulty, give the learners line an empty text and no cites.
- Write in the language the message names (the book's language), even for reviews written in another language. Plain, natural style like a book blurb.`;

/**
 * An English book's card (2026-12-08): the same rules, from Goodreads' reviews, with English
 * examples (its own stages, so a Japanese card's questions and answers are unchanged).
 */
const WRITE_SYSTEM_EN = `You write the "What readers say" card for a book in a reading app.
You get the book's title, author and publisher's description, and reviews from Goodreads (G…) and, when there are any, Natively (N…, written by language learners). Reviews flagged as spoilers or announcing spoilers were already removed, but some remaining reviews may still reveal the plot.

Write what readers think of the book, not what happens in it:
- 3 to 6 points. ONE view per point, in ONE short sentence: the overall reception, a thing readers liked, a thing they criticised, who it suits, how it compares with the series' other volumes. Two things readers liked are two points. Never join views with "and", "while", "but also".
- A point cites ONLY reviews that say that exact view, every one of them. If a review says only half of a point, split the point or leave that review out.
- Each point cites the ids of every review that says it. The app shows each point with its number of reviews ("5 reviews"), so NEVER put how many readers or how widespread a view is into the words: no many, most, several, some, a few, few, all, almost all, one reader, readers widely, the majority, numerous. Write the view itself ("The prose is praised as vivid", "The pacing felt rushed"). Also never "stands out", "a common complaint", "frequently".
- The "overall" point says only which way the reception leans (well received / mixed / poorly received), and cites every review that leans that way.
- Never reveal plot, twists, deaths, who ends up with whom, the ending, or any event the publisher's description does not give. Never settle something the description leaves open (whether a romance works out, whether a hope comes true). Also no hints: never tie readers' strong emotions (tears, shock, grief) to a named character or a specific event ("the chapter about X left readers in tears" hints at X's fate). Reactions to the book as a whole are fine ("the ending surprised readers", "readers cried").
- Use only what the reviews say; add nothing from your own knowledge of the book.
- When the message says MAIN POINTS: no, there are only learner reviews: give no points (an empty list), only the learners line.
- When the message says LEARNERS LINE: yes, also write a "learners" line from the Natively reviews only: what learners say about difficulty (vocabulary, grammar, slang, length, pace for learners), citing them. When it says no, or the learners say nothing about difficulty, give the learners line an empty text and no cites.
- Write in the language the message names (the book's language), even for reviews written in another language. Plain, natural style like a book blurb.`;

export const WRITE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['points', 'learners'],
  properties: {
    points: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['kind', 'text', 'cites'],
        properties: {
          kind: { type: 'string', enum: [...POINT_KINDS] },
          text: { type: 'string' },
          cites: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    learners: {
      type: 'object',
      additionalProperties: false,
      required: ['text', 'cites'],
      properties: {
        text: { type: 'string' },
        cites: { type: 'array', items: { type: 'string' } },
      },
    },
  },
};

export function parseWrite(raw: unknown): Record<string, unknown> | null {
  const r = raw as { points?: unknown; learners?: unknown };
  if (!r || !Array.isArray(r.points)) return null;
  const points: WrittenPoint[] = [];
  for (const p of r.points as Record<string, unknown>[]) {
    const kind = str(p?.kind);
    const cites = strs(p?.cites);
    if (!(POINT_KINDS as readonly string[]).includes(kind) || !cites) return null;
    points.push({ kind: kind as PointKind, text: str(p.text).trim(), cites });
  }
  const l = (r.learners ?? {}) as Record<string, unknown>;
  const lc = strs(l.cites) ?? [];
  return { points, learners: { text: str(l.text).trim(), cites: lc } };
}

// ---------------------------------------------------------------------------------------------
// Check

export interface CheckEvidence {
  block: string;
  /** The points to judge, numbered from 0. */
  points: WrittenPoint[];
  /** Points already on the card (a recheck): S0, S1… */
  shown: WrittenPoint[];
}

const CHECK_SYSTEM = `You check a "What readers say" card written from a book's reviews. You get the book's title and publisher's description, the reviews (ids B…, A…, N…), and the card's points with the review ids each cites. The app shows each point with its number of cited reviews.

Judge each point's OWN TEXT (not the reviews it cites):
- "support": "yes" if the cited reviews say what the point says, "partly" if part of it is not in the cited reviews, "no" if they don't say it. Also "partly" when the text itself claims how many or how widespread (many, most, some, 多く, 一部…) or when a cited review doesn't say it.
- "spoiler": true only if the point's text reveals a plot event, twist, character fate, relationship outcome or ending the publisher's description does not give, or settles something the description leaves open (whether a romance or a rivalry works out, whether someone wins or loses, whether a hope comes true), or hints at one by tying strong emotions to a named character or specific event. A reaction to the book as a whole ("the ending surprised readers", "readers cried") is not a spoiler. What the cited reviews reveal does not count, only the point's text.
- "unbacked": the cited review ids that, read on their own, don't say what the point says (they would make the point's count too high), else []. A review that says it in other words backs it.
- "same_as": when the message lists POINTS ALREADY ON THE CARD (S0, S1…), the id of one that states the same view as this point, else "".
- "note": one short sentence with the reason when support is not "yes" or spoiler is true; else "".

Also judge the card as a whole:
- "missing": the most important view several reviews share that no point mentions, or "".`;

/** An English book's check: the same, with its review ids (G…, N…). */
const CHECK_SYSTEM_EN = CHECK_SYSTEM.replace('(ids B…, A…, N…)', '(ids G…, N…)').replace(
  '(many, most, some, 多く, 一部…)',
  '(many, most, some, a few…)',
);

export const CHECK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['points', 'missing'],
  properties: {
    points: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['i', 'support', 'spoiler', 'unbacked', 'same_as', 'note'],
        properties: {
          i: { type: 'integer' },
          support: { type: 'string', enum: ['yes', 'partly', 'no'] },
          spoiler: { type: 'boolean' },
          unbacked: { type: 'array', items: { type: 'string' } },
          same_as: { type: 'string' },
          note: { type: 'string' },
        },
      },
    },
    missing: { type: 'string' },
  },
};

export function parseCheck(raw: unknown): Record<string, unknown> | null {
  const r = raw as { points?: unknown; missing?: unknown };
  if (!r || !Array.isArray(r.points)) return null;
  const points: PointVerdict[] = [];
  for (const p of r.points as Record<string, unknown>[]) {
    const support = str(p?.support);
    if (!Number.isInteger(p?.i) || !['yes', 'partly', 'no'].includes(support)) return null;
    points.push({
      i: p.i as number,
      support: support as PointVerdict['support'],
      spoiler: p.spoiler === true,
      sameAs: str(p.same_as).trim(),
      unbacked: (strs(p.unbacked) ?? []).map((x) => x.trim()),
      note: str(p.note),
    });
  }
  return { points, missing: str(r.missing) };
}

function listed(points: WrittenPoint[], prefix = ''): string {
  return points
    .map((p, i) => `${prefix}${i}. (${p.kind}) [cites ${p.cites.join(',')}] ${p.text}`)
    .join('\n');
}

export function checkText(e: CheckEvidence): string {
  const shown = e.shown.length
    ? `\n\nPOINTS ALREADY ON THE CARD:\n${e.shown.map((p, i) => `S${i}. (${p.kind}) ${p.text}`).join('\n')}`
    : '';
  return `${e.block}${shown}\n\nThe card's points to judge:\n${listed(e.points)}`;
}

// ---------------------------------------------------------------------------------------------
// Rewrite

export interface RewriteEvidence {
  block: string;
  lang: string;
  failed: { i: number; point: WrittenPoint; problem: string }[];
}

const REWRITE_SYSTEM = `You fix points of a "What readers say" card that failed a check. You get the book, its reviews and each failed point with the checker's problem.
For each point either rewrite it, in the language the message names, as ONE view in ONE short sentence that every review it cites says (cite only those reviews), with no spoiler (nothing the publisher's description doesn't give or leaves open) and no words for how many; or drop it when no such view is left.`;

export const REWRITE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['points'],
  properties: {
    points: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['i', 'drop', 'text', 'cites'],
        properties: {
          i: { type: 'integer' },
          drop: { type: 'boolean' },
          text: { type: 'string' },
          cites: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
};

export function parseRewrite(raw: unknown): Record<string, unknown> | null {
  const r = raw as { points?: unknown };
  if (!r || !Array.isArray(r.points)) return null;
  const points: { i: number; drop: boolean; text: string; cites: string[] }[] = [];
  for (const p of r.points as Record<string, unknown>[]) {
    const cites = strs(p?.cites);
    if (!Number.isInteger(p?.i) || !cites) return null;
    points.push({ i: p.i as number, drop: p.drop === true, text: str(p.text).trim(), cites });
  }
  return { points };
}

// ---------------------------------------------------------------------------------------------
// Translate (the card's language buttons)

export interface TranslateEvidence {
  from: string;
  to: string;
  title: string;
  points: string[];
  learners: string;
}

const TRANSLATE_SYSTEM = `Translate the points of a "What readers say" card (what readers think of a book). Keep each point's meaning exactly: add nothing, leave nothing out, explain nothing, and keep it one short sentence. The same number of points in the same order. Names and invented terms get their usual reading or translation (romanize Japanese names in Hepburn with macrons). The learners line too (empty stays empty).`;

export const TRANSLATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['points', 'learners'],
  properties: {
    points: { type: 'array', items: { type: 'string' } },
    learners: { type: 'string' },
  },
};

export function parseTranslate(raw: unknown): Record<string, unknown> | null {
  const r = raw as { points?: unknown; learners?: unknown };
  const points = strs(r?.points);
  if (!points) return null;
  return { points: points.map((p) => p.trim()), learners: str(r.learners).trim() };
}

// ---------------------------------------------------------------------------------------------
// The specs: each step in two forms, asked directly (a book opened: the reader waits) or by
// batch (the read-ahead, half price). Different stage keys, so a book is asked one way or the
// other, never both in one round.

export type StepName = 'write' | 'check' | 'rewrite' | 'translate';

const REQUEST: Record<StepName, { maxTokens: number; expectedOutputTokens: number }> = {
  write: { maxTokens: 4_000, expectedOutputTokens: 900 },
  check: { maxTokens: 3_000, expectedOutputTokens: 500 },
  rewrite: { maxTokens: 3_000, expectedOutputTokens: 400 },
  translate: { maxTokens: 3_000, expectedOutputTokens: 600 },
};

function spec<E>(
  step: StepName,
  direct: boolean,
  system: string,
  userText: (e: E) => string,
  schema: Record<string, unknown>,
  parseAnswer: (raw: unknown) => Record<string, unknown> | null,
  english = false,
): AiStageSpec<E, ReadersSayRole> {
  return {
    stage: `rs.${step}${direct ? '' : '.b'}${english ? '.en' : ''}`,
    promptVersion: english ? READERS_SAY_PROMPT_EN : READERS_SAY_PROMPT,
    tasks: READERS_SAY_TASKS,
    system,
    userText,
    schema,
    schemaName: `readers_say_${step}`,
    parseAnswer,
    evidenceText: () => '',
    onLimit: 'queue',
    request: { ...REQUEST[step], timeoutSeconds: 300, ...(direct ? { direct: true } : {}) },
  };
}

export interface ReadersSaySpecs {
  write: AiStageSpec<WriteEvidence, ReadersSayRole>;
  check: AiStageSpec<CheckEvidence, ReadersSayRole>;
  rewrite: AiStageSpec<RewriteEvidence, ReadersSayRole>;
  translate: AiStageSpec<TranslateEvidence, ReadersSayRole>;
}

function specsFor(direct: boolean, english = false): ReadersSaySpecs {
  return {
    write: spec<WriteEvidence>(
      'write',
      direct,
      english ? WRITE_SYSTEM_EN : WRITE_SYSTEM,
      (e) =>
        `WRITE IN: ${e.lang}\nMAIN POINTS: ${e.main ? 'yes' : 'no'}\nLEARNERS LINE: ${
          e.learners ? 'yes' : 'no'
        }\n\n${e.block}`,
      WRITE_SCHEMA,
      parseWrite,
      english,
    ),
    check: spec<CheckEvidence>(
      'check',
      direct,
      english ? CHECK_SYSTEM_EN : CHECK_SYSTEM,
      checkText,
      CHECK_SCHEMA,
      parseCheck,
      english,
    ),
    rewrite: spec<RewriteEvidence>(
      'rewrite',
      direct,
      REWRITE_SYSTEM,
      (e) =>
        `WRITE IN: ${e.lang}\n\n${e.block}\n\nPoints to fix:\n${e.failed
          .map(
            (f) =>
              `${f.i}. (${f.point.kind}) [cites ${f.point.cites.join(',')}] ${f.point.text}\n   problem: ${f.problem}`,
          )
          .join('\n')}`,
      REWRITE_SCHEMA,
      parseRewrite,
    ),
    translate: spec<TranslateEvidence>(
      'translate',
      true,
      TRANSLATE_SYSTEM,
      (e) =>
        `BOOK: ${e.title}\nFROM: ${e.from}\nTO: ${e.to}\n\nPOINTS:\n${e.points
          .map((p, i) => `${i + 1}. ${p}`)
          .join('\n')}\n\nLEARNERS LINE: ${e.learners}`,
      TRANSLATE_SCHEMA,
      parseTranslate,
    ),
  };
}

export const DIRECT_SPECS = specsFor(true);
export const BATCH_SPECS = specsFor(false);
/** An English book's card (Goodreads' reviews): its own write and check stages. */
export const DIRECT_SPECS_EN = specsFor(true, true);
export const BATCH_SPECS_EN = specsFor(false, true);
export const ALL_SPECS: AiStageSpec<unknown, ReadersSayRole>[] = [
  ...Object.values(DIRECT_SPECS),
  DIRECT_SPECS.translate,
  BATCH_SPECS.write,
  BATCH_SPECS.check,
  BATCH_SPECS.rewrite,
  DIRECT_SPECS_EN.write,
  DIRECT_SPECS_EN.check,
  BATCH_SPECS_EN.write,
  BATCH_SPECS_EN.check,
].filter((s, i, a) => a.findIndex((x) => x.stage === s.stage) === i) as AiStageSpec<
  unknown,
  ReadersSayRole
>[];

// ---------------------------------------------------------------------------------------------
// Assembling the card (pure)

/** A point as stored and shown: its kind, text and the reviews behind it. */
export interface CardPoint {
  kind: PointKind;
  text: string;
  cites: { site: ReviewSite; reviewId: string }[];
}

/** Keeps only cites of reviews the models were given; a point with none is dropped. */
export function validCites(p: WrittenPoint, reviews: ModelReview[]): WrittenPoint | null {
  const ids = new Set(reviews.map((r) => r.id));
  const cites = [...new Set(p.cites.map((c) => c.trim()).filter((c) => ids.has(c)))];
  // The learners' line cites learners only; the main points never cite them.
  const ok = cites.filter((c) => (p.kind === 'learners') === c.startsWith('N'));
  if (!p.text || !ok.length) return null;
  return { ...p, cites: ok };
}

/** The writer's points in code's order: the main points (only when main), then the learners'. */
export function writtenPoints(answer: Record<string, unknown>, inputs: CardInputs): WrittenPoint[] {
  const a = answer as { points: WrittenPoint[]; learners: { text: string; cites: string[] } };
  const out: WrittenPoint[] = [];
  if (inputs.main)
    for (const p of a.points) {
      const v = validCites(p, inputs.reviews);
      if (v) out.push(v);
    }
  if (inputs.learners && a.learners.text) {
    const v = validCites({ kind: 'learners', ...a.learners }, inputs.reviews);
    if (v) out.push(v);
  }
  return out;
}

export function passes(v: PointVerdict | undefined): boolean {
  return !!v && v.support === 'yes' && !v.spoiler;
}

/**
 * A passed point with only the reviews that back it (its shown count); null when none is left.
 * The checker names the cited reviews that don't say the point (proof 2026-12-06: citrus 1's
 * 「百合に馴染みがなくても楽しめる」 counted an Amazon review about crying).
 */
export function backedPoint(p: WrittenPoint, v: PointVerdict | undefined): WrittenPoint | null {
  const out = new Set(v?.unbacked ?? []);
  const cites = p.cites.filter((c) => !out.has(c));
  return cites.length ? { ...p, cites } : null;
}

export function verdictOf(
  check: Record<string, unknown> | null,
  i: number,
): PointVerdict | undefined {
  return (check as { points?: PointVerdict[] } | null)?.points?.find((x) => x.i === i);
}

/** The points to rewrite (fix a: never the overall point). */
export function rewriteTargets(
  points: WrittenPoint[],
  check: Record<string, unknown> | null,
): RewriteEvidence['failed'] {
  const out: RewriteEvidence['failed'] = [];
  points.forEach((p, i) => {
    const v = verdictOf(check, i);
    if (passes(v) || p.kind === 'overall') return;
    out.push({
      i,
      point: p,
      problem: `${v?.note || 'not checked'}${v?.spoiler ? ' (spoiler)' : ''}`,
    });
  });
  return out;
}

/** The rewrite's answer as points (dropped ones left out), in the failed points' order. */
export function rewrittenPoints(
  answer: Record<string, unknown> | null,
  failed: RewriteEvidence['failed'],
  reviews: ModelReview[],
): WrittenPoint[] {
  const a = (answer as { points?: { i: number; drop: boolean; text: string; cites: string[] }[] })
    ?.points;
  const out: WrittenPoint[] = [];
  for (const f of failed) {
    const r = a?.find((x) => x.i === f.i);
    if (!r || r.drop || !r.text) continue;
    const v = validCites({ kind: f.point.kind, text: r.text, cites: r.cites }, reviews);
    if (v) out.push(v);
  }
  return out;
}

/** Text without punctuation or spaces, for comparing two points. */
function bare(t: string): string {
  return t.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}

function bigrams(t: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + 1 < t.length; i++) out.add(t.slice(i, i + 2));
  return out;
}

/**
 * Two points say the same (fix b): one's text holds the other's, or most of the shorter one's
 * character pairs are in the longer one (measured on round 3: "絵が綺麗で好みだと好評" and
 * "絵が綺麗で好みだという声がある" share 8 of 10).
 */
export function samePoint(a: string, b: string): boolean {
  const x = bare(a);
  const y = bare(b);
  if (!x || !y) return false;
  if (x.includes(y) || y.includes(x)) return true;
  const bx = bigrams(x);
  const by = bigrams(y);
  const small = bx.size <= by.size ? bx : by;
  const large = small === bx ? by : bx;
  if (small.size < 6) return false;
  let common = 0;
  for (const g of small) if (large.has(g)) common += 1;
  return common / small.size >= 0.7;
}

/**
 * The card's shown points: the first check's passed points, then each rewritten point that
 * passed its check and says nothing already shown (fix b). Learners' line last.
 */
export function shownPoints(
  first: WrittenPoint[],
  check1: Record<string, unknown> | null,
  fixed: WrittenPoint[],
  check2: Record<string, unknown> | null,
): WrittenPoint[] {
  const kept: WrittenPoint[] = [];
  first.forEach((p, i) => {
    const v = verdictOf(check1, i);
    const b = passes(v) ? backedPoint(p, v) : null;
    if (b) kept.push(b);
  });
  const firstKept = [...kept];
  fixed.forEach((p, i) => {
    const v = verdictOf(check2, i);
    if (!passes(v)) return;
    if (v?.sameAs && /^S\d+$/.test(v.sameAs) && Number(v.sameAs.slice(1)) < firstKept.length)
      return;
    const b = backedPoint(p, v);
    if (!b || kept.some((k) => samePoint(k.text, b.text))) return;
    kept.push(b);
  });
  return [
    ...kept.filter((p) => p.kind !== 'learners'),
    ...kept.filter((p) => p.kind === 'learners'),
  ];
}

/** A card is shown with at least this many main points (learners' line not counted). */
export const MIN_SHOWN = 2;

export function mainCount(points: { kind: PointKind }[]): number {
  return points.filter((p) => p.kind !== 'learners').length;
}

export function toCardPoints(points: WrittenPoint[], reviews: ModelReview[]): CardPoint[] {
  const byId = new Map(reviews.map((r) => [r.id, r]));
  return points.map((p) => ({
    kind: p.kind,
    text: p.text,
    cites: p.cites
      .map((c) => byId.get(c))
      .filter((r): r is ModelReview => !!r)
      .map((r) => ({ site: r.site, reviewId: r.reviewId })),
  }));
}
