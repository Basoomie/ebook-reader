/**
 * The check of the tags only the models suggest (the user, 2026-12-29: "There should not be any
 * rules that call out specific books. All cleanup rules must be universally applicable"): both
 * models are shown the book itself (book-look.ts: its pages, or its text) and must each say that the
 * tag is true of it and where it shows. The place is checked here, never taken on trust: a page must
 * be one of those shown, words must stand in the text shown. Otherwise the tag is not added.
 *
 * The first version read the title and description alone; measured on 468 books on 2026-12-30 it
 * let 14 of 47 wrong tags through and stopped more than half of the right ones: a blurb states what
 * the volume does not bear out, and leaves out what it does.
 *
 * Nothing here knows a book, a library or a tag. Its own stage in the AI queue, as every question
 * that has a prompt of its own (your-tags.ts).
 */
import { createHash } from 'crypto';
import type { AiRunner } from '../../ai/runner';
import type { AiStageSpec, StoredAnswer } from '../../ai/types';
import { evidenceForm } from '../../ai/evidence-check';
import type { BookLook } from './book-look';
import { STAGE5_EN_SPEC } from './en/prompt';
import { STAGE5_SPEC } from './prompt';
import { startName, userTags, type TagLang, type TagListSetting } from './tag-list';
import { BY_ID } from './vocab';

export const CONFIRM_STAGE: Record<TagLang, string> = {
  ja: 'calibre5confirm',
  en: 'calibre5enconfirm',
};
/** Raised whenever the question's words, what is shown or the schema change. */
export const CONFIRM_PROMPT = 'confirm-v2';
export const CONFIRM_EVIDENCE_VERSION = 2;
/** The pairs of models the stage's settings name. */
export const CONFIRM_PAIRS = {
  cheaper: ['primary', 'secondary'],
  stronger: ['upgradePrimary', 'upgradeSecondary'],
} as const;
export type ConfirmPair = keyof typeof CONFIRM_PAIRS;

export interface ConfirmTag {
  id: string;
  name: string;
  meaning: string | null;
}

export interface ConfirmEvidence {
  title: string;
  series: string | null;
  description: string | null;
  look: BookLook;
  tags: ConfirmTag[];
}

export interface ConfirmShown {
  words: string;
  pages: number[];
}
export interface ConfirmAnswer {
  /** Tag name -> where it shows, only for the tags it says are true of the book. */
  shown: Record<string, ConfirmShown>;
  [k: string]: unknown;
}

const SYSTEM = `You check the genre and story tags suggested for ONE book of a personal library before they are written. You get its
title, series and description, and the book itself: either sheets of its pages (each sheet has up to eight pages, left to
right and then down, their page numbers are given; Japanese pages read right to left inside) or its text (the beginning,
then passages from across the book, divided by "[…]"). You only see a part of the book.

Decide each suggested tag for this volume, by the tag's meaning if one is given:
- "fits" is true when the book is plainly this, or when nobody looking under that tag would call the book misfiled. A
  setting, a main character or a premise that the series name or the description states counts for the volume, as long as
  what you see of the book agrees with it.
- "fits" is false when the tag is only touched on: a side character, one scene, one of many inhabitants of the world, a
  passing word, a figure of speech, a disguise, a dream, a joke or an advertisement for another book; when it means
  something near but not this; or when you only suppose it.
- Check the description against the book. Where they disagree, the book is right.
- Do not use what you know of the work from elsewhere.

For each tag also say where it shows:
- "pages": the numbers of the pages shown to you that show it best (at most 4); [] when you were given text.
- "words": for a text, one short passage copied exactly from the text shown; for pages, a few words on what they show.

Answer with ONLY this JSON object, every suggested tag once:
{"tags": [{"tag": the tag's name, "pages": [numbers], "words": text, "fits": true or false}]}`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['tags'],
  properties: {
    tags: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['tag', 'pages', 'words', 'fits'],
        properties: {
          tag: { type: 'string' },
          pages: { type: 'array', items: { type: 'integer' } },
          words: { type: 'string' },
          fits: { type: 'boolean' },
        },
      },
    },
  },
};

const nameForm = (s: string) => s.normalize('NFKC').trim().toLowerCase();

function parse(raw: unknown): ConfirmAnswer | null {
  if (!raw || typeof raw !== 'object') return null;
  const list = (raw as { tags?: unknown }).tags;
  if (!Array.isArray(list)) return null;
  const shown: Record<string, ConfirmShown> = {};
  for (const x of list as Record<string, unknown>[])
    if (x && typeof x.tag === 'string' && typeof x.words === 'string' && x.fits === true)
      shown[nameForm(x.tag)] = {
        words: x.words,
        pages: Array.isArray(x.pages)
          ? x.pages.filter((n): n is number => Number.isInteger(n))
          : [],
      };
  return { shown };
}

