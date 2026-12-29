/**
 * The user's tags of "Tags you can pick", asked in a question of their own (2026-12-28, the user:
 * "Nothing should be hardcoded or treated as special. I shouldn't have to make a code change to
 * add or remove a tag for ANY library, and ALL libraries should work as expected").
 *
 * A book is asked the stage's own question unchanged, and this short one beside it: which of the
 * user's tags (those with a name in the book's language) clearly fit. So adding, renaming or
 * removing a tag of the user's can never change what any book gets from the stage's own question,
 * and an existing book can be asked about one tag alone. A tag is written when both models of the
 * pair give it, under its name in the book's language: the same in every library.
 *
 * Its own stage in the AI queue (`calibre5tags`, English `calibre5entags`): the runner sends every
 * queued question of a stage and run with the stepping spec's prompt, so two questions never share
 * one. The models are the stage's own (the same model choices in Settings › AI).
 */
import { createHash } from 'crypto';
import type { AiRunner } from '../../ai/runner';
import type { AiStageSpec, StoredAnswer } from '../../ai/types';
import { stage5EnUserText, type Stage5EnEvidence } from './en/prompt';
import { STAGE5_SPEC, stage5UserText, type Stage5Evidence } from './prompt';
import { STAGE5_EN_SPEC } from './en/prompt';
import { EN_LABEL_KINDS } from './en/labels';
import { MANGA_PAIR_HELD } from './decide';
import { BY_ID } from './vocab';
import { askedTags, tagsFor, type TagLang, type TagListSetting, type UserTag } from './tag-list';

export const YOUR_TAGS_STAGE: Record<TagLang, string> = {
  ja: 'calibre5tags',
  en: 'calibre5entags',
};
/** Raised whenever the question's words or the schema change. */
export const YOUR_TAGS_PROMPT = 'tags-v1';
export const YOUR_TAGS_EVIDENCE_VERSION = 1;

export type AskedTag = UserTag & { name: string };

export interface YourTagsAnswer {
  /** Ids of the tags the model gave. */
  tags: string[];
  [k: string]: unknown;
}

const KIND: Record<UserTag['group'], string> = {
  genre: 'a genre',
  subject: 'a nonfiction subject',
  tag: 'a story tag',
  adaptation: 'an adaptation',
  format: 'a format',
};

const line = (t: AskedTag) => `  ${t.name}: ${KIND[t.group]}${t.hint ? `. ${t.hint}` : ''}`;

const system = (lang: TagLang, tags: readonly AskedTag[]): string =>
  lang === 'ja'
    ? `You check ONE Japanese book against a short list of tags for a personal library's filters. You get its title,
authors, format, the publisher's description (synopsis) and store categories, or the opening text when there is no
description.

For each tag below decide whether it clearly applies to this book. Give a tag only when the evidence given shows it,
none that are doubtful: most books get none. Base it on the evidence given; do not rely on what you may remember about
the title unless the evidence agrees.

Tags:
${tags.map(line).join('\n')}

Answer with ONLY this JSON object, the tags written exactly as above:
{"tags": [tags]}`
    : `You check ONE English-language book against a short list of tags for a personal library's filters. You get its
title, authors, format, the publisher's description, the categories its sources give it, or its first pages when there
is no description.

For each tag below decide whether it clearly applies to this book. Give a tag only when the evidence given shows it,
none that are doubtful: most books get none. Base it on the evidence given; do not rely on what you may remember about
the title unless the evidence agrees.

Tags:
${tags.map(line).join('\n')}

Answer with ONLY this JSON object, the tags written exactly as above:
{"tags": [tags]}`;

const schema = (tags: readonly AskedTag[]) => ({
  type: 'object',
  additionalProperties: false,
  required: ['tags'],
  properties: { tags: { type: 'array', items: { type: 'string', enum: tags.map((t) => t.name) } } },
});

/** An answer's names (or ids) as the tags' ids; anything else is dropped. */
function parse(raw: unknown, tags: readonly AskedTag[]): YourTagsAnswer | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const given = (raw as Record<string, unknown>).tags;
  if (!Array.isArray(given)) return null;
  const byName = new Map<string, string>();
  for (const t of tags) {
    byName.set(t.name.normalize('NFKC').toLowerCase(), t.id);
    byName.set(t.id.normalize('NFKC').toLowerCase(), t.id);
  }
  const out = new Set<string>();
  for (const g of given) {
    if (typeof g !== 'string') continue;
    const bare = g
      .replace(/[:：].*$/, '')
      .trim()
      .normalize('NFKC')
      .toLowerCase();
    const id = byName.get(g.trim().normalize('NFKC').toLowerCase()) ?? byName.get(bare);
    if (id) out.add(id);
  }
  return { tags: [...out].sort() };
}

