/**
 * The check of the tags the models suggest (the user, 2026-12-29: "There should not be any rules
 * that call out specific books. All cleanup rules must be universally applicable"): for every tag
 * only the models gave a book, both models of the stronger pair must point at the words of the
 * title or the description that show it, by the tag's meaning in Settings. The words are looked up
 * in the text here, never taken on trust. A tag without such words is not added.
 *
 * The shelves a store puts a book on are not shown: a shelf is no statement about the story
 * (学園 on a comedy about currency trading). Nothing here knows a book, a library or a tag.
 *
 * Its own stage in the AI queue, as every question that has a prompt of its own (your-tags.ts).
 */
import { createHash } from 'crypto';
import type { AiRunner } from '../../ai/runner';
import type { AiStageSpec, StoredAnswer } from '../../ai/types';
import { evidenceForm } from '../../ai/evidence-check';
import { STAGE5_EN_SPEC } from './en/prompt';
import { STAGE5_SPEC } from './prompt';
import { startName, userTags, type TagLang, type TagListSetting } from './tag-list';
import { BY_ID } from './vocab';

export const CONFIRM_STAGE: Record<TagLang, string> = {
  ja: 'calibre5confirm',
  en: 'calibre5enconfirm',
};
/** Raised whenever the question's words, the text sent or the schema change. */
export const CONFIRM_PROMPT = 'confirm-v1';
export const CONFIRM_EVIDENCE_VERSION = 1;
export const CONFIRM_ROLES = ['upgradePrimary', 'upgradeSecondary'] as const;

export interface ConfirmTag {
  id: string;
  name: string;
  meaning: string | null;
}

export interface ConfirmEvidence {
  title: string;
  /** The description, or the first pages when there is none. */
  text: string | null;
  tags: ConfirmTag[];
}

export interface ConfirmAnswer {
  /** Tag name -> the words the model pointed at, only for tags it says they show. */
  shown: Record<string, string>;
  [k: string]: unknown;
}

const SYSTEM = `You check the tags suggested for ONE book of a personal library before they are written. You get its title, its
description (or its first pages when there is no description) and the suggested tags, each with its meaning if it has one.

For each tag:
1. "words": copy the one passage of the title or the text that shows the tag best, exactly as it is written there, as short
   as it can be. "" when there is none.
2. "shows": true only when those words, read by someone who has never heard of this work, state that the tag is true of the
   story: its kind of story, where or when it mainly takes place, what a main character is, or a main thread of it.

"shows" is false when
- the words mention it in passing, in a list, or for a side character or a single scene;
- it has to be guessed or is only likely, or you know it from elsewhere and not from these words;
- the words name something near the tag but not what it means;
- the words are a figure of speech, a joke, a disguise, a dream or a play, and not the thing itself.
When in doubt, false: a missing tag is better than a wrong one.

Answer with ONLY this JSON object, every suggested tag once, its name exactly as given:
{"tags": [{"tag": name, "words": passage, "shows": true or false}]}`;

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
        required: ['tag', 'words', 'shows'],
        properties: {
          tag: { type: 'string' },
          words: { type: 'string' },
          shows: { type: 'boolean' },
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
  const shown: Record<string, string> = {};
  for (const x of list as Record<string, unknown>[])
    if (x && typeof x.tag === 'string' && typeof x.words === 'string' && x.shows === true)
      shown[nameForm(x.tag)] = x.words;
  return { shown };
}

export function confirmSpec(lang: TagLang): AiStageSpec<ConfirmEvidence> {
  return {
    stage: CONFIRM_STAGE[lang],
    promptVersion: CONFIRM_PROMPT,
    tasks: (lang === 'ja' ? STAGE5_SPEC : STAGE5_EN_SPEC).tasks,
    system: SYSTEM,
    userText: (e) =>
      JSON.stringify(
        {
          title: e.title,
          ...(e.text ? { text: e.text } : {}),
          suggested_tags: e.tags.map(asked),
        },
        null,
        1,
      ),
    schema: SCHEMA,
    schemaName: 'confirm_tags',
    parseAnswer: parse,
    evidenceText: (e) => `${e.title}\n${e.text ?? ''}`,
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

/** A book's question; null when there is nothing to check or no text to point at. */
export function confirmEvidence(
  book: { title: string; description?: string | null; opening_text?: string | null },
  tags: ConfirmTag[],
): ConfirmEvidence | null {
  if (!tags.length) return null;
  return { title: book.title, text: book.description || book.opening_text || null, tags };
}

/** How a tag stands in the question; an answer names it so, or by its name alone. */
const asked = (t: ConfirmTag): string => (t.meaning ? `${t.name}: ${t.meaning}` : t.name);

/** The words an answer gives for a tag; null when it says nothing shows it. */
export const wordsFor = (answer: ConfirmAnswer | null, t: ConfirmTag): string | null =>
  answer?.shown[nameForm(t.name)] ?? answer?.shown[nameForm(asked(t))] ?? null;

/** At least this many letters: a single character is found in almost any text. */
const MIN_WORDS = 2;

/** The tags one answer really shows: its words stand in the title or the text as they are. */
export function shownBy(answer: ConfirmAnswer | null, e: ConfirmEvidence): Set<string> {
  const out = new Set<string>();
  if (!answer) return out;
  const texts = [evidenceForm(e.title), evidenceForm(e.text ?? '')];
  for (const t of e.tags) {
    const words = evidenceForm(wordsFor(answer, t) ?? '');
    if (words.length >= MIN_WORDS && texts.some((x) => x.includes(words))) out.add(t.id);
  }
  return out;
}

const answerOf = (a: StoredAnswer | null): ConfirmAnswer | null =>
  a?.state === 'answered' && a.answer ? (a.answer as ConfirmAnswer) : null;

/** The tags both models show for a book; null while either has not answered. */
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