/** How a tag stands in the question; an answer names it so, or by its name alone. */
const asked = (t: ConfirmTag): string => (t.meaning ? `${t.name}: ${t.meaning}` : t.name);

function userText(e: ConfirmEvidence): string {
  const l = e.look;
  return JSON.stringify(
    {
      title: e.title,
      ...(e.series ? { series: e.series } : {}),
      ...(e.description ? { description: e.description } : {}),
      suggested_tags: e.tags.map(asked),
      ...(l.kind === 'pages'
        ? {
            pages_in_the_book: l.of,
            sheets: l.shown.map((p, n) => ({ sheet: n + 1, pages: p.join(', ') })),
          }
        : { text_of_the_book: l.text }),
    },
    null,
    1,
  );
}

export function confirmSpec(lang: TagLang): AiStageSpec<ConfirmEvidence> {
  return {
    stage: CONFIRM_STAGE[lang],
    promptVersion: CONFIRM_PROMPT,
    tasks: (lang === 'ja' ? STAGE5_SPEC : STAGE5_EN_SPEC).tasks,
    system: SYSTEM,
    userText,
    pictures: (e) => (e.look.kind === 'pages' ? e.look.sheets : []),
    schema: SCHEMA,
    schemaName: 'confirm_tags',
    parseAnswer: parse,
    evidenceText: (e) => `${e.title}\n${e.look.kind === 'text' ? e.look.text : ''}`,
    // Questions with pictures are about 1 MB each; the estimate follows this stage's own answers.
    request: { maxBatch: 60, expectedOutputTokens: 400 },
  };
}

/** The tags to check with their names and meanings as the user has them in Settings now. */
export function confirmTags(
  list: TagListSetting,
  lang: TagLang,
  ids: Iterable<string>,
): ConfirmTag[] {
  const mine = new Map(userTags(list).map((t) => [t.id, t]));
  return [...new Set(ids)].sort().flatMap((id) => {
    const start = BY_ID.get(id);
    const own = mine.get(id);
    const name = start ? startName(list, start, lang) : lang === 'ja' ? own?.ja : own?.en;
    if (!name) return [];
    const meaning = list.meanings?.[id] ?? start?.hint ?? own?.hint ?? null;
    // Without a meaning of its own, its name in the other language says what is meant.
    const other = start ? startName(list, start, lang === 'ja' ? 'en' : 'ja') : null;
    return [{ id, name, meaning: meaning ?? other }];
  });
}

/** Where an answer says a tag shows; null when it does not call the tag true. */
export const placeFor = (answer: ConfirmAnswer | null, t: ConfirmTag): ConfirmShown | null =>
  answer?.shown[nameForm(t.name)] ?? answer?.shown[nameForm(asked(t))] ?? null;

/** At least this many letters: a single character is found in almost any text. */
const MIN_WORDS = 2;

/** The tags one answer really shows: a page it was given, or words that stand in the text. */
export function shownBy(answer: ConfirmAnswer | null, e: ConfirmEvidence): Set<string> {
  const out = new Set<string>();
  const l = e.look;
  const pages = new Set(l.kind === 'pages' ? l.shown.flat() : []);
  const text = l.kind === 'text' ? evidenceForm(l.text) : '';
  for (const t of e.tags) {
    const at = placeFor(answer, t);
    if (!at) continue;
    const words = evidenceForm(at.words);
    if (
      l.kind === 'pages'
        ? at.pages.some((n) => pages.has(n))
        : words.length >= MIN_WORDS && text.includes(words)
    )
      out.add(t.id);
  }
  return out;
}

const answerOf = (a: StoredAnswer | null): ConfirmAnswer | null =>
  a?.state === 'answered' && a.answer ? (a.answer as ConfirmAnswer) : null;

/** The tags both models show for a book; null while either has not answered (nothing is added). */
export function confirmedOf(
  runner: Pick<AiRunner, 'answerOf'>,
  spec: AiStageSpec<ConfirmEvidence>,
  roles: readonly [string, string],
  key: string,
  e: ConfirmEvidence,
): Set<string> | null {
  const [a, b] = roles.map((r) => answerOf(runner.answerOf(spec, r, key)));
  if (!a || !b) return null;
  const second = shownBy(b, e);
  return new Set([...shownBy(a, e)].filter((id) => second.has(id)));
}

/** One text for one question: another set of tags, names or meanings is another question. */
export const confirmHash = (e: ConfirmEvidence): string =>
  createHash('sha1').update(JSON.stringify(e)).digest('hex').slice(0, 16);