/** The same question about books already in the libraries (tag-looks.ts), in a queue of its own. */
export const TAG_LOOK_STAGE: Record<TagLang, string> = {
  ja: 'calibre5look',
  en: 'calibre5enlook',
};

export type YourTagsSpec = AiStageSpec<Stage5Evidence | Stage5EnEvidence> & {
  lang: TagLang;
  asked: readonly AskedTag[];
};

/** The question's version: the tags asked, with their names and meanings. */
export function yourTagsVersion(tags: readonly AskedTag[]): string {
  const hash = createHash('sha1')
    .update(JSON.stringify(tags.map((t) => [t.id, t.group, t.name, t.hint ?? '']).sort()))
    .digest('hex')
    .slice(0, 10);
  return `${YOUR_TAGS_PROMPT}-${hash}`;
}

/**
 * The question for books of a language with the list as it is now; null when the user has no tag
 * with a name in that language (then nothing is asked). `only`: just these tags' ids (looking for
 * one tag in existing books).
 */
export function yourTagsSpec(
  list: TagListSetting,
  lang: TagLang,
  only?: ReadonlySet<string>,
): YourTagsSpec | null {
  const tags = askedTags(list, lang)
    .filter((t) => !only || only.has(t.id))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (!tags.length) return null;
  const base = lang === 'ja' ? STAGE5_SPEC : STAGE5_EN_SPEC;
  // A batch is read by the spec that is stepping, which may ask about other tags: every tag of the
  // list is kept, and `yourTagsOf` takes the ones asked.
  const all = only ? askedTags(list, lang) : tags;
  return {
    stage: (only ? TAG_LOOK_STAGE : YOUR_TAGS_STAGE)[lang],
    promptVersion: yourTagsVersion(tags),
    // The stage's own model choices: the question is part of the stage.
    tasks: base.tasks,
    system: system(lang, tags),
    userText: (lang === 'ja' ? stage5UserText : stage5EnUserText) as (
      e: Stage5Evidence | Stage5EnEvidence,
    ) => string,
    schema: schema(tags),
    schemaName: 'your_tags',
    parseAnswer: (raw: unknown) => parse(raw, all),
    // A batch collected after the list changed: the answer is read by the tags on the list now
    // (ids never change), which is all a book can still get.
    parseVersion: (_version, raw) => parse(raw, all),
    evidenceText: () => '',
    lang,
    asked: tags,
  };
}

/** The pair asked about the user's tags: the stronger models, as for every new book. */
export const YOUR_ROLES = ['upgradePrimary', 'upgradeSecondary'] as const;

/** A book's own terms with the user's tags both models gave (the source `list`). */
export function withYourTags<T extends { terms: Record<string, string[]> }>(
  own: T,
  tags: ReadonlySet<string>,
): T {
  if (!tags.size) return own;
  const terms = { ...own.terms };
  for (const id of tags) terms[id] = [...(terms[id] ?? []).filter((s) => s !== 'list'), 'list'];
  return { ...own, terms };
}

const given = (a: StoredAnswer | null): Set<string> | null =>
  a?.state === 'answered' && a.answer ? new Set((a.answer as YourTagsAnswer).tags) : null;

/**
 * The user's tags both models of a pair gave a book: only tags on the list now with a name in the
 * book's language. Empty unless both answered.
 */
export function yourTagsOf(
  runner: Pick<AiRunner, 'answerOf'>,
  spec: YourTagsSpec | null,
  roles: readonly [string, string],
  key: string,
): Set<string> {
  const out = new Set<string>();
  if (!spec) return out;
  const a = given(runner.answerOf(spec, roles[0], key));
  const b = given(runner.answerOf(spec, roles[1], key));
  if (!a || !b) return out;
  for (const t of spec.asked) if (a.has(t.id) && b.has(t.id)) out.add(t.id);
  return out;
}

/**
 * The starting tags whose meaning the user changed that both models answered about for a book: the
 * stage's own question put them with the old meaning, so what it says of them is not used
 * (`withoutAsked`). None while a book was not asked the new question: then the old answer stands.
 */
export function askedAnew(
  runner: Pick<AiRunner, 'answerOf'>,
  spec: YourTagsSpec | null,
  roles: readonly [string, string],
  key: string,
): Set<string> {
  const out = new Set<string>();
  const mine = spec?.asked.filter((t) => BY_ID.has(t.id)) ?? [];
  if (!spec || !mine.length) return out;
  if (!roles.every((r) => given(runner.answerOf(spec, r, key)))) return out;
  for (const t of mine) out.add(t.id);
  return out;
}

/** An answer to the stage's own question without some tags. The same object where none is there. */
export function withoutAsked<T extends { genres: string[]; subjects: string[]; tags: string[] }>(
  answer: T | null,
  ids: ReadonlySet<string>,
): T | null {
  if (!answer || !ids.size) return answer;
  const keep = (l: string[]) => l.filter((id) => !ids.has(id));
  return {
    ...answer,
    genres: keep(answer.genres),
    subjects: keep(answer.subjects),
    tags: keep(answer.tags),
  };
}

/** The tags the user added, of the ones given. */
export const addedOnly = (ids: ReadonlySet<string>): Set<string> =>
  new Set([...ids].filter((id) => !BY_ID.has(id)));

/**
 * A manga's terms of the stronger pair with the starting tags it gave under their changed meaning:
 * they wait behind the same gate and the same switch as every starting tag the pair gives a manga
 * (rules 17), and never one the pair got wrong on manga.
 */
export function pairWithAnew(pair: Set<string>, given: ReadonlySet<string>): Set<string> {
  for (const id of given) if (BY_ID.has(id) && !MANGA_PAIR_HELD.has(id)) pair.add(id);
  return pair;
}

/**
 * The user's tags RanobeDB states for the book's series (the user, 2026-12-28: "RanobeDB's tags
 * count."): a tag on the list with a name in the book's language, whose RanobeDB names (its
 * English name unless others are set) include one of the series' tags. As for the list's starting
 * tags, RanobeDB alone is enough. Checked on the 79 novels it tags with the user's three tags:
 * 60 confirmed, none found wrong (docs/design/tag-list-all-libraries.md, proof 5.2).
 */
export function yourTagsFromRanobedb(
  list: TagListSetting,
  lang: TagLang,
  tags: readonly { name?: unknown }[] | null | undefined,
): Set<string> {
  const out = new Set<string>();
  if (!tags?.length) return out;
  const names = new Set(
    tags.map((t) => (typeof t.name === 'string' ? t.name.trim().toLowerCase() : '')),
  );
  for (const t of tagsFor(list, lang)) if (t.ranobedb.some((n) => names.has(n))) out.add(t.id);
  return out;
}

/** The ids of the stage's own terms taken off the list (a format stays: a book has one). */
export function removedTermIds(list: TagListSetting): Set<string> {
  const off = new Set(list.removed.map((l) => l.toLowerCase()));
  const out = new Set<string>();
  if (!off.size) return out;
  for (const t of BY_ID.values())
    if (t.kind !== 'format' && off.has(t.ja.toLowerCase())) out.add(t.id);
  return out;
}

/**
 * A change with the user's tags added under their names: never a name the book has, nor one the
 * cleanup added before and the user took off since.
 */
export function withYourNames<T extends { add: string[] }>(
  change: T,
  names: readonly string[],
  current: readonly string[],
  addedBefore: readonly string[],
): T {
  if (!names.length) return change;
  const have = new Set([...current, ...change.add].map((t) => t.toLowerCase()));
  const tookOff = new Set(addedBefore.map((t) => t.toLowerCase()).filter((t) => !have.has(t)));
  const more = names.filter((n) => !have.has(n.toLowerCase()) && !tookOff.has(n.toLowerCase()));
  return more.length ? { ...change, add: [...change.add, ...more].sort() } : change;
}

/**
 * An English new book's change as it can be written while a set of the stage's own terms is paused:
 * where the planner would hold it, the same change without the story tags (then without the genres
 * and subjects too), and then it only adds: nothing is taken off a book that did not get all of its
 * terms. A change still held is returned whole (held, as before).
 */
export function withoutPaused<T extends { add: string[]; remove: string[]; imported: string[] }>(
  change: T,
  held: (newJson: string) => boolean,
): T {
  if (!held(JSON.stringify(change))) return change;
  const kind = (l: string) => EN_LABEL_KINDS.get(l.toLowerCase());
  for (const drop of [['tag'], ['tag', 'genre', 'subject']]) {
    const add = change.add.filter((l) => !drop.includes(kind(l) ?? ''));
    if (add.length === change.add.length) continue;
    const less = { ...change, add, remove: [], imported: [] };
    if (!held(JSON.stringify(less))) return less;
  }
  return change;
}
