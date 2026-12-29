/**
 * Anki cards from a book: how each step asks the models (the shared AI layer's `AiStageSpec`).
 * The measuring step's instructions (docs/design/anki-cards.md "The measuring step"); they are
 * adjusted from what the measuring shows, and every change raises `CARDS_PROMPT_VERSION`.
 *
 * Every step's evidence is built only from the book and from answers already stored, in a fixed
 * order, so the same step always asks the same question and is answered from the store.
 *
 * The rules every prompt follows (the user, 2026-12-23): nothing that isn't in this book, no
 * opinion, nothing stronger or weaker than the book has it; no fluff, no target numbers; a
 * book or chapter with nothing worth a card says so.
 */
import type { AiEffort, AiStageSpec } from '../ai/types';
import { MODELS, modelOfRole, type ModelRole } from '../summaries/specs';
import { FACT_KINDS, type FactKind, type Importance } from './types';

export const CARDS_PROMPT_VERSION = 'c1.2';
/** The steps changed since (a step's own version, so the other steps' stored answers stay good). */
const CHANGED_VERSION = 'c1.3';
const EFFORT: AiEffort = 'high';

/** A role's task is "cards.<role>" (the summaries' short names, or a model id). */
export const CARD_TASKS: Record<ModelRole, string> = new Proxy({} as Record<ModelRole, string>, {
  get: (_t, role) => (typeof role === 'string' ? `cards.${role}` : undefined),
});
export function cardModelForTask(task: string): string {
  return task.startsWith('cards.') ? modelOfRole(task.slice('cards.'.length)) : '';
}
export const CARD_MODELS: string[] = Object.values(MODELS);

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

const NEVER_INVENT = `- Use only this book's text. Never add anything from other books, from general knowledge or of your own (no opinion, no judgment, no correction), even if you know the subject and even if the book is wrong or out of date: state what the book says.
- Never make a claim stronger, weaker, more general or more exact than the book has it. Keep its numbers, units, names and conditions exactly as the book writes them. What the book presents as a guess, an anecdote or one person's experience stays that.
- Keep every word that limits a claim (some, many, most, often, sometimes, partly, may, can, about, up to, one of): "some patients improved" never becomes "patients improved", and "one reason" never becomes "the reason". What the book says of the people it describes is not said of everyone like them. Never add a condition the book doesn't give, and never join two of its statements into one it doesn't make.
- When the book attributes a claim to someone (a researcher, a doctor, a study), say whose it is. Only what the book itself gives as that person's words, view or result is theirs: a sentence of the book's own next to a person's quote is the author's, not that person's. What someone did is not what they advised.
- Write names as the book writes them; never shorten one to initials the book doesn't use.`;

// ---------------------------------------------------------------------------------------------
// Read: the book into facts

export interface ReadEvidence {
  title: string;
  author: string;
  /** Every chapter of the book (the window's and the others), so the model knows where it is. */
  contents: { index: number; title: string }[];
  /** The chapters to read now. */
  chapters: { index: number; title: string; text: string }[];
}

export type NoItems = '' | 'nothing_worth_remembering' | 'not_content';
const NO_ITEMS: NoItems[] = ['', 'nothing_worth_remembering', 'not_content'];

export interface RawFact {
  kind: FactKind;
  topic: string;
  importance: Importance;
  text: string;
  quote: string;
}
export interface ReadAnswer {
  chapters: { chapter: number; none: NoItems; items: RawFact[] }[];
}

const factSchema = {
  type: 'object',
  additionalProperties: false,
  // The quote comes before the text: the passage is copied first, then only what it says is stated.
  required: ['kind', 'topic', 'importance', 'quote', 'text'],
  properties: {
    kind: { type: 'string', enum: FACT_KINDS },
    topic: { type: 'string' },
    importance: { type: 'integer', enum: [1, 2, 3] },
    quote: { type: 'string' },
    text: { type: 'string' },
  },
};

function parseFacts(raw: unknown): RawFact[] {
  if (!Array.isArray(raw)) return [];
  const out: RawFact[] = [];
  for (const x of raw as Record<string, unknown>[]) {
    if (!x || typeof x !== 'object') continue;
    if (!FACT_KINDS.includes(x.kind as FactKind)) continue;
    if (typeof x.text !== 'string' || typeof x.quote !== 'string') continue;
    if (!x.text.trim() || !x.quote.trim()) continue;
    const imp = x.importance === 3 || x.importance === 2 ? x.importance : 1;
    out.push({
      kind: x.kind as FactKind,
      topic: typeof x.topic === 'string' ? x.topic.trim() : '',
      importance: imp,
      text: x.text.trim(),
      quote: x.quote.trim(),
    });
  }
  return out;
}

const READ_RULES = `Kinds:
- concept: a named idea or term the book defines or explains (what it is, as the book puts it).
- finding: a result, figure or factual claim the book states.
- study: a study, experiment or case the book describes. Give its parts as separate items of kind study: what was done; what was found; what the author concludes from it (as far as the book gives each).
- mechanism: why or how something happens (cause and effect), as the book explains it.
- comparison: a difference between two things the book tells apart. One item per difference.
- step: one step of an ordered procedure or technique the book teaches. One item per step, in the book's order. Name the procedure; number a step only when the book does.
- action: something the book tells the reader to do, with the situation or goal it is for.
- model: a framework or principle with parts. One item for what it says as a whole, one per part.

Rules:
${NEVER_INVENT}
- Work item by item: first copy the passage (quote), then state what that passage says (text). The text says nothing the quote doesn't: only the name of the person, study, group or technique it is about may come from elsewhere in the chapter. When you want to say more, that is another item with a quote of its own.
- Each item states one thing, in one sentence: one result, one reason, one difference, one step, one piece of advice. Two things are two items, even when the book gives them in one sentence; a shared topic keeps them together. Never sum up a paragraph in one item, and never link two statements with "so", "because", "which", "after" or "like" unless the quote links them that way. Each can be asked and answered, and reads on its own: name what it is about and whom it was seen in; no "this", "it", "the study" or "he" pointing at something the item doesn't name.
- Before you go on to the next item, compare the text with the quote once more: every "most", "some", "many", "often", "may", "seemed", "about" and "up to" of the quote is still there, and nobody is credited with a sentence that is the author's.
- Worth remembering only: ideas, results, explanations, techniques and advice. Not the story around them (scenes, travel, what people looked like, the author's day), not filler, not a point the book repeats (give it once, where the book makes it best). A chapter may have many items or none. There is no target number: never pad, and never leave out something worth remembering. Go through the chapter from its first paragraph to its last. The chapter's own line of thought counts as much as its studies and numbers: what it says is wrong or misunderstood, what causes it, what it says helps and why, and what it concludes.
- topic: a short label in the book's own words (2 to 6 words) for the study, procedure, comparison or model an item belongs to; items of the same one carry exactly the same label. "" for an item that stands alone.
- importance: 3 = central to the book (its main ideas, and the advice it most wants followed); 2 = supports a main idea; 1 = a detail worth keeping.
- quote: a passage copied exactly, character for character, from that chapter: one continuous passage of about 8 to 60 words, no ellipsis, no changes, whole sentences where you can.
- none: "" for a chapter with items; "nothing_worth_remembering" for a chapter of the book's content that holds nothing worth remembering; "not_content" for one that isn't the book's content (a contents page, a part title, acknowledgements, notes, an advertisement). Both without items.
- Use the chapter numbers given in the text. Write the items in the book's language.`;

function contentsBlock(contents: ReadEvidence['contents']): string {
  return contents.map((c) => `${c.index}: ${c.title}`).join('\n');
}
function chapterBlocks(chapters: ReadEvidence['chapters']): string {
  return chapters.map((c) => `=== Chapter ${c.index}: ${c.title} ===\n${c.text}`).join('\n\n');
}

export const READ_SPEC: AiStageSpec<ReadEvidence, ModelRole> = {
  stage: 'cards.read',
  promptVersion: `${CARDS_PROMPT_VERSION}.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You read chapters of a non-fiction book and list, chapter by chapter, what in them is worth remembering for good: what a reader would want to still know, or still do, a year after finishing the book. The list is used to make flashcards for spaced repetition.
${READ_RULES}
- Cover every chapter you are given, each once.`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\nTHE BOOK'S CHAPTERS:\n${contentsBlock(e.contents)}\n\nREAD THESE:\n\n${chapterBlocks(e.chapters)}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['chapters'],
    properties: {
      chapters: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['chapter', 'none', 'items'],
          properties: {
            chapter: { type: 'integer' },
            none: { type: 'string', enum: NO_ITEMS },
            items: { type: 'array', items: factSchema },
          },
        },
      },
    },
  },
  schemaName: 'chapter_facts',
  parseAnswer: (raw) => {
    const r = raw as { chapters?: unknown };
    if (!r || !Array.isArray(r.chapters)) return null;
    const chapters: ReadAnswer['chapters'] = [];
    for (const c of r.chapters as Record<string, unknown>[]) {
      if (!c || typeof c.chapter !== 'number') continue;
      chapters.push({
        chapter: c.chapter,
        none: NO_ITEMS.includes(c.none as NoItems) ? (c.none as NoItems) : '',
        items: parseFacts(c.items),
      });
    }
    return { chapters };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 64_000,
    timeoutSeconds: 1800,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 12_000,
  },
};

/** A chapter the first answer left out: asked again alone. */
export interface ReadChapterEvidence {
  title: string;
  author: string;
  contents: { index: number; title: string }[];
  chapter: { index: number; title: string; text: string };
}

export const READ_CHAPTER_SPEC: AiStageSpec<ReadChapterEvidence, ModelRole> = {
  stage: 'cards.read-chapter',
  promptVersion: `${CARDS_PROMPT_VERSION}.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You read one chapter of a non-fiction book and list what in it is worth remembering for good: what a reader would want to still know, or still do, a year after finishing the book. The list is used to make flashcards for spaced repetition.
${READ_RULES}`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\nTHE BOOK'S CHAPTERS:\n${contentsBlock(e.contents)}\n\nREAD THIS:\n\n=== Chapter ${e.chapter.index}: ${e.chapter.title} ===\n${e.chapter.text}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['none', 'items'],
    properties: {
      none: { type: 'string', enum: NO_ITEMS },
      items: { type: 'array', items: factSchema },
    },
  },
  schemaName: 'chapter_facts',
  parseAnswer: (raw) => {
    const r = raw as { none?: unknown; items?: unknown };
    if (!r || typeof r !== 'object') return null;
    return {
      none: NO_ITEMS.includes(r.none as NoItems) ? (r.none as NoItems) : '',
      items: parseFacts(r.items),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 32_000,
    timeoutSeconds: 1200,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 4_000,
  },
};

/** A second look at a chapter: what the first list misses. */
export interface ReadAgainEvidence extends ReadChapterEvidence {
  /** What the first reading listed, in its order. */
  listed: string[];
}

export const READ_AGAIN_SPEC: AiStageSpec<ReadAgainEvidence, ModelRole> = {
  stage: 'cards.read-again',
  promptVersion: `${CHANGED_VERSION}.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `A first reader went through one chapter of a non-fiction book and listed what in it is worth remembering for good: what a reader would want to still know, or still do, a year after finishing the book. The list is used to make flashcards for spaced repetition. You get the chapter and that list. Find what the list misses.
${READ_RULES}

The second look:
- Go through the chapter paragraph by paragraph. For each thing in it that is worth remembering, look for it in the list. Give it as an item when nothing in the list states it. When the list states only part of it, give the missing part as an item of its own.
- A first reading passes over statements that stand beside a stronger one. Look for them: what the book says is not known, not proven or never observed; what stayed the same while something else changed; how one thing grows or falls with another; what brought a change about; what the book says fails or warns against; what someone noticed while doing a technique; the result when a test was reversed.
- Never give again what the list already states, in other words, summed up or cut up. An empty list of items is a right answer: then none is "nothing_worth_remembering".`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\nTHE BOOK'S CHAPTERS:\n${contentsBlock(e.contents)}\n\nTHE CHAPTER:\n\n=== Chapter ${e.chapter.index}: ${e.chapter.title} ===\n${e.chapter.text}\n\nALREADY LISTED:\n${e.listed.map((x) => `- ${x}`).join('\n') || '(nothing)'}`,
  schema: READ_CHAPTER_SPEC.schema,
  schemaName: 'missed_facts',
  parseAnswer: READ_CHAPTER_SPEC.parseAnswer,
  evidenceText: () => '',
  onLimit: 'queue',
  request: READ_CHAPTER_SPEC.request,
};

/** The second look at one part of a chapter: a long chapter read in one go is skimmed. */
export interface ReadPartEvidence extends ReadAgainEvidence {
  part: { n: number; of: number; text: string };
}

export const READ_PART_SPEC: AiStageSpec<ReadPartEvidence, ModelRole> = {
  stage: 'cards.read-part',
  promptVersion: `c1.7.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `${READ_AGAIN_SPEC.system}
- This time you look at one PART of the chapter only. Go through that part sentence by sentence, from its first to its last. The whole chapter is given so that you know who and what the part speaks of, and whether the book takes back later what the part says; the list covers the whole chapter. Every quote comes from the part.
- What the book tells as what was taught, believed, assumed or claimed, and what it goes on to correct, is stated as that ("he had been taught that …", "it was held that …"), never as what the book holds.
- Easy to miss, so look for each: what the part says is not the case ("the crack does not come from the frost"); the aim or target of a step ("at least half of …", "until the dough has doubled"); and the caveat that limits a point the list already states ("… helps little unless …").`,
  userText: (e) =>
    `${READ_AGAIN_SPEC.userText(e)}\n\nTHE PART TO LOOK AT NOW (part ${e.part.n} of ${e.part.of} of chapter ${e.chapter.index}):\n\n${e.part.text}`,
  schema: READ_CHAPTER_SPEC.schema,
  schemaName: 'missed_facts',
  parseAnswer: READ_CHAPTER_SPEC.parseAnswer,
  evidenceText: () => '',
  onLimit: 'queue',
  request: READ_CHAPTER_SPEC.request,
};

// ---------------------------------------------------------------------------------------------
// Cross-check: pair the two readers' facts, check the single ones against the book

export interface PairEvidence {
  title: string;
  a: { id: string; chapter: number; text: string }[];
  b: { id: string; chapter: number; text: string }[];
}

export const PAIR_SPEC: AiStageSpec<PairEvidence, ModelRole> = {
  stage: 'cards.pair',
  promptVersion: `${CARDS_PROMPT_VERSION}.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `Two readers each listed facts from the same chapters of a non-fiction book. Pair every fact of list A with the fact of list B that states the same thing: the same claim, result, step or definition with the same details, perhaps worded differently. A fact pairs with at most one fact of the other list. Facts that only share a subject, that overlap only partly, or that differ in a number, a name or a condition are not a pair. Return only the pairs.`,
  userText: (e) =>
    `BOOK: ${e.title}\n\nLIST A:\n${e.a.map((x) => `${x.id} [ch ${x.chapter}] ${x.text}`).join('\n')}\n\nLIST B:\n${e.b.map((x) => `${x.id} [ch ${x.chapter}] ${x.text}`).join('\n')}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['pairs'],
    properties: {
      pairs: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['a', 'b'],
          properties: { a: { type: 'string' }, b: { type: 'string' } },
        },
      },
    },
  },
  schemaName: 'pairs',
  parseAnswer: (raw) => {
    const r = raw as { pairs?: unknown };
    if (!r || !Array.isArray(r.pairs)) return null;
    return {
      pairs: (r.pairs as Record<string, unknown>[])
        .filter((p) => p && typeof p.a === 'string' && typeof p.b === 'string')
        .map((p) => ({ a: p.a as string, b: p.b as string })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 64_000,
    timeoutSeconds: 1800,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 8_000,
  },
};

export type Verdict = 'supported' | 'partly' | 'not_supported';
const VERDICTS: Verdict[] = ['supported', 'partly', 'not_supported'];

const VERDICT_RULES = `Check every detail: the numbers and units, the names, the conditions, and above all these two, which are easy to miss. Limits: compare the claim with the text word for word for every "some", "many", "most", "often", "sometimes", "partly", "may", "about", "up to", "one of" and the like; a claim that drops one, adds one, or says of a whole group what the text says of some of it, is not supported. Speaker: whose statement or finding is it in the text? The text's own voice, its "I" and "me", is the AUTHOR's: a claim may give what it says to the author. One the text makes in its own voice is not that of a person it quotes nearby, and what someone did is not what they advised; a claim that gives it to the wrong person is not supported. parts: before anything else take the claim apart into every separate thing it says (who; what; of whom or how many of them; how often or how surely; when, in what order and for how long; why, or what leads to what) and give for each the words of the text that state it, copied exactly (book), or "" when no words do. Whenever the claim joins two things ("so", "because", "which", "after", "like", a list), the link is a part of its own: the text must link the same two things the same way. differs: the parts whose words in the text say less, more or something else than the claim does, in a few words; "" when there are none. Fill it in before the verdict; when it isn't empty the verdict isn't supported. supported: the text states everything the claim says, every detail as the claim has it. partly: some of it isn't in the text you got (it may be elsewhere in the book), and nothing in the text says otherwise. not_supported: the text says otherwise about any detail, or shows none of it. Judge only from the text; don't use what you know about the subject or the book.`;

const verdictSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['verdicts'],
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'parts', 'differs', 'verdict'],
        properties: {
          id: { type: 'string' },
          parts: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['says', 'book'],
              properties: { says: { type: 'string' }, book: { type: 'string' } },
            },
          },
          differs: { type: 'string' },
          verdict: { type: 'string', enum: VERDICTS },
        },
      },
    },
  },
};
function parseVerdicts(raw: unknown): Record<string, unknown> | null {
  const r = raw as { verdicts?: unknown };
  if (!r || !Array.isArray(r.verdicts)) return null;
  return {
    verdicts: (r.verdicts as Record<string, unknown>[])
      .filter((v) => v && typeof v.id === 'string' && VERDICTS.includes(v.verdict as Verdict))
      .map((v) => ({ id: v.id as string, verdict: v.verdict as Verdict, differs: str(v.differs) })),
  };
}

export interface SupportEvidence {
  title: string;
  author: string;
  claims: { id: string; text: string; passage: string }[];
}

export const SUPPORT_SPEC: AiStageSpec<SupportEvidence, ModelRole> = {
  stage: 'cards.support',
  promptVersion: `c2.0.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `For each claim about what a non-fiction book says, you get a passage from that book. Does the passage support the claim? ${VERDICT_RULES}`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\n${e.claims.map((c) => `CLAIM ${c.id}: ${c.text}\nPASSAGE:\n${c.passage}`).join('\n\n---\n\n')}`,
  schema: verdictSchema,
  schemaName: 'verdicts',
  parseAnswer: parseVerdicts,
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 32_000,
    timeoutSeconds: 1200,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 4_000,
  },
};

/** Claims a passage showed only partly: checked again against their whole chapter. */
export interface SupportChapterEvidence {
  title: string;
  author: string;
  chapter: { index: number; title: string; text: string };
  claims: { id: string; text: string }[];
}

export const SUPPORT_CHAPTER_SPEC: AiStageSpec<SupportChapterEvidence, ModelRole> = {
  stage: 'cards.support-chapter',
  promptVersion: `c2.0.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You get one whole chapter of a non-fiction book and claims about what it says. Does the chapter support each claim? What a claim says may be spread over the chapter. ${VERDICT_RULES}`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\n=== Chapter ${e.chapter.index}: ${e.chapter.title} ===\n${e.chapter.text}\n\nCLAIMS:\n${e.claims.map((c) => `CLAIM ${c.id}: ${c.text}`).join('\n')}`,
  schema: verdictSchema,
  schemaName: 'verdicts',
  parseAnswer: parseVerdicts,
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 32_000,
    timeoutSeconds: 1200,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 4_000,
  },
};

/**
 * The whole-chapter check of wordings made after the second check: they may tell a point as what
 * was taught or believed, which the plain check refused (it compared the caution with one passage).
 */
export const SUPPORT_STANDING_SPEC: AiStageSpec<SupportChapterEvidence, ModelRole> = {
  ...SUPPORT_CHAPTER_SPEC,
  stage: 'cards.support-standing',
  promptVersion: `c1.7.${EFFORT}`,
  system: `${SUPPORT_CHAPTER_SPEC.system} Standing: a claim may tell something as what a person was taught, believed, assumed or claimed, or as what was held until the book corrects it. That is supported when the chapter tells it that way, in those words or by going on to reject or correct it; the words that do so are the book's words for that part. A claim that states as true, or as the book's own view, what the chapter tells as someone's teaching or belief, or goes on to reject, is not supported. Whose words: the book's "I" and "me" are its author, and a claim may name the author for them. Where the chapter reports what a person said and goes on in the same thought without quotation marks ("…, she told me. …", "both agreed. …"), a claim may give those sentences to that person or to the chapter: neither is a reason to refuse it. Refuse for whose words they are only when the chapter clearly gives the point to someone else than the claim does.`,
};

// ---------------------------------------------------------------------------------------------
// The second check of the facts: each against its whole chapter, for what a passage can't show

export interface StandEvidence {
  title: string;
  author: string;
  chapter: { index: number; title: string; text: string };
  claims: { id: string; text: string }[];
}
export type StandVoice = 'book' | 'person' | 'held';
const STAND_VOICES: StandVoice[] = ['book', 'person', 'held'];
/** One thing a statement says happened to, was done by or belongs to someone, and the chapter's clause for it. */
export interface StandWhose {
  thing: string;
  says: string;
  words: string;
  named: string;
  others: string[];
  open: boolean;
}
export interface StandVerdict {
  id: string;
  voice: StandVoice;
  later: string;
  link: string;
  whose: StandWhose[];
  off: string;
}

export const STAND_SPEC: AiStageSpec<StandEvidence, ModelRole> = {
  stage: 'cards.stand',
  promptVersion: `c2.0.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You get one whole chapter of a non-fiction book and statements about what it says. Each was already compared with the passage it was taken from. You check what a single passage can't show: whose statement it is, whether the chapter stands by it, and whether the chapter makes the links the statement makes. The statements become flashcards that the reader learns as what the book says, so one that gives a rejected teaching as the book's view, or a reason the book never gives, teaches something wrong.
For each statement fill in these, in this order, only from the chapter, never from what you know:
- voice: how the chapter tells it. book: in the book's own voice, as something it holds. person: as what a named person, group or study says, found or did, and the statement says whose it is. held: as what someone was taught, believed, assumed or claimed, or as the common or older view: the chapter reports it without holding it itself ("the doctor had been taught that …", "for decades it was thought that …"). Sentences that follow such an opening and spell the teaching out belong to it, even when they no longer repeat "he was taught".
- later: the words anywhere else in the chapter that take the point back, reject it, correct it or limit it ("That turned out to be wrong.", "none of it was true", "but only in …"), copied exactly, at most about 30 words; "" when the chapter has none.
- link: when the statement joins two things (a reason or cause: "because", "so", "which makes", "therefore", "in order to"; a comparison; an order in time), the chapter's words that join the same two things the same way, copied exactly; "none" when the statement joins nothing; "" when the chapter states both things but doesn't join them that way.
- whose: one entry for each thing the statement says happened to, was done by or belongs to a named person, group, kind of creature or thing: at most three, the ones the statement is about; [] when it names none. thing: the statement's words for what happened. says: who or what the statement says it was. words: the chapter's clause that tells that thing, copied exactly: only the clause, from the comma, colon or dash before it to the one after it, not the whole sentence. named: the word or words inside that clause that say who or what, copied (a "he", "she", "it", "they" or "their" counts); "" when the clause itself has none. others: every person, group or kind of creature that the clause's sentence and the sentence before it name, each in the chapter's words, whether or not you take the clause to be about it. open: true when named is "" and the clause as written could be about more than one of the others (a clause after a colon or a comparison takes up what stands just before it as readily as the subject of its sentence); else false.
- off: what the statement has differently from the chapter, in one sentence; "" when nothing. It is off when: voice is held, or later isn't empty, and the statement still gives the point as true or as the book's or its author's own view, without saying that it was taught or believed or that the book corrects or limits it; it gives the point to another person than the chapter does, or to a person what the book says itself; link is ""; it drops or adds a limit ("some", "often", "may", "about") or a condition against the chapter's words; it gives a unit, a rate or a span of time the chapter doesn't give for that point ("per day", "each week", "a year": a count the chapter gives for a whole period is not a count per day); a whose entry has open true: the statement then says whose it was where the chapter leaves that open (the chapter's "symptoms eased", after it has spoken of both the patients and the volunteers, is not "the patients' symptoms eased"; naming the person or thing a "he", "she", "it" or "they" plainly stands for is not off); it says when or where something happened where the chapter leaves that open; or the chapter opens the passage by saying whose account it is or when it holds ("By some accounts, …", "Legend has it that …", "In winter, …"), the sentences after that opening still belong to it, and the statement gives the point as plain or general fact without it.
A statement that already tells the point the way the chapter does ("She had been taught that …", "In the conventional view, …") is not off. Don't call a statement off for leaving out a detail or a caveat the chapter gives elsewhere, unless that caveat takes the very point back, corrects it or says when it doesn't hold (then it stands under later): only for saying something the chapter doesn't.
Give every id you got exactly once, as it is written.`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\n=== Chapter ${e.chapter.index}: ${e.chapter.title} ===\n${e.chapter.text}\n\nSTATEMENTS:\n${e.claims.map((c) => `STATEMENT ${c.id}: ${c.text}`).join('\n')}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['verdicts'],
    properties: {
      verdicts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'voice', 'later', 'link', 'whose', 'off'],
          properties: {
            id: { type: 'string' },
            voice: { type: 'string', enum: STAND_VOICES },
            later: { type: 'string' },
            link: { type: 'string' },
            whose: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['thing', 'says', 'words', 'named', 'others', 'open'],
                properties: {
                  thing: { type: 'string' },
                  says: { type: 'string' },
                  words: { type: 'string' },
                  named: { type: 'string' },
                  others: { type: 'array', items: { type: 'string' } },
                  open: { type: 'boolean' },
                },
              },
            },
            off: { type: 'string' },
          },
        },
      },
    },
  },
  schemaName: 'standing',
  parseAnswer: (raw) => {
    const r = raw as { verdicts?: unknown };
    if (!r || !Array.isArray(r.verdicts)) return null;
    return {
      verdicts: (r.verdicts as Record<string, unknown>[])
        .filter(
          (v) => v && typeof v.id === 'string' && STAND_VOICES.includes(v.voice as StandVoice),
        )
        .map((v) => ({
          id: v.id as string,
          voice: v.voice as StandVoice,
          later: str(v.later),
          link: str(v.link),
          whose: (Array.isArray(v.whose) ? (v.whose as Record<string, unknown>[]) : [])
            .filter((w) => w && typeof w === 'object')
            .map((w) => ({
              thing: str(w.thing),
              says: str(w.says),
              words: str(w.words),
              named: str(w.named),
              others: Array.isArray(w.others) ? w.others.map((x) => str(x)).filter(Boolean) : [],
              open: w.open === true,
            })),
          off: str(v.off),
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 32_000,
    timeoutSeconds: 1200,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 6_000,
  },
};

// ---------------------------------------------------------------------------------------------
// Reword: a refused fact worded again from its chapter, with what the check found off

export interface RewordEvidence {
  title: string;
  author: string;
  /** The whole chapter: a book may take back pages later what it says here ("The textbooks were wrong"). */
  chapter: { index: number; title: string; text: string };
  facts: { id: string; text: string; off: string; quote: string }[];
}
export interface RewordAnswer {
  facts: { id: string; statements: { quote: string; text: string }[] }[];
}

export const REWORD_SPEC: AiStageSpec<RewordEvidence, ModelRole> = {
  stage: 'cards.reword',
  promptVersion: `c1.4.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `Statements about what a non-fiction book says were compared with the book, and these were refused. You get one whole chapter of the book, and for each statement what the check found off and the words of the chapter it was taken from (FROM). State again what the chapter says there about the same point, so that every word of it holds.
Rules:
${NEVER_INVENT}
- First copy the words of the chapter that say it (quote), then state what those words say (text). The text says nothing the quote doesn't: only the name of the person, study, group or technique it is about, and the caution of the rule after next, may come from elsewhere in the chapter.
- Correct what the check found off, and compare the rest with the chapter word for word yourself: the check may not name everything. Where the book gives a sentence in its own voice, credit it to nobody.
- Read the rest of the chapter for what it later says about the same point. When it takes the point back, limits it, or tells it as what was known, taught or believed until something else was found out, the text says so ("it was held that …"): never state as what the book holds true what the book itself goes on to correct.
- Keep the point of the statement, and as much of it as the chapter states. When it says two things, or links two things the chapter doesn't link, give each as a statement of its own with its own quote. Add no point the statement didn't have.
- Each statement is one sentence and reads on its own: name what it is about and whom it was seen in.
- When the chapter doesn't state the point at all, give no statements for it: leaving it out is right, a wording that only sounds safe is not.
- quote: copied exactly, character for character, from the chapter: one continuous piece of about 8 to 60 words, no ellipsis, no changes.
- Give every id you got exactly once, as it is written. Write in the book's language.`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\n=== Chapter ${e.chapter.index}: ${e.chapter.title} ===\n${e.chapter.text}\n\nREFUSED STATEMENTS:\n\n${e.facts.map((f) => `STATEMENT ${f.id}: ${f.text}\nOFF: ${f.off || 'not said'}\nFROM: ${f.quote.replace(/\s+/g, ' ')}`).join('\n\n')}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['facts'],
    properties: {
      facts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'statements'],
          properties: {
            id: { type: 'string' },
            statements: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['quote', 'text'],
                properties: { quote: { type: 'string' }, text: { type: 'string' } },
              },
            },
          },
        },
      },
    },
  },
  schemaName: 'reworded_facts',
  parseAnswer: (raw) => {
    const r = raw as { facts?: unknown };
    if (!r || !Array.isArray(r.facts)) return null;
    return {
      facts: (r.facts as Record<string, unknown>[])
        .filter((f) => f && typeof f.id === 'string' && Array.isArray(f.statements))
        .map((f) => ({
          id: f.id as string,
          statements: (f.statements as Record<string, unknown>[])
            .map((s) => ({ quote: str(s?.quote), text: str(s?.text) }))
            .filter((s) => s.quote && s.text),
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 32_000,
    timeoutSeconds: 1200,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 4_000,
  },
};

// ---------------------------------------------------------------------------------------------
// Write: checked facts into cards

export interface WriteEvidence {
  title: string;
  author: string;
  chapters: { index: number; title: string }[];
  facts: {
    id: string;
    chapter: number;
    kind: FactKind;
    topic: string;
    importance: Importance;
    text: string;
    quote: string;
  }[];
}

export interface WriteAnswer {
  cards: {
    kind: FactKind;
    front: string;
    back: string;
    cites: string[];
    quote_from: string;
    explanation: string;
    example: string;
    context: string;
    /** Ideas-first cards only. */
    action?: string;
    references?: string;
    reverse?: string;
  }[];
  no_card: { id: string; reason: string }[];
}

const cardSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'front', 'back', 'cites', 'quote_from', 'explanation', 'example', 'context'],
  properties: {
    kind: { type: 'string', enum: FACT_KINDS },
    front: { type: 'string' },
    back: { type: 'string' },
    cites: { type: 'array', items: { type: 'string' } },
    quote_from: { type: 'string' },
    explanation: { type: 'string' },
    example: { type: 'string' },
    context: { type: 'string' },
  },
};

/** The references as lines "who: what they are and which part of the card is theirs"; one without the second is left out. */
export function referenceLines(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim();
  if (!Array.isArray(raw)) return '';
  return (raw as Record<string, unknown>[])
    .filter((r) => r && str(r.name) && str(r.about))
    .map((r) => `${str(r.name)}: ${str(r.about)}`)
    .join('\n');
}

function parseCards(raw: unknown[]): WriteAnswer['cards'] {
  const cards: WriteAnswer['cards'] = [];
  for (const c of raw as Record<string, unknown>[]) {
    if (!c || typeof c !== 'object' || !FACT_KINDS.includes(c.kind as FactKind)) continue;
    cards.push({
      kind: c.kind as FactKind,
      front: str(c.front),
      back: str(c.back),
      cites: Array.isArray(c.cites)
        ? (c.cites.filter((x) => typeof x === 'string') as string[])
        : [],
      quote_from: str(c.quote_from),
      explanation: str(c.explanation),
      example: str(c.example),
      context: str(c.context),
      ...(typeof c.action === 'string' ? { action: c.action.trim() } : {}),
      ...(c.references === undefined ? {} : { references: referenceLines(c.references) }),
      ...(typeof c.reverse === 'string' ? { reverse: c.reverse.trim() } : {}),
    });
  }
  return cards;
}

const CARD_RULES = `Every card:
- asks for one thing and has one right answer, which its cited facts state. A fact that holds two things gets two cards: everything a fact says that is worth remembering is asked by a card, never only mentioned in an explanation or a context.
- front: a question or prompt that is understood without the book open, months later: it names its subject; never "the study", "the experiment in this chapter", "the author's friend" or "this technique" without saying which. It doesn't give the answer away and can't be answered with yes or no.
- back: the answer alone, as short as it can be while complete (a few words to two sentences). It doesn't repeat the question.
- uses only what its cited facts say, and settles nothing they leave open: when a fact doesn't say whose, who, how many, how long, when or where, no text of the card says it either. A fact's "symptoms eased" is not "her symptoms eased within weeks"; things a fact lists without counting them are not "the three causes".
- never asks where something stands in a list (which was named first, what was listed after X), unless the facts give the order as the steps of a procedure.
${NEVER_INVENT}
- A result, claim or study names its source in the front ("According to <the author>, …", or the researcher the fact names): the card states what the book says, and a book can be wrong. Name a person only for what the fact gives as theirs.
- The front keeps the claim's limits too: a question about what "some" did doesn't ask what all did.
- cites: the ids of the facts the card rests on (at least one), every fact whose content it uses, in any of its texts. quote_from: the one cited id whose quote best shows the answer.
- explanation: the why or how, only when a cited fact gives it and the back doesn't already say it; else "".
- example: the book's own example in the book's own words, only when a cited fact's QUOTE gives one: a sentence or part of one copied from that QUOTE exactly, nothing added, changed or put in front of it (join two parts with "…"); else "". Never an example in your own words.
- context: only for cards made from facts that share a topic: one or two sentences describing the whole (the study, the procedure, the comparison, the model), from those facts alone, the same text on every card of that topic; else "". It tells something: who did what, to whom, and how. A line that only names the subject ("These facts concern …") or only repeats the card is no context: then "". It is shown folded away on the back, never with the question, so the front must still stand without it.

The shape follows the kind of the facts:
- concept: "What is X?" with the book's definition. Add the reverse (the description, asking for the name) only when recalling the name itself is useful.
- finding: one exact question with one short answer.
- study: separate cards for what was done, what was found, and what the author concludes from it, as far as the facts give them.
- mechanism: "Why does X lead to Y?" or "How does X happen?" with the book's explanation.
- comparison: one card per difference.
- step: for a procedure with ordered steps, one card per step: the front names the procedure and lists its steps in order, one per line, with that one step replaced by "[…]"; the back is that step. Never ask for the whole list on one card.
- action: the front is the situation or goal; the back is what the book says to do.
- model: one card for what the model says as a whole, and one per part (what the part is or does).`;

function factBlock(f: WriteEvidence['facts'][number]): string {
  return `${f.id} [ch ${f.chapter}] [${f.kind}] [topic: ${f.topic || '-'}] [importance ${f.importance}]\nFACT: ${f.text}\nQUOTE: ${f.quote.replace(/\s+/g, ' ')}`;
}

export const WRITE_SPEC: AiStageSpec<WriteEvidence, ModelRole> = {
  stage: 'cards.write',
  promptVersion: `c1.8.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You turn checked facts from a non-fiction book into flashcards for spaced repetition. Each fact has an id, its chapter, kind, topic, importance (3 = central), what the book says, and the book's own words for it (the quote). You have only these facts, not the book.

${CARD_RULES}

Not every fact needs a card of its own. Facts that say the same thing make one card. A fact that can't be asked with one clear answer makes none: list its id under no_card with the reason in a few words. Never make a card just to use a fact up, and never drop a fact worth remembering.
Write in the book's language. Plain text: no line breaks except between the lines of a step list, no ids or brackets with ids in the text.`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\nCHAPTERS:\n${e.chapters.map((c) => `${c.index}: ${c.title}`).join('\n')}\n\nFACTS:\n${e.facts.map(factBlock).join('\n\n')}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['cards', 'no_card'],
    properties: {
      cards: { type: 'array', items: cardSchema },
      no_card: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'reason'],
          properties: { id: { type: 'string' }, reason: { type: 'string' } },
        },
      },
    },
  },
  schemaName: 'cards',
  parseAnswer: (raw) => {
    const r = raw as { cards?: unknown; no_card?: unknown };
    if (!r || !Array.isArray(r.cards)) return null;
    const cards = parseCards(r.cards);
    const no_card = Array.isArray(r.no_card)
      ? (r.no_card as Record<string, unknown>[])
          .filter((x) => x && typeof x.id === 'string')
          .map((x) => ({ id: x.id as string, reason: str(x.reason) }))
      : [];
    return { cards, no_card };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 64_000,
    timeoutSeconds: 1800,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 12_000,
  },
};

// ---------------------------------------------------------------------------------------------
// Rewrite: a refused card written again from its facts, with what the check found off

export interface RewriteEvidence {
  title: string;
  author: string;
  cards: {
    id: string;
    front: string;
    back: string;
    explanation: string;
    example: string;
    context: string;
    /** Ideas-first cards only: they come back with the mended card. */
    references?: string;
    off: string;
    /** Into how many cards it may be written: the separate ideas the worth check named. */
    most?: number;
    facts: WriteEvidence['facts'];
    /** The other cards that exist for the same facts: never asked again. */
    asked: { front: string; back: string }[];
  }[];
}
export interface RewriteAnswer {
  cards: { id: string; cards: WriteAnswer['cards'] }[];
}

export const REWRITE_SPEC: AiStageSpec<RewriteEvidence, ModelRole> = {
  stage: 'cards.rewrite',
  promptVersion: `c1.8.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `Flashcards made from a non-fiction book for spaced repetition were checked against the book, and these were refused. For each you get the card, what the check found off, and the checked facts it rests on, with the book's own words (the quote). Write each again so that nothing is off any more and it still asks for what the refused card asked for. You have only these facts, not the book.

What to do about it:
- The card says more than the book, drops a limit or names the wrong person: go back to the fact and its quote, and say exactly that. Compare every word with the quote yourself: the check may not name everything.
- The question gives the answer away: take the answer's words out of the question, or ask from the other side (what is it called, what did it do, what follows from it).
- The question has several right answers: name in the question what sets the asked one apart (the measure, the moment, the group, the condition).
- The answer left out part of what the book names together (the check shows the fuller answer: "X, Y and also Z"): keep it one card and give all of it as the answer, as the quote has it. Never make one card per item with the other items named in the question ("which symptom other than X and Y…", "… in addition to X").
- The question can't be understood on its own: name what it points at.
- When one card asked for two things, give two. When the facts can't carry a card with one clear answer, give none for it: leaving it out is right, a card that only looks safe is not.
- Write only what the refused card asked for, not the other things its facts say: other cards ask those. ALREADY ASKED lists the cards that exist for the same facts. Never ask again what one of them asks, in other words either; when the refused card, set right, would ask the same as one of them, give no card for it.

${CARD_RULES}

A card cites only the facts given with it. Give every refused card's id exactly once, as it is written, with its new cards. Write in the book's language. Plain text: no line breaks except between the lines of a step list, no ids or brackets with ids in the text.`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\n${e.cards
      .map(
        (c) =>
          `REFUSED ${c.id}\nQUESTION: ${c.front}\nANSWER: ${c.back}${extraTexts(c)}\nOFF: ${c.off}${c.most ? `\nMAY BECOME: ${c.most === 1 ? 'one card' : `at most ${c.most} cards`}` : ''}\nFACTS:\n${c.facts.map(factBlock).join('\n\n')}\nALREADY ASKED:\n${c.asked.map((x) => `- ${x.front} → ${x.back}`).join('\n') || '(nothing)'}`,
      )
      .join('\n\n---\n\n')}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['cards'],
    properties: {
      cards: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'cards'],
          properties: { id: { type: 'string' }, cards: { type: 'array', items: cardSchema } },
        },
      },
    },
  },
  schemaName: 'rewritten_cards',
  parseAnswer: (raw) => {
    const r = raw as { cards?: unknown };
    if (!r || !Array.isArray(r.cards)) return null;
    return {
      cards: (r.cards as Record<string, unknown>[])
        .filter((c) => c && typeof c.id === 'string' && Array.isArray(c.cards))
        .map((c) => ({ id: c.id as string, cards: parseCards(c.cards as unknown[]) })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 32_000,
    timeoutSeconds: 1200,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 4_000,
  },
};

// ---------------------------------------------------------------------------------------------
// Cover: what a fact says that none of its cards asks, and cards for only that

export interface CoverEvidence {
  title: string;
  facts: { id: string; text: string; cards: { front: string; back: string }[] }[];
}
export interface CoverAnswer {
  facts: { id: string; missing: string[] }[];
}

export const COVER_SPEC: AiStageSpec<CoverEvidence, ModelRole> = {
  stage: 'cards.cover',
  promptVersion: `c1.7.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `Statements from a non-fiction book were turned into flashcards. For each statement you get its cards (question → answer), numbered. Find what the statement says that no card asks, as far as it matters: a learner who knows every card should know what the statement teaches.
For each statement fill in, in this order:
- parts: the separate things the statement teaches. A part is: a result or figure; a reason or cause; what the statement denies or rules out ("not the soil, the seed or the weather", "not just the price"); a caution, limit or condition ("but that doesn't mean it is good for us", "he warns it is only a theory"); a step or piece of advice; where or when, if that is the point. A list ("such as A, B and C", "A, B and C") is ONE part, all its items together. These are no parts: who said it; the name, place, job, year or number that only says who or what the statement is about; an example that only illustrates ("such as …") a point a card already asks; a describing word; anything the cards' questions already contain. For each part: says (the part, in the statement's words) and card (the number of the card whose answer gives it or whose question contains it; 0 when no card does).
- missing: the parts with card 0, each as one full sentence that reads on its own (it names what it is about) and says only what the statement says; a list stays one sentence with all its items. An empty list when every part is asked: for most statements that is the right answer.
Give every id you got exactly once, as it is written.`,
  userText: (e) =>
    `BOOK: ${e.title}\n\n${e.facts
      .map(
        (f) =>
          `STATEMENT ${f.id}: ${f.text}\nCARDS:\n${f.cards.map((c, i) => `${i + 1}. ${c.front} → ${c.back}`).join('\n')}`,
      )
      .join('\n\n')}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['facts'],
    properties: {
      facts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'parts', 'missing'],
          properties: {
            id: { type: 'string' },
            parts: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['says', 'card'],
                properties: { says: { type: 'string' }, card: { type: 'integer' } },
              },
            },
            missing: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  },
  schemaName: 'cover',
  parseAnswer: (raw) => {
    const r = raw as { facts?: unknown };
    if (!r || !Array.isArray(r.facts)) return null;
    return {
      facts: (r.facts as Record<string, unknown>[])
        .filter((f) => f && typeof f.id === 'string' && Array.isArray(f.missing))
        .map((f) => ({
          id: f.id as string,
          missing: (f.missing as unknown[]).map(str).filter(Boolean),
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 32_000,
    timeoutSeconds: 1200,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 4_000,
  },
};

export interface MoreEvidence {
  title: string;
  author: string;
  facts: {
    fact: WriteEvidence['facts'][number];
    asked: { front: string; back: string }[];
    missing: string[];
  }[];
}

export const MORE_SPEC: AiStageSpec<MoreEvidence, ModelRole> = {
  stage: 'cards.write-more',
  promptVersion: `c1.8.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `Checked facts from a non-fiction book were turned into flashcards for spaced repetition, and part of what some facts say is asked by no card. For each such fact you get the fact with the book's own words (the quote), the cards that exist for it (ALREADY ASKED) and what no card asks (NOT ASKED). Write one card for each NOT ASKED line: its answer is what that line says and no existing card asks. A line with a list is one card whose answer names the items together ("Genetics, diet and the amount of daily exercise."); what a fact rules out is asked as that ("Which three things did … find mattered less than …?"); a caution is asked as that ("What does … warn about …?"). Never ask again what an existing card asks. Give no card only when the line can't be asked with one clear answer. You have only these facts, not the book.

${CARD_RULES}

A card cites only the fact given with it. Give every fact's id exactly once, as it is written, with its new cards (an empty list when none is right). Write in the book's language. Plain text: no line breaks except between the lines of a step list, no ids or brackets with ids in the text.`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\n${e.facts
      .map(
        (f) =>
          `${factBlock(f.fact)}\nALREADY ASKED:\n${f.asked.map((x) => `- ${x.front} → ${x.back}`).join('\n')}\nNOT ASKED:\n${f.missing.map((x) => `- ${x}`).join('\n')}`,
      )
      .join('\n\n---\n\n')}`,
  schema: REWRITE_SPEC.schema,
  schemaName: 'more_cards',
  parseAnswer: REWRITE_SPEC.parseAnswer,
  evidenceText: () => '',
  onLimit: 'queue',
  request: REWRITE_SPEC.request,
};

function extraTexts(c: {
  explanation: string;
  example: string;
  context: string;
  action?: string;
  references?: string;
}): string {
  return [
    c.explanation ? `\nEXPLANATION: ${c.explanation}` : '',
    c.example ? `\nEXAMPLE: ${c.example}` : '',
    c.context ? `\nCONTEXT: ${c.context}` : '',
    c.action ? `\nACTION: ${c.action}` : '',
    c.references ? `\nREFERENCES: ${c.references}` : '',
  ].join('');
}

// ---------------------------------------------------------------------------------------------
// The cards' checks: a second reader answers from the passages alone, then the card is judged

export interface AnswerEvidence {
  title: string;
  questions: { id: string; front: string; passages: string[] }[];
}

export type AnswerStatus = 'answered' | 'not_in_passage' | 'unclear_question' | 'several_answers';
const ANSWER_STATUSES: AnswerStatus[] = [
  'answered',
  'not_in_passage',
  'unclear_question',
  'several_answers',
];

function passageBlock(passages: string[]): string {
  return passages.map((p, i) => `PASSAGE ${i + 1}:\n${p}`).join('\n\n');
}

export const ANSWER_SPEC: AiStageSpec<AnswerEvidence, ModelRole> = {
  stage: 'cards.answer',
  promptVersion: `c2.0.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You get questions about a non-fiction book, each with passages from the book. Answer each question from its passages alone, as briefly as the passages allow, in the book's language. Use nothing you know from elsewhere, even when you know the answer.
status: answered (the passages answer it); not_in_passage (they don't: leave the answer empty); unclear_question (the question can't be understood on its own: it points at something it doesn't name); several_answers (different things would each by itself be a full right answer to it: give them all). A list the question asks for ("what are the signs of …", "which changes …") is one answer: answered.`,
  userText: (e) =>
    `BOOK: ${e.title}\n\n${e.questions.map((q) => `QUESTION ${q.id}: ${q.front}\n${passageBlock(q.passages)}`).join('\n\n---\n\n')}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['answers'],
    properties: {
      answers: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'status', 'answer'],
          properties: {
            id: { type: 'string' },
            status: { type: 'string', enum: ANSWER_STATUSES },
            answer: { type: 'string' },
          },
        },
      },
    },
  },
  schemaName: 'answers',
  parseAnswer: (raw) => {
    const r = raw as { answers?: unknown };
    if (!r || !Array.isArray(r.answers)) return null;
    return {
      answers: (r.answers as Record<string, unknown>[])
        .filter(
          (a) =>
            a && typeof a.id === 'string' && ANSWER_STATUSES.includes(a.status as AnswerStatus),
        )
        .map((a) => ({
          id: a.id as string,
          status: a.status as AnswerStatus,
          answer: str(a.answer),
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 32_000,
    timeoutSeconds: 1200,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 4_000,
  },
};

export type JudgeAnswer = 'same' | 'differs' | 'beyond';
export type JudgeExtras = 'ok' | 'beyond';
export type JudgeKept = 'kept' | 'changed';
export type JudgeWhere = 'none' | 'extras' | 'card';
const JUDGE_WHERE: JudgeWhere[] = ['none', 'extras', 'card'];
export type JudgeQuestion = 'ok' | 'unclear' | 'several' | 'gives_away';
const JUDGE_ANSWER: JudgeAnswer[] = ['same', 'differs', 'beyond'];
const JUDGE_EXTRAS: JudgeExtras[] = ['ok', 'beyond'];
const JUDGE_KEPT: JudgeKept[] = ['kept', 'changed'];
const JUDGE_QUESTION: JudgeQuestion[] = ['ok', 'unclear', 'several', 'gives_away'];

export interface JudgeCard {
  id: string;
  front: string;
  back: string;
  explanation: string;
  example: string;
  context: string;
  action?: string;
  references?: string;
  /** The second reader's answer from the passages alone, and its status. */
  other: string;
  otherStatus: AnswerStatus;
}
export interface JudgeEvidence {
  title: string;
  cards: (JudgeCard & { passages: string[] })[];
}
export interface JudgeVerdict {
  id: string;
  /** The book's sentence that states the card's answer, as the judge copied it ('' = none). */
  shows: string;
  /** What the card has differently from the book, in a few words ('' = nothing). */
  wrong: string;
  /** Where two texts of the card, or one of them and the book's sentence, tell different things ('' = nowhere). */
  clash?: string;
  /** Whether the card keeps every word that limits the claim, and says rightly whose it is. */
  limits: JudgeKept;
  /** Of what, whom and when the book says the answer, in a few words. */
  said_of: string;
  /** Whether the card says it of the same (not of a narrower or another case). */
  scope: JudgeKept;
  /** What the card gives to whom, and who says it in the book, item by item. */
  whose?: string;
  speaker: JudgeKept;
  answer: JudgeAnswer;
  extras: JudgeExtras;
  /** Which of the card's texts the faults stand in. */
  where?: JudgeWhere;
  question: JudgeQuestion;
}

const JUDGE_RULES = `For each card fill in these, in this order, only from the book's text you got, never from what you know:
- shows: the one continuous passage of the text (up to about 40 words) that states the card's answer, copied exactly, character for character; "" when no passage does.
- wrong: what any of the card's texts (question, answer, explanation, example, context, action, references) has differently from the book, in a few words; "" when nothing is.
- clash: put the card's texts and the passage in shows side by side, as the reader will see them. Where do two of them tell the reader different things: an answer that gives as a way what the book's sentence says doesn't last or doesn't work, a context that takes the answer back, two figures for one thing? In a few words; "" when they all agree. A limit the card itself states ("it helps, but only for a while") is no clash.
- limits: compare all of the card's texts with the book word for word for every "some", "many", "most", "often", "sometimes", "partly", "may", "about", "up to", "one of" and the like, and for every condition (when, for whom, how long). kept: the card has them as the book does. changed: it drops one, adds one, or says of a whole group what the book says of some of it. A question that says "one reason" or "some" keeps the limit for its answer.
- said_of: read the book's sentence that gives the card's answer, and the sentences around it, and write in a few words of what, of whom and when the book says it ("of everyone who smokes", "of beginners", "of one experiment"). Then do the same for every warning, limit and figure in the card's other texts: a warning the book gives for one way of doing a thing is not one for doing it at all.
- scope: compare said_of with the condition, group or cause in the card's question. kept: the same. changed: the card ties to one case what the book says of every case, gives as the reason for one thing what the book gives as the reason for something else or for something wider, or says of one thing what the book says of the thing beside it. Two sentences that follow each other are not one cause and one effect unless the book links them: when the book says A makes a problem worse, and next explains how the problem itself comes about, that explanation is of the problem, not of A.
- whose: for every person, study or group the card names or points at ("an instructor", "one study"): what the card gives to them, and next to it who says it in the text, each item of a list by itself ("the first two warnings: the instructor; the last two: the author"). "" when the card points at nobody.
- speaker: by what you wrote under whose: whose statement, finding or advice is it in the book? kept: the card gives it to the same person, or to the book or its author when the book says it in its own voice. changed: the card gives it to someone else, such as a person quoted nearby, or turns what someone did into what they advised.
- answer: same (the text states the card's answer to this question, every detail as the card has it: numbers, units, names, who said or found it, conditions, how strongly it is put); differs (the text says otherwise about any detail); beyond (the card's answer says something the text doesn't show).
- extras: read the explanation, the example, the context, the action and the references one statement at a time and find each in the text: who or what it is about, how many, how long, when, where. ok (they say only what the text shows, or are empty); beyond (any of them says something the text doesn't show, says it differently, or settles what the text leaves open: it names whose or who where the text doesn't, counts what the text doesn't count, or gives a time or place the text gives for something else).
- where: the texts your faults stand in. none: there is no fault. extras: every fault stands only in the explanation, the example, the context, the action or the references; the question and the answer are right as they are. card: a fault stands in the question or the answer.
- question: ok; unclear (it can't be understood without the book open: it points at something it doesn't name); several (different things would each by itself be a full right answer; the other reader's answer shows what else fits. A list the question asks for is one answer, also when the other reader's list is longer: that the card's list leaves something out is a fault only when the card says or implies that it is all there is); gives_away (its wording reveals the answer, or it can be answered with yes or no).`;

function judgeCardBlock(c: JudgeCard): string {
  return `CARD ${c.id}\nQUESTION: ${c.front}\nANSWER: ${c.back}${extraTexts(c)}\nOTHER READER (${c.otherStatus}): ${c.other || '-'}`;
}

const judgeSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['verdicts'],
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'shows',
          'wrong',
          'clash',
          'limits',
          'said_of',
          'scope',
          'whose',
          'speaker',
          'answer',
          'extras',
          'where',
          'question',
        ],
        properties: {
          id: { type: 'string' },
          shows: { type: 'string' },
          wrong: { type: 'string' },
          clash: { type: 'string' },
          limits: { type: 'string', enum: JUDGE_KEPT },
          said_of: { type: 'string' },
          scope: { type: 'string', enum: JUDGE_KEPT },
          whose: { type: 'string' },
          speaker: { type: 'string', enum: JUDGE_KEPT },
          answer: { type: 'string', enum: JUDGE_ANSWER },
          extras: { type: 'string', enum: JUDGE_EXTRAS },
          where: { type: 'string', enum: JUDGE_WHERE },
          question: { type: 'string', enum: JUDGE_QUESTION },
        },
      },
    },
  },
};
function parseJudge(raw: unknown): Record<string, unknown> | null {
  const r = raw as { verdicts?: unknown };
  if (!r || !Array.isArray(r.verdicts)) return null;
  return {
    verdicts: (r.verdicts as Record<string, unknown>[])
      .filter(
        (v) =>
          v &&
          typeof v.id === 'string' &&
          JUDGE_KEPT.includes(v.limits as JudgeKept) &&
          JUDGE_KEPT.includes(v.scope as JudgeKept) &&
          JUDGE_KEPT.includes(v.speaker as JudgeKept) &&
          JUDGE_ANSWER.includes(v.answer as JudgeAnswer) &&
          JUDGE_EXTRAS.includes(v.extras as JudgeExtras) &&
          JUDGE_QUESTION.includes(v.question as JudgeQuestion),
      )
      .map((v) => ({
        id: v.id as string,
        shows: str(v.shows),
        wrong: str(v.wrong),
        clash: str(v.clash),
        limits: v.limits as JudgeKept,
        said_of: str(v.said_of),
        scope: v.scope as JudgeKept,
        whose: str(v.whose),
        speaker: v.speaker as JudgeKept,
        answer: v.answer as JudgeAnswer,
        extras: v.extras as JudgeExtras,
        where: JUDGE_WHERE.includes(v.where as JudgeWhere) ? (v.where as JudgeWhere) : 'card',
        question: v.question as JudgeQuestion,
      })),
  };
}

export const JUDGE_SPEC: AiStageSpec<JudgeEvidence, ModelRole> = {
  stage: 'cards.judge',
  promptVersion: `c3.0.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You check flashcards made from a non-fiction book. For each card you get its question, its answer, its extra texts, the answer another reader gave from the passages alone, and the passages from the book (a short one may be there only to show who or what a name on the card is).
${JUDGE_RULES}`,
  userText: (e) =>
    `BOOK: ${e.title}\n\n${e.cards.map((c) => `${judgeCardBlock(c)}\n${passageBlock(c.passages)}`).join('\n\n---\n\n')}`,
  schema: judgeSchema,
  schemaName: 'card_verdicts',
  parseAnswer: parseJudge,
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 32_000,
    timeoutSeconds: 1200,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 4_000,
  },
};

/** Cards whose passages didn't show everything: judged again against their whole chapter. */
export interface JudgeChapterEvidence {
  title: string;
  chapter: { index: number; title: string; text: string };
  cards: JudgeCard[];
}

export const JUDGE_CHAPTER_SPEC: AiStageSpec<JudgeChapterEvidence, ModelRole> = {
  stage: 'cards.judge-chapter',
  promptVersion: `c3.0.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You check flashcards made from one chapter of a non-fiction book. You get the whole chapter and, for each card, its question, its answer, its extra texts and the answer another reader gave from short passages alone. What a card says may be spread over the chapter.
${JUDGE_RULES}`,
  userText: (e) =>
    `BOOK: ${e.title}\n\n=== Chapter ${e.chapter.index}: ${e.chapter.title} ===\n${e.chapter.text}\n\nCARDS:\n\n${e.cards.map(judgeCardBlock).join('\n\n')}`,
  schema: judgeSchema,
  schemaName: 'card_verdicts',
  parseAnswer: parseJudge,
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 32_000,
    timeoutSeconds: 1200,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 4_000,
  },
};

// ---------------------------------------------------------------------------------------------
// Ideas first (the user, 2026-12-24, after marking 30 cards): a card exists only for something
// worth knowing, asks the point itself, and is complete alone. The writer picks the ideas among
// a chapter's checked facts and writes one card per idea; the worth check reads each finished
// card as the reader will, without the book.

/** What the reader said about an earlier card (kept or removed, in their own words). */
export interface Remark {
  front: string;
  back: string;
  kept: boolean;
  remark: string;
  /** Suggestions of an earlier run the reader took (their texts), and those they turned down. */
  accepted?: string[];
  dismissed?: string[];
  /** The card's other lines as the reader saw them. */
  action?: string;
  context?: string;
  terms?: string;
}

function remarksBlock(remarks: Remark[]): string {
  if (!remarks.length) return '';
  const line = (r: Remark) =>
    `- ${r.kept ? 'KEPT' : 'REMOVED'}: ${r.front} → ${r.back}${r.action ? ` | Action: ${r.action}` : ''}${r.context ? ` | Context: ${r.context}` : ''}${r.terms ? ` | Terms: ${r.terms}` : ''}${r.remark ? `\n  The reader: ${r.remark.replace(/\s+/g, ' ')}` : ''}`;
  return `\n\nTHE READER'S REMARKS on earlier cards of theirs: what they kept and what they removed, with their own words. They show what this reader finds worth knowing and what a card needs for them: the kept cards are the model for length, shape and choice of ideas, and a remark on one card holds for every card like it. The remarks may be about another book: take the reader's taste from them, never their content. Some kept cards are from an early version and break a rule above (a question that begins with "According to …", for one): the rule counts, not the old wording.\n${remarks.map(line).join('\n')}`;
}

const WORTH_KNOWING = `What is worth a card. The reader studies these cards for years, to keep what the book taught them: how something works, what is true, what causes what, what a term means, what to do and what it brings. Every card costs them time on every review, so a card must earn it:
- Worth knowing. Ask of every card: what does the reader understand, or can do, after learning it that they couldn't before? If the honest answer is "what happened to somebody in the book", "how a study or test was arranged", "what somebody planned or did next" or "that somebody once said so", it is not worth a card. A person, a study or a story is worth a card of its own only when it is itself worth knowing: one the book treats as a landmark, that a reader will meet again elsewhere. Then the card says what it was and what it showed.
- The point. The card asks the claim itself, in general terms, not who said it, not the episode it was seen in and not a detail beside it. When a patient's recovery shows that a treatment works, the card asks what the treatment does, and the patient is at most a clause of the context. When the book sets two things apart from each other, the difference is the point: the question asks for it and the answer says what it is, not just the two names. When the book ranks what it tells (this lasts, that only relieves; this was shown, that is one person's trial), the answer carries the rank: never a plain list the book itself takes back.
- Complete alone. Months later, without the book, the reader must understand the question, and the answer must tell them something they can use: a link between two things says in which direction (more or less, better or worse) and, as far as the book gives it, how much and why; a number says what it measures and what it means, a change in numbers over what time, a measure which of its values are good and which are bad; no vague word ("proper", "plenty", "a defined zone") stands where the book says what is meant. What the book doesn't give is never filled in: a card that can't be made complete from the book is not made.
- One idea per card: one question about one thing, which the reader passes or fails as a whole. Two findings, two studies, two figures, or what harms and what undoes the harm, are two cards when each tells the reader something by itself, however close they stand in the book. The halves of one answer (the level below which something fails, and what then follows; how often a thing is mild and how often severe) are one. A list is one card only when its items are alike and each is said in a few words under one plain question (the causes of a thing, the ways to lower a value). It is several cards, one per item, when the question asks for different kinds of things at once ("in terms of price, timing, staff and place"), when it asks what something can do and what it cannot, or when each item needs an explanation or examples of its own to be understood: the reader should never have to recall several separate answers to pass one card.
- Names. The question asks the thing itself and never leans on a source, in any wording: not "According to …", "what does the book say", "in the author's view", "as several studies found", "what did Dr. X find". Whose finding it is stands in the references; the context says "one study", "a surgeon", "trained runners". A name stands in the question, the answer or the context only when knowing that name is itself useful: a person, study or method an educated reader will meet again elsewhere. What was seen in one person or one trial only is asked as that ("in the author's own ten-day trial"), never as a law.
- Each idea and each definition once. Cards that different questions lead to the same thought are one card: watch for several that all come back to the same cause.
- Nothing obvious: no answer that follows from the question itself, that anybody would guess, or that only sends the reader to a doctor or another expert.
- Needed more than once. What a person needs a single time and can look up in a minute when that day comes (which form to file, which office to apply at, which inspection to book) is not worth years of reviews: it is at most a line of what to do on the card it belongs to. What they will use again and again, or must know before they would even think of looking, is.`;
export interface IdeaWriteEvidence extends WriteEvidence {
  remarks: Remark[];
  /** The book's lines that introduce whoever the facts name. */
  names?: string[];
}
const namesBlock = (names: string[] | undefined): string =>
  names?.length
    ? `\n\nNAMES (the book's lines where it first speaks of whoever the facts name; only to say who somebody is):\n${names.map((x) => `- …${x}…`).join('\n')}`
    : '';

const ideaCardSchema = {
  ...cardSchema,
  required: [...cardSchema.required, 'references', 'reverse'],
  properties: {
    ...cardSchema.properties,
    references: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'about'],
        properties: { name: { type: 'string' }, about: { type: 'string' } },
      },
    },
    reverse: { type: 'string' },
  },
};

const IDEA_CARD_RULES = `Every card:
- front: the question, understood without the book: it names its subject in plain words, gives the condition the answer depends on, doesn't give the answer away and can't be answered with yes or no. A thing that has a name is asked by its name ("What is X?") and the answer says what it is: never describe it and ask what it is called ("What is the name for …?"). The reverse field gives the other direction.
- back: the answer alone, as short as it can be while complete: at most 35 words, or a list of at most five items of at most eight words each, separated by "; ", the likeliest or best borne out first. It holds only what the question asks, doesn't say the question again, and names whoever it speaks of: never "he", "she" or "they" for somebody the answer itself hasn't named.
- context: at most 40 words that explain or limit THIS answer, only from the cited facts: why it is so, how it happens, what it was seen in (the study or case in a clause: who, what was done, what came of it, how much). Test each sentence: does it help somebody who has just read the answer to understand that answer or to know how far it goes? What stands beside it (other causes, other effects, another treatment, an old quotation, a comparison that belongs to another idea) is not its context, however interesting: it has a card of its own or none. Praise and remarks ("it costs nothing", "everybody can") explain nothing. A warning, a side effect, who it isn't for and what else to mind are no context either: a later step puts them on the card as its caution. What the book gives as one person's experience, a guess or an anecdote is called that here. "" when the answer needs nothing more.
- references: what the reader could look up to learn more about what the card says: the studies, tests, books and people the cited facts name as its source; [] when they name none. name: as fully as the facts give it (who, what, where, year). about: in a few words who or what that is, and which part of THIS card is theirs ("a soil scientist; the second cause is her finding", "the scale the answer uses"). Who a person is stands in the facts or under NAMES: take it from there ("a professor of soil science"); "a researcher" or "an expert" tells nobody anything. Only from these: never complete one from what you know. "A study", "experts", the author, and a person whose finding isn't on the card are none.
- reverse: only for a card that asks what a named thing is and whose answer describes it so that the name can be recalled from it: that name alone, as it should be answered; else "". The answer then doesn't contain the name.
- example: the book's own example in the book's own words, only when a cited fact's QUOTE gives one: copied from that QUOTE exactly, nothing added (join two parts with "…"); else "".
- explanation: always "" (the context carries it).
- cites: the ids of every fact whose content the card uses in any of its texts (at least one). quote_from: the one cited id whose quote best shows the answer.
- kind: the idea's kind.
- uses only what its cited facts say, and settles nothing they leave open: when a fact doesn't say whose, who, how many, how long, when or where, no text of the card says it either.
${NEVER_INVENT}
- The question keeps the claim's limits: a question about what "some" did doesn't ask what all did, and a result seen in one study or one person is not asked as a law.
- A card that tells the reader to do something (steps, an exercise, a treatment, a dose) also carries a danger, limit or person it isn't for that any of the FACTS states about it, cited, in the answer when it fits there in a few words. Otherwise leave it out: a later step adds it as the card's caution, and it never goes into the context.
- Where the book's own sentence is loose and another fact says the same thing exactly, the card says it exactly: its texts never contradict each other or themselves.
- What a fact says of everyone or of every time is not asked as something special to one case, and the reason it gives for one thing is not given as the reason for the thing beside it.
- What the book says of one subject among the several it treats (one illness, one trade, one age group) is said of that subject in the answer and the context too, not only in the question: read alone, no text of the card sounds like a claim about everything the book is about.
- No text is filled in for the sake of filling it: context, example, references and reverse stay empty unless they serve the purpose named above.
- Technical words stay as the book has them; their meanings are added to the card later, so don't explain them. When a fact explains a term worth knowing, that is an idea like any other ("What is X?").`;

export const IDEA_WRITE_SPEC: AiStageSpec<IdeaWriteEvidence, ModelRole> = {
  stage: 'cards.write-ideas',
  promptVersion: `i5.2.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You make flashcards for spaced repetition from the checked facts of one chapter of a non-fiction book. Each fact has an id, its kind, topic, importance (3 = central), what the book says, and the book's own words for it (the quote). You have only these facts, not the book.

First find the ideas: the things in these facts that are worth knowing. Most facts are not ideas of their own. They are the evidence, the story, the people and the study details around an idea: they go on that idea's card as its context, or nowhere. Then write one card per idea.

The reader wants cards they can use in life mixed in with the theory: when the facts say how to do, notice, lessen or avoid something, that is an idea like any other. When several facts together answer one such question, that is one card.

${WORTH_KNOWING}

${IDEA_CARD_RULES}

no_card: every fact that no card cites, with the reason in a few words (story, a person, a study detail, obvious, said already, can't be made complete, not worth knowing). There is no target number: a chapter may give many cards, few or none. Never make a card to use a fact up, and never leave out an idea worth knowing.
Write in the book's language. Plain text: no line breaks, no ids in the text.`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\nCHAPTERS:\n${e.chapters.map((c) => `${c.index}: ${c.title}`).join('\n')}\n\nFACTS:\n${e.facts.map(factBlock).join('\n\n')}${namesBlock(e.names)}${remarksBlock(e.remarks)}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['cards', 'no_card'],
    properties: {
      cards: { type: 'array', items: ideaCardSchema },
      no_card: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'reason'],
          properties: { id: { type: 'string' }, reason: { type: 'string' } },
        },
      },
    },
  },
  schemaName: 'idea_cards',
  parseAnswer: WRITE_SPEC.parseAnswer,
  evidenceText: () => '',
  onLimit: 'queue',
  request: WRITE_SPEC.request,
};

export interface WorthCard {
  id: string;
  front: string;
  back: string;
  explanation: string;
  example: string;
  context: string;
  terms: string;
  action?: string;
  references?: string;
}
export interface WorthEvidence {
  title: string;
  author: string;
  cards: WorthCard[];
  /** The set's other cards, to see repeats. */
  others?: { id: string; front: string; back: string }[];
  remarks: Remark[];
}
export type WorthAbout = 'general' | 'episode' | 'setup' | 'saying';
const WORTH_ABOUT: WorthAbout[] = ['general', 'episode', 'setup', 'saying'];
export interface WorthVerdict {
  id: string;
  about: WorthAbout;
  /** Somebody the question depends on whom the reader wouldn't know and the card doesn't introduce ('' = nobody). */
  stranger: string;
  /** The words by which the question leans on a source, and names on the card nobody needs ('' = none). */
  names: string;
  /** Words that leave open what is meant ('' = none). */
  vague: string;
  /** What would make the card better if the book says it: a time, good and bad values ('' = nothing). */
  missing: string;
  /** The separate ideas the card asks: more than one = it should be split. */
  ideas: string[];
  /** What the reader understands or can do after learning the card ('' = nothing). */
  learns: string;
  /** What the reader would have to ask back to make sense of it ('' = nothing). */
  gaps: string;
  /** Whether the context explains this answer. */
  context: 'fits' | 'beside' | 'none';
  /** Another card that teaches the same idea ('' = none). */
  same_as: string;
  obvious: boolean;
  keep: boolean;
  reason: string;
}

export const WORTH_SPEC: AiStageSpec<WorthEvidence, ModelRole> = {
  stage: 'cards.worth',
  promptVersion: `w5.2.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You decide whether flashcards made from a non-fiction book are worth a reader's time. You see each card exactly as the reader will, months after reading, without the book: the question, the answer and the card's extra lines. You do not have the book; whether the card is true to it is checked elsewhere. Judge only whether it is worth studying and can be understood alone.

${WORTH_KNOWING}

The meanings of technical words are added to the cards later, by another step: a word you would have to look up is no gap and no reason to remove a card.

For each card fill in these, in this order:
- about: what the question asks for. general: how something works, what is true in general, what causes what, what a term means, a figure about the world, what to do. episode: what happened to, or was done or felt by, a particular person, patient, animal or group, the author included. setup: how a study, test or story was arranged, or what somebody planned or did next. saying: that a person or an old text said, warned or advised something.
- stranger: a person or group the question is about, or that the reader must know to understand it, whom a reader wouldn't know and the card doesn't introduce; "" when there is none. A name that only stands as the source of a general claim ("According to Dr. X, what does smoking do to …") is not one.
- names: every person's name in the question, the answer or the context that the reader needn't know, and the words by which the question leans on a source instead of asking the thing itself ("according to", "the book", "in Dr. X's view"); "" when there are none. Words that say where a claim comes from without naming anybody ("one study", "a surgeon", "some researchers", "in one trial") are right and never listed; nor is a name worth knowing for itself, nor a disease, method, law or place that carries a person's name. "The book says" or "the author" in the CONTEXT is right too, when it tells the reader that a claim is only the book's own: only a question may not lean on them.
- vague: words of the question or the answer that name something to do, a state or a level without saying what it is, so that the reader couldn't tell whether they do it, have it or are there ("eat properly", "the right pressure", "a defined zone"), copied; else "". Words of degree, time and number (often, many, very high, for a while, highly effective) are the book's own measure and never listed.
- missing: one of two things only: over what time a number on the card changed, when the card gives the change without it; which values are good and which are bad, when the card is about a measure a reader could have taken of themselves. Else "". Nothing else belongs here: not how large, how sure, how many or when.
- ideas: the separate questions the card asks, each in a few words. Nearly every card has one entry. One question answered by a list (signs, causes, steps, effects, parts and what each does) is one; so are what a thing is and what it does, the two sides of a comparison, a thing and what follows from it, how fast something starts and how long it lasts, how often it is mild and how often severe. More than one only when the question joins two questions about different things, so that knowing the answer to one is no help with the other and a reader would want to pass or fail them apart.
- learns: in one sentence, what the reader understands or can do after learning this card; "" when it is nothing beyond the episode, the setup or the saying itself. That nobody knows how or why something works, or that it was never shown, is something learned when the reader would otherwise believe or rely on it.
- gaps: what a reader would have to ask back before the card tells them anything: a link without its direction (does more of it help or harm?); a surprising link between two things with no word on how (one that corrects what most people believe about a thing they know is complete as it stands); a thing the question points at that the card doesn't say; a measure, unit or condition (a wattage, a zone, a dose, a score) whose meaning for the reader the card doesn't give; numbers from one subject or one moment with nothing to say what they show; two texts of the card that contradict each other. "" when nothing. Ask yourself whether the reader would say "what is that?", "is that good or bad?" or "so what?". What would only be good to know as well (how large an effect is, how sure it is, in how many it was seen, what else belongs to it) is no gap: the card tells them something without it.
- context: fits (it helps to understand this very answer); beside (it is about something else: other causes, other effects, another treatment, a warning or a side effect, a curiosity, praise or a remark); none (there is no context).
- same_as: the id of another card, here or under ALSO IN THE SET, whose answer is this card's answer too, so that a reader who has learned only that one would answer this card's question in full; "" when there is none. The same subject is not the same idea: why one does a thing and how it works, what causes it and what it does, the one half of a contrast and the other, are two. Name the better of two only on the weaker one.
- obvious: true when the answer follows from the question itself, anybody would guess it, or it only sends the reader to a doctor or another expert.
- keep: what a term means, or what a name translates to, is worth a card as it stands. Needless names, vague words, something missing, two ideas on one card and a context beside the point are mended later: they alone don't make keep false. False when learns is ""; when there is a stranger; when about is setup; when about is saying and the claim said isn't itself asked plainly; when obvious; or when gaps is not empty: a gap you named is the reader's "so what?", and a card that leaves it open is removed, however concrete its numbers are. An episode is kept only when the question is about the effect of something the reader could do or that happens to people in general, the answer gives that effect concretely (a size, a before and after), and the card says what was done in words the reader understands. Otherwise true.
- reason: why, in a few words.`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\nCARDS:\n\n${e.cards
      .map(
        (c) =>
          `CARD ${c.id}\nQUESTION: ${c.front}\nANSWER: ${c.back}${extraTexts(c)}${c.terms ? `\nTERMS: ${c.terms}` : ''}`,
      )
      .join(
        '\n\n',
      )}${e.others?.length ? `\n\nALSO IN THE SET (not to judge):\n${e.others.map((c) => `${c.id}: ${c.front} → ${c.back}`).join('\n')}` : ''}${remarksBlock(e.remarks)}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['verdicts'],
    properties: {
      verdicts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: [
            'id',
            'about',
            'stranger',
            'names',
            'vague',
            'missing',
            'ideas',
            'learns',
            'gaps',
            'context',
            'same_as',
            'obvious',
            'keep',
            'reason',
          ],
          properties: {
            id: { type: 'string' },
            about: { type: 'string', enum: WORTH_ABOUT },
            stranger: { type: 'string' },
            names: { type: 'string' },
            vague: { type: 'string' },
            missing: { type: 'string' },
            ideas: { type: 'array', items: { type: 'string' } },
            learns: { type: 'string' },
            gaps: { type: 'string' },
            context: { type: 'string', enum: ['fits', 'beside', 'none'] },
            same_as: { type: 'string' },
            obvious: { type: 'boolean' },
            keep: { type: 'boolean' },
            reason: { type: 'string' },
          },
        },
      },
    },
  },
  schemaName: 'card_worth',
  parseAnswer: (raw) => {
    const r = raw as { verdicts?: unknown };
    if (!r || !Array.isArray(r.verdicts)) return null;
    const verdicts: WorthVerdict[] = [];
    for (const v of r.verdicts as Record<string, unknown>[]) {
      if (!v || typeof v.id !== 'string' || typeof v.keep !== 'boolean') continue;
      verdicts.push({
        id: v.id,
        about: WORTH_ABOUT.includes(v.about as WorthAbout) ? (v.about as WorthAbout) : 'general',
        stranger: str(v.stranger),
        names: str(v.names),
        vague: str(v.vague),
        missing: str(v.missing),
        ideas: Array.isArray(v.ideas) ? v.ideas.map(str).filter(Boolean) : [],
        learns: str(v.learns),
        gaps: str(v.gaps),
        context: v.context === 'beside' ? 'beside' : v.context === 'fits' ? 'fits' : 'none',
        same_as: str(v.same_as),
        obvious: v.obvious === true,
        keep: v.keep,
        reason: str(v.reason),
      });
    }
    return { verdicts };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 32_000,
    timeoutSeconds: 1200,
    effort: EFFORT,
    stream: true,
    expectedOutputTokens: 6_000,
  },
};

/** Cards the worth check takes for repeats, each beside the other card: a second look before one is dropped. */
export interface RepeatEvidence {
  title: string;
  pairs: { id: string; card: FinishedCard; other: FinishedCard }[];
}
export interface RepeatVerdict {
  id: string;
  needs: string;
  from_other: string;
  /** What a reader would lose with the card ('' = nothing: it is a repeat). */
  lost: string;
}
export const REPEAT_SPEC: AiStageSpec<RepeatEvidence, ModelRole> = {
  stage: 'cards.repeat',
  promptVersion: `w1.0.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `Flashcards were made from a non-fiction book. Of each PAIR below, the FIRST card is about to be dropped because the SECOND is said to teach the same idea. A repeat costs the reader time on every review; but an idea dropped by mistake is lost for good. Look again. For each pair, from the two cards alone:
- needs: what a full answer to the FIRST card's question must say, in a few words, by the FIRST card's own answer.
- from_other: what a reader who has learned only the SECOND card (its answer and its context) would answer to the FIRST card's question, in that card's words; "" when it says nothing on it.
- lost: what of needs is not in from_other and is worth knowing: a purpose where the other card tells how the thing works, a cause where it tells an effect, the other half of a contrast, a way to do it. In a few words; "" when nothing is, or only other words, an example or a small detail.`,
  userText: (e) =>
    `BOOK: ${e.title}\n\n${e.pairs
      .map((p) => {
        const line = (c: FinishedCard) =>
          `${c.front} → ${c.back}${c.context ? ` | ${c.context}` : ''}`;
        return `PAIR ${p.id}\nFIRST: ${line(p.card)}\nSECOND: ${line(p.other)}`;
      })
      .join('\n\n')}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['pairs'],
    properties: {
      pairs: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'needs', 'from_other', 'lost'],
          properties: {
            id: { type: 'string' },
            needs: { type: 'string' },
            from_other: { type: 'string' },
            lost: { type: 'string' },
          },
        },
      },
    },
  },
  schemaName: 'repeat_cards',
  parseAnswer: (raw) => {
    const r = raw as { pairs?: unknown };
    if (!r || !Array.isArray(r.pairs)) return null;
    return {
      pairs: (r.pairs as Record<string, unknown>[])
        .filter((p) => p && typeof p.id === 'string')
        .map((p) => ({
          id: p.id as string,
          needs: str(p.needs),
          from_other: str(p.from_other),
          lost: str(p.lost),
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: WORTH_SPEC.request,
};

/** A refused ideas-first card, written again from its facts. */
export const IDEA_REWRITE_SPEC: AiStageSpec<RewriteEvidence, ModelRole> = {
  ...REWRITE_SPEC,
  stage: 'cards.rewrite-ideas',
  promptVersion: `i6.3.${EFFORT}`,
  system: `Flashcards made from a non-fiction book for spaced repetition were checked, and something is off on each of these (OFF). Mend them. For each you get the card, what is off, and the checked facts it rests on, with the book's own words (the quote). You have only these facts, not the book. What a card asks has been decided: a mended card is the same card with what was off put right.
- Change only what OFF names. The question, the answer, the context and the references keep every word OFF doesn't touch. When OFF is about the context alone, the question and the answer come back letter for letter and only the context is mended. When it is about the answer, the question stays, unless the new answer no longer fits it. When it is about the question, change it just so far that it is right.
- One card stays one card. A list stays a list, the halves of an answer stay together, and nothing the card tells is dropped or moved to a card of its own to get round what was off. Only where MAY BECOME gives a larger number may there be that many: one card for each idea OFF names, each a full question that tells the reader something by itself, together saying everything the old card said.
- Put right means as the quote has it: go back to the facts and say exactly what they say, of exactly what they say it, with their limits (such as, some, about, in one trial). Compare the changed words, and what stands beside them, with the quote.
- A card that tied to one case what the book says more widely: ask it as widely as the book says it. When the book gives two things (what makes a problem worse, and how the problem comes about), ask the one the facts answer.
- A question that leans on a source, or a name nobody needs: ask the thing itself, say "one study" or "a surgeon", and leave the name to the references.
- Vague words: put what the facts say is meant in their place.
- Something missing or a question the card leaves open: add it from the facts, in the answer when the question needs it, else in the context.
- Too long: say the same in fewer words; leave out only what the question doesn't ask.
- Texts that tell different things: say in the answer how the book ranks or limits it, so that the answer, the context and the quote agree.
- OFF may be the reader's own note on a card they kept (it then begins THE READER). Do what the note asks, from the facts, and leave every other word as it is: the reader was content with it. A warning the note wants out of the context is taken out, not reworded, and the context then tells what helps to understand the answer, or is "" when the facts give nothing for that. A question the note asks is answered on the card as the facts answer it.
- When the facts don't give one of the things OFF asks for, leave the card as it was in that point and mend the rest. When that leaves nothing to mend, or a card under ALREADY ASKED already asks what the mended one would, give no card for that id: the old one then stays, if it was good enough without the change, or goes.

${IDEA_CARD_RULES}

A card cites only the facts given with it. Give every refused card's id exactly once, as it is written, with its new cards. Write in the book's language. Plain text: no line breaks, no ids in the text.`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['cards'],
    properties: {
      cards: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'cards'],
          properties: { id: { type: 'string' }, cards: { type: 'array', items: ideaCardSchema } },
        },
      },
    },
  },
};

// ---------------------------------------------------------------------------------------------
// How to apply a chapter's ideas: the whole book read for it

export interface ApplyEvidence {
  title: string;
  author: string;
  chapter: { index: number; title: string };
  questions: { id: string; text: string }[];
  chapters: { index: number; title: string; text: string }[];
  /**
   * More chapters ask about this book in the same run: the book is marked to be kept and reused.
   * Not set for one request alone, where keeping it would only cost more (twice the input price).
   */
  reuse?: true;
}

/** The whole book: the same for every chapter's questions, so it is sent as the shared start. */
const applyBook = (e: ApplyEvidence): string =>
  `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\n${chapterBlocks(e.chapters)}`;

export const APPLY_SPEC: AiStageSpec<ApplyEvidence, ModelRole> = {
  stage: 'cards.apply',
  promptVersion: `a2.0.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `Flashcards are being made from one chapter of a non-fiction book. A reader who learns them asks the QUESTIONS below. You get them and the whole book. Find, anywhere in the book, the passages that answer one of them, wholly or in part, and state what each says as an item.
- Take the questions one by one, and for each go through every chapter: the answer often stands far from where the subject is introduced, in the author's own trial, in a patient's story, in an exercise or a list at the end, and in other words than the question's.
- What to do, step by step, with the numbers the book gives; what causes the thing; by what signs, tests or values one notices it. A danger, a limit or a person it isn't for is an item too.
- What was seen in one person only is an item when it answers the question; the item says that it was one person.
- Not a second time what another item states: take the place where the book says it best and most completely.
A book often doesn't say: then there is no item for that question, and an empty list is a right answer. Never fill it in from what you know.

${READ_RULES}

Give the items under the chapter they stand in; leave out chapters without items.`,
  userText: (e) =>
    `${applyBook(e)}\n\nTHE CARDS' CHAPTER: ${e.chapter.index}: ${e.chapter.title}\n\nQUESTIONS:\n${e.questions.map((q) => `- ${q.text}`).join('\n')}`,
  schema: READ_SPEC.schema,
  sharedStart: (e) => (e.reuse ? applyBook(e) : ''),
  schemaName: 'apply_facts',
  parseAnswer: READ_SPEC.parseAnswer,
  evidenceText: () => '',
  onLimit: 'queue',
  request: READ_SPEC.request,
};

// ---------------------------------------------------------------------------------------------
// After the chapter's ideas: the points no card teaches, the questions the cards raise, and what
// to do with them. These steps only add; a finished card is never changed.

export interface FinishedCard {
  id: string;
  front: string;
  back: string;
  context: string;
}
/** A card the worth check threw out: it must not come back unmended through a later step. */
export interface DroppedCard {
  front: string;
  back: string;
  why: string;
}
const droppedBlock = (cards: DroppedCard[] | undefined): string =>
  cards?.length
    ? `\n\nDROPPED (cards that were written and thrown out, with the reason):\n${cards.map((c) => `- ${c.front} → ${c.back} | ${c.why}`).join('\n')}`
    : '';
const DROPPED_RULE = `What stands under DROPPED was thrown out for the reason given. Don't write it again, in whatever words, unless the facts let you put right that very reason (the missing how, the missing number), and then with that on the card.`;
const finishedBlock = (cards: FinishedCard[]): string =>
  `FINISHED CARDS:\n${cards.map((c) => `CARD ${c.id}: ${c.front} → ${c.back}${c.context ? ` | ${c.context}` : ''}`).join('\n')}`;

export interface PointsEvidence extends IdeaWriteEvidence {
  finished: FinishedCard[];
  /** The central facts no finished card rests on. */
  open: string[];
  dropped?: DroppedCard[];
}

export const POINTS_SPEC: AiStageSpec<PointsEvidence, ModelRole> = {
  ...IDEA_WRITE_SPEC,
  stage: 'cards.write-points',
  schemaName: 'point_cards',
  promptVersion: `p2.2.${EFFORT}`,
  system: `A reader has finished flashcards from one chapter of a non-fiction book and keeps them all. Some of the chapter's points may have no card. You get the finished cards, the chapter's checked facts (the quote is the book's own words) and OPEN, the ids of the central facts no finished card rests on.

Take the OPEN facts together, not one by one: facts about the same study, case or claim make one point. For each point decide: is there one idea here that is worth knowing and that no finished card teaches? If so, write its one card. If not, say why in no_card.
- An idea is not lost because the book tells it through somebody unknown, or calls something by a vague word. Ask the idea itself; say in the answer or the context what was done, to whom, and what came of it, in words the facts give; the person goes to the references.
- What a finished card already teaches, in its answer or its context, gets no second card, not even from another side. A step of an experiment, a person's background and a side figure are no point of their own.
- When the quote says something of a general case and the fact ties it to a special one, the card says what holds in general and what the special case adds.
- ${DROPPED_RULE}

${WORTH_KNOWING}

${IDEA_CARD_RULES}

no_card: every OPEN fact that no card cites, with the reason in a few words. No card at all is a right answer.
Write in the book's language. Plain text: no line breaks, no ids in the text.`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\n${finishedBlock(e.finished)}${droppedBlock(e.dropped)}\n\nFACTS:\n${e.facts.map(factBlock).join('\n\n')}${namesBlock(e.names)}\n\nOPEN: ${e.open.join(', ')}${remarksBlock(e.remarks)}`,
};

export type QuestionAsks = 'causes' | 'check' | 'avoid' | 'reach';
const QUESTION_ASKS: QuestionAsks[] = ['causes', 'check', 'avoid', 'reach'];
export interface OpenQuestion {
  subject: string;
  asks: QuestionAsks;
  question: string;
}
export interface SubjectsEvidence {
  title: string;
  author: string;
  finished: FinishedCard[];
}
export interface SubjectsAnswer {
  questions: (OpenQuestion & { answered_by: string })[];
}

export const SUBJECTS_SPEC: AiStageSpec<SubjectsEvidence, ModelRole> = {
  stage: 'cards.questions',
  promptVersion: `q1.0.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `A reader has finished flashcards from one chapter of a non-fiction book. The cards tell them about conditions and problems they may have, and about states, abilities and results worth reaching. You list the questions they ask next: "And what do I do with that?"

First find the subjects: every condition or problem, and every state, ability, practice or result worth having, that a card's question or answer is about and that an ordinary reader could have, get or do. Name one subject once, in its plainest general form; two words for one thing are one subject. Not a subject: how the body or the world works, a person, a study, a figure, and what appears only in passing.
For each subject go through these four:
- causes: what causes it, or makes it likelier? (a problem)
- check: how can a person tell whether they have it, are in it or do it right?
- avoid: how does a person avoid it, lessen it or get rid of it? (a problem)
- reach: how does a person do it, reach it, raise it or keep it? (a state, an ability, a practice)
Leave out those that make no sense for the subject. For each that is left:
- question: as the reader would ask it, understood alone, in the book's language.
- answered_by: the id of the finished card whose own question asks this; "" when there is none. A card that only touches it in its answer or context doesn't count.
Two subjects with the same question and the same answer are asked once, naming both.`,
  userText: (e) => `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\n${finishedBlock(e.finished)}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['questions'],
    properties: {
      questions: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['subject', 'asks', 'question', 'answered_by'],
          properties: {
            subject: { type: 'string' },
            asks: { type: 'string', enum: QUESTION_ASKS },
            question: { type: 'string' },
            answered_by: { type: 'string' },
          },
        },
      },
    },
  },
  schemaName: 'open_questions',
  parseAnswer: (raw) => {
    const r = raw as { questions?: unknown };
    if (!r || !Array.isArray(r.questions)) return null;
    return {
      questions: (r.questions as Record<string, unknown>[])
        .filter((q) => q && str(q.question) && QUESTION_ASKS.includes(q.asks as QuestionAsks))
        .map((q) => ({
          subject: str(q.subject),
          asks: q.asks as QuestionAsks,
          question: str(q.question),
          answered_by: str(q.answered_by),
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: WORTH_SPEC.request,
};

export interface QuestionCardsEvidence extends IdeaWriteEvidence {
  finished: FinishedCard[];
  questions: OpenQuestion[];
  dropped?: DroppedCard[];
}

export const QUESTION_CARDS_SPEC: AiStageSpec<QuestionCardsEvidence, ModelRole> = {
  ...IDEA_WRITE_SPEC,
  stage: 'cards.write-questions',
  schemaName: 'answer_cards',
  promptVersion: `q2.2.${EFFORT}`,
  system: `A reader has finished flashcards from one chapter of a non-fiction book, and asks the QUESTIONS those cards leave open. You write the cards that answer them. You get the finished cards, the questions, and the book's checked facts, from this chapter and from others (the quote is the book's own words).

For each question look through ALL the facts and gather everything that answers it. Then:
- answered by the facts: write the ONE card that asks it, with everything gathered in its answer. Several causes, signs or ways are a short list, the likeliest or best borne out first, each in a few words with what it does; what a list item needs explained goes to the context. A way the book says doesn't work, isn't enough or worked for one person is told as that. When the facts give only a part, ask for the part ("What is one way to …?").
- not answered, or only by something that leaves the reader where they were: no card.
Every question is asked by itself: no card for what the facts say beside it, however interesting it is. Never two cards for one question, and never one card for two questions with different answers. When one answer serves two subjects, one card names both. What a finished card already asks is not asked again.
What happened to one person is no way, cause or sign by itself: it can be the example beside one, and is told as one person's.
A danger, a limit or a person it isn't for that any fact states about something the card tells the reader to do goes into the answer when it fits there in a few words; otherwise a later step adds it as the card's caution, and it never goes into the context.
${DROPPED_RULE}

${WORTH_KNOWING}

${IDEA_CARD_RULES}

no_card: every question that got no card: its id (q0, q1, …) and the reason in a few words (the facts don't answer it; only a part, and too little; the answer leaves the reader where they were; already asked).
Write in the book's language. Plain text: no line breaks, no ids in the text.`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\n${finishedBlock(e.finished)}${droppedBlock(e.dropped)}\n\nQUESTIONS:\n${e.questions.map((q, i) => `- q${i} [${q.subject}; ${q.asks}] ${q.question}`).join('\n')}\n\nFACTS:\n${e.facts.map(factBlock).join('\n\n')}${namesBlock(e.names)}${remarksBlock(e.remarks)}`,
};

export interface ActionsEvidence extends IdeaWriteEvidence {
  finished: FinishedCard[];
  /** Second try: the lines the check refused, each with what was off. */
  off?: { id: string; action: string; why: string; warns?: boolean; passages?: string[] }[];
  /** Lines are wanted for these cards alone; the others are there so that nothing is told twice. */
  only?: string[];
}
export interface ActionLine {
  id: string;
  action: string;
  /** The line is a warning: it becomes the card's caution, not its action. */
  warns: boolean;
  cites: string[];
}

export const ACTIONS_SPEC: AiStageSpec<ActionsEvidence, ModelRole> = {
  stage: 'cards.actions',
  promptVersion: `k2.5.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `These flashcards from a non-fiction book are finished: their questions, answers and contexts never change. Some of them get a line more, or two: the ACTION, how the reader applies this card's idea in their own life, and the CAUTION, a warning about what the card tells them to do. A card can have both, each as a line of its own; most cards have neither, and no line is written for the sake of having one. You get the cards and the checked facts of the book, each with an id and the book's own words (the quote).

First the warnings. Take every card whose answer tells the reader to do something (steps, an exercise, a treatment), and look through ALL the facts, not only those beside it, for a danger, a limit or a person it isn't for. What the card doesn't say of these becomes its caution line, complete, in at most 45 words (warns: true): a reader who learns the steps must not learn them without it. A caution is only ever about something this card's own answer tells or leads the reader to do: what could go wrong with a thing the card never suggests is no caution of this card, however true.
Then go through the other cards one by one. First decide whether the idea is one a person can act on. How the body or the world works, a figure about the population and history are knowledge: they get none, with one exception: a finding about what makes something stronger, weaker, likelier or easier, which a person could bring about on purpose in their own life, gets the way when the facts say how it is done. Nor does a card that asks what a word means, with one exception: when the word names a state, a measure or a habit of a person's own that they can improve, reach or avoid, and no card's question asks how, that card gets the way. Where it is something to reach, keep up, lower, avoid, notice or test, or a cause a person can do something about, look through all the facts for how that is done.
- What to do, with the steps, numbers and limits the facts give, in at most 35 words. Test it: could the reader do it tomorrow with only this line, and is it a way to do, reach or use what this card's ANSWER says? Other advice from the same chapter, however good, is not this card's action. If not, there is no action.
- It never repeats the answer, and it serves this card's own question, not only its subject. What another card's question already asks for is not told again on a card that only touches the subject. One exception: a card that tells the reader to reach, keep to or stay under something, and leaves them unable to do it, always gets the way, in one short sentence, even when another card asks for it.
- A danger, a limit or a person it isn't for that any fact states about what the action tells the reader to do is that card's caution line (warns: true), beside the action, unless the card says it already. What the facts give as one person's own trial or claim is called that.
- warns: true for a caution line, false for an action line.
- Under LINES ONLY FOR, when it is given, write lines for those cards alone: the other cards are there so that nothing is told twice.
- cites: the ids of the facts the line rests on.
Use only what the facts say. Never add from memory, never settle what a fact leaves open, never make a claim surer, wider or narrower than its fact.
Give only the cards that get a line. A card with an action and a caution is given twice, once for each line. Write in the book's language, plain text.`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\n${finishedBlock(e.finished)}${e.only?.length ? `\n\nLINES ONLY FOR: ${e.only.join(', ')}` : ''}\n\nFACTS:\n${e.facts.map(factBlock).join('\n\n')}${remarksBlock(e.remarks)}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['actions'],
    properties: {
      actions: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'action', 'warns', 'cites'],
          properties: {
            id: { type: 'string' },
            action: { type: 'string' },
            warns: { type: 'boolean' },
            cites: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  },
  schemaName: 'card_actions',
  parseAnswer: (raw) => {
    const r = raw as { actions?: unknown };
    if (!r || !Array.isArray(r.actions)) return null;
    return {
      actions: (r.actions as Record<string, unknown>[])
        .filter((a) => a && str(a.id) && str(a.action))
        .map((a) => ({
          id: str(a.id),
          action: str(a.action),
          warns: a.warns === true,
          cites: Array.isArray(a.cites)
            ? a.cites.filter((x): x is string => typeof x === 'string')
            : [],
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: WORTH_SPEC.request,
};

/** Lines the check refused, once more with what was off. */
export const ACTIONS_AGAIN_SPEC: AiStageSpec<ActionsEvidence, ModelRole> = {
  ...ACTIONS_SPEC,
  stage: 'cards.actions-again',
  promptVersion: `k2.8.${EFFORT}`,
  system: `${ACTIONS_SPEC.system}

These lines were written before and refused (REFUSED, each with what was off). Give only those again, each as the kind of line it was (a caution stays a caution, warns: true), with exactly that put right from the facts and from the book's text the check read (THE CHECK READ, given with a line when the check read more than the facts say): a danger OFF names that stands there is taken from there, in the book's sense. What was left out is put in; when it no longer fits the length, a danger stays and the rest goes. What can't be put right gets no line.`,
  userText: (e) =>
    `${ACTIONS_SPEC.userText(e)}\n\nREFUSED:\n${(e.off ?? []).map((x) => `- card ${x.id}, its ${x.warns ? 'CAUTION' : 'ACTION'}: ${x.action}\n  OFF: ${x.why}${x.passages?.length ? `\n  THE CHECK READ (the book's own text around the line's facts):\n${x.passages.map((p) => `  “${p.replace(/\s+/g, ' ')}”`).join('\n')}` : ''}`).join('\n')}`,
};

export interface ActionCheckEvidence {
  title: string;
  cards: {
    id: string;
    front: string;
    back: string;
    context: string;
    action: string;
    /** The line is the card's caution. */
    warns?: boolean;
    /** With a caution: the card's action line, which it may warn about. */
    own?: string;
    passages: string[];
  }[];
}
export interface ActionVerdict {
  id: string;
  wrong: string;
  clash: string;
  serves: boolean;
  doable: boolean;
}

export const ACTION_CHECK_SPEC: AiStageSpec<ActionCheckEvidence, ModelRole> = {
  stage: 'cards.action-check',
  promptVersion: `k2.6.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You check the ACTION and CAUTION lines of flashcards made from a non-fiction book: what the card tells its reader to do, and what it warns them of. A card is given once per line; its id is the line's id. They may do it for years, so read every word against the passages it was made from. For each card:
- wrong: what the action says that the passages don't, or say differently: another step, number, amount or person; surer or wider than the book (one person's trial told as advice for all). Also a danger, a limit or a person it isn't for that the passages state about this very thing and that neither the action nor the card's answer or context says. A limit is what makes it unsafe, or useless when done otherwise (a dose, how long at most); that it takes a while or doesn't help everybody is none. "" when nothing. What the passages say besides that is no fault.
- clash: where the action and the card's answer tell the reader different things, in a few words; "" when they agree.
- serves: false when it is about something else than what this card's question is about, or only says the answer again; else true. An ACTION serves only when doing it is a way to do, reach or use what the card's ANSWER says: advice on the same subject that leads somewhere else than the answer (the answer is about how deep a seed is planted, the line about when to water) is false. Where the question is about a state, a cause or a risk, how to notice it, prevent it or get out of it serves it; so does a warning about the very thing it asks about, also when the question only asks what that is. A CAUTION serves only when it warns of something this card's own answer, or the ACTION line shown above it, tells or leads the reader to do: a warning about a thing the card never suggests is false here, however true it is.
- doable: false when a reader with only this card wouldn't know what to do; else true. A warning is doable when it says what not to do, where or for whom, or what to watch for.
Plainer words for the same thing are right.`,
  userText: (e) =>
    `BOOK: ${e.title}\n\n${e.cards.map((c) => `CARD ${c.id}\nQUESTION: ${c.front}\nANSWER: ${c.back}${c.context ? `\nCONTEXT: ${c.context}` : ''}\n${c.warns && c.own ? `ACTION: ${c.own}\n` : ''}${c.warns ? 'CAUTION' : 'ACTION'}: ${c.action}\n${passageBlock(c.passages)}`).join('\n\n---\n\n')}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['verdicts'],
    properties: {
      verdicts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'wrong', 'clash', 'serves', 'doable'],
          properties: {
            id: { type: 'string' },
            wrong: { type: 'string' },
            clash: { type: 'string' },
            serves: { type: 'boolean' },
            doable: { type: 'boolean' },
          },
        },
      },
    },
  },
  schemaName: 'action_verdicts',
  parseAnswer: (raw) => {
    const r = raw as { verdicts?: unknown };
    if (!r || !Array.isArray(r.verdicts)) return null;
    return {
      verdicts: (r.verdicts as Record<string, unknown>[])
        .filter((v) => v && typeof v.id === 'string')
        .map((v) => ({
          id: v.id as string,
          wrong: str(v.wrong),
          clash: str(v.clash),
          serves: v.serves === true,
          doable: v.doable === true,
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: WORTH_SPEC.request,
};

// ---------------------------------------------------------------------------------------------
// Terms: which ones the cards use, what each means (from an article), and the check of that

export interface TermsEvidence {
  title: string;
  author: string;
  cards: { id: string; front: string; back: string; context: string; action: string }[];
  remarks?: Remark[];
}
export interface FoundTerm {
  term: string;
  /** Other words on the cards for the very same thing. */
  also: string[];
  /** Of 100 ordinary adult readers, how many could say roughly what it means. */
  could_say: number;
  /** The reader's remarks ask for this very term. */
  asked: boolean;
  /** Encyclopedia article titles that would explain it, best first. */
  titles: string[];
  cards: string[];
  /** The card whose question already asks what the term is ('' = none). */
  taught: string;
  /** The longer listed phrase the cards use it in, when they never use it alone ('' = they do). */
  within?: string;
}

export const TERMS_SPEC: AiStageSpec<TermsEvidence, ModelRole> = {
  stage: 'cards.terms',
  promptVersion: `t4.3.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You get flashcards made from a non-fiction book. List the words and phrases on them that are niche or uncommon, so that each can be explained on the card. An explanation of a word the reader knows is clutter; a word they don't know and find no explanation for makes the card useless. Go card by card, through question, answer, context and action, and list every word and phrase that belongs to a field (medicine, biology, law, a trade …) or that some readers couldn't explain, also when you think most could: the program explains those below a limit, so a missing one is a loss and one too many costs nothing. The thing a question is about counts as well: a method, a practice, a tool or a place by its own name, also when another card tells what it is. Not people's names, not the name of a company or a brand (a card names one as an example, and what the company sells teaches nothing about the card's point), and not a term whose meaning the same card's answer, context or action already gives. Words of one family (a profession and its field) are one term, in the form the cards use most. Two words the cards use for the very same thing (heart attack, myocardial infarction) are one term too. A phrase that names a kind or a use of another uncommon thing can't be understood without that thing: list the phrase, and list the thing as a term of its own as well, with the same cards ("MRI angiogram" and "MRI scan"; "solvent-based paint" and "solvent").
- term: as the card writes it, in its base form (singular, lower case unless it is a name).
- also: the other words on the cards for the very same thing, as the cards write them; [] when there are none. A wider, narrower or milder thing is another term.
- could_say: how many of 100 adult native speakers who read general non-fiction could say what it is, not only that they have heard it? Keep to this scale: mortgage 95, inflation (prices) 90, photosynthesis 75, plate tectonics 65, isotope 30, escrow 30, moraine 5. A phrase that only puts everyday words together (a blocked drain, a sore throat) is as well known as its words. A phrase with a set limit or meaning (a second-degree burn, a prime interest rate) is judged whole: could they say what counts as one? The reader's remarks change no number: they only set asked.
- asked: true when THE READER'S REMARKS ask for the meaning of this very term, or say they don't know it; else false.
- titles: one to three titles of English Wikipedia articles that would say what it means, best first, exactly as the article is most likely titled. For a stage or kind of something, also the article on the thing itself. For something people measure, or a word for too much or too little of something, also the article that says what is normal (for nearsightedness, "Visual acuity").
- cards: the ids of every card that uses it.
- within: for a thing listed only because a longer phrase rests on it, that phrase exactly as you listed it; else "".
- taught: the id of the card whose question asks what this term is and whose answer says it in general, or, for a method, a practice or an exercise, the card that tells how it is done from start to end; "" when there is none. A card that only says one thing about it doesn't count.
Each term once.`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\n${e.cards.map((c) => `CARD ${c.id}\nQUESTION: ${c.front}\nANSWER: ${c.back}${extraTexts({ ...c, explanation: '', example: '' })}`).join('\n\n')}${remarksBlock(e.remarks ?? [])}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['terms'],
    properties: {
      terms: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['term', 'also', 'could_say', 'asked', 'titles', 'cards', 'taught', 'within'],
          properties: {
            term: { type: 'string' },
            also: { type: 'array', items: { type: 'string' } },
            could_say: { type: 'integer' },
            asked: { type: 'boolean' },
            titles: { type: 'array', items: { type: 'string' } },
            cards: { type: 'array', items: { type: 'string' } },
            taught: { type: 'string' },
            within: { type: 'string' },
          },
        },
      },
    },
  },
  schemaName: 'card_terms',
  parseAnswer: (raw) => {
    const r = raw as { terms?: unknown };
    if (!r || !Array.isArray(r.terms)) return null;
    const strings = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [];
    return {
      terms: (r.terms as Record<string, unknown>[])
        .filter((t) => t && str(t.term))
        .map((t) => ({
          term: str(t.term),
          also: strings(t.also),
          could_say: typeof t.could_say === 'number' ? t.could_say : 0,
          asked: t.asked === true,
          titles: strings(t.titles).slice(0, 3),
          cards: strings(t.cards),
          taught: str(t.taught),
          within: str(t.within),
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: WORTH_SPEC.request,
};

export interface DefineEvidence {
  title: string;
  /** Every term explained on the cards, so that two that are easily confused are told apart. */
  all?: string[];
  terms: {
    id: string;
    term: string;
    also?: string[];
    uses: string[];
    book: string[];
    sources: { title: string; text: string }[];
  }[];
}
export interface DefineAnswer {
  terms: {
    id: string;
    /** What the cards and the book's lines say the thing is or does there. */
    here: string;
    page: string;
    quote: string;
    /** A second sentence the meaning rests on, of the same source or another ('' = none). */
    more_page: string;
    more_quote: string;
    meaning: string;
    /** Articles that would say what the meaning still lacks. */
    look_up: string[];
    question: string;
  }[];
}

const allTerms = (all: string[] | undefined): string =>
  all?.length ? `ALL TERMS EXPLAINED ON THE CARDS: ${all.join(', ')}\n\n` : '';

function termBlock(t: DefineEvidence['terms'][number]): string {
  return `TERM ${t.id}: ${t.term}${t.also?.length ? `\nALSO CALLED ON THE CARDS: ${t.also.join(', ')}` : ''}\nON CARDS:\n${t.uses.map((u) => `- ${u}`).join('\n')}\nIN THE BOOK:\n${t.book.map((b) => `- …${b}…`).join('\n') || '-'}`;
}

export const DEFINE_SPEC: AiStageSpec<DefineEvidence, ModelRole> = {
  stage: 'cards.define',
  promptVersion: `t4.5.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You say what terms mean, for flashcards made from a non-fiction book. For each term you get the cards that use it, the book's lines around it, and texts of reference works (ARTICLE): a title ending in "(dictionary)" is a dictionary's entry with its senses numbered, the others are encyclopedia articles. Word the term's standard meaning only from such a text, never from memory. One word can mean one thing in people and another in a field beside it (in microbes, in machines, in law): put your meaning in the term's place on each card, and take the sense in which the card stays true. Take the dictionary's sense that the cards use; take an encyclopedia article only when there is no dictionary entry, when it lacks that sense, or when it is too bare or too technical to say to a reader without training what the thing is:
- here: what the cards and the book's lines say this thing is or does there, in a few words, close to their own ("keeps clots from forming"); "" when they only name it.
- page: the title of the article used, exactly as given; "" when none of them says what the term means in the sense the cards use. An article about one case of the thing (the handling of one illness, for a word used of every illness) is no source for the word in general unless it states the general meaning in so many words: then page is "" and look_up names the article on the thing itself.
- quote: the one sentence, or part of one, of that article that says what it is, copied exactly, character for character.
- more_page, more_quote: a second sentence the meaning needs, copied the same way from the same article or from another one given, with that one's title: the normal values, or from where on it is too much or too little; what sets the thing apart, when quote only names its kind; the side of it the book's lines speak of, when quote leaves that out. "" and "" when quote is enough.
- meaning: what it is, in one or two short sentences a reader without training understands: what kind of thing it is, then what sets it apart. Nothing the quoted articles don't say, no number they don't give, as strongly as they put it. A technical word is put in plain words. Say what the reader needs to know the thing and stop: every example, date, kind or side effect beyond that is one more thing that can be wrong. Don't begin with the term itself, and don't use it in the meaning. "" when page is "". Three tests:
  1. Does it fit the place where the reader meets the word? It is the standard meaning, never only what the book says of the thing; but of a thing that does several things, the side you wrote under here comes first, as far as the articles bear it out and whatever they put first themselves, and at most one other follows. Aspirin, in a book on the heart, is a drug that keeps the blood from clotting, and also eases pain, though its article opens with pain. The kind of thing you name is true of everything the word covers, never only of the sort the cards mention: in a book on roads, salt is a mineral that also stands on every table, not "what keeps streets free of ice". And no card may be contradicted: where the article counts or divides the thing otherwise than a card does (two halves there, three parts here), leave the count out and say only what both bear out.
  2. Does it tell the reader something the word doesn't say by itself? "Overheating: getting hotter than is good for something" tells nothing. Say what counts as it: the normal value, with its unit, and from where on it is too much, too little, good or bad; else how one notices it or what it does. The same for everything people measure: what is normal for the thing the cards measure, not only where the scale begins and ends. When it is about two measures at once (how often and how much), the reader needs what is normal for each; the one no article gives goes under look_up. A value an article calls ideal or harmless is no measure alone: when the article also says from where on a guideline or common practice calls it too much or too little, give both, so that a reader can place their own number without alarm.
  3. Would a reader take it for the very same thing as another of the terms explained on the cards? Only then say in a few words what sets the two apart. Say nothing of what it isn't where nobody would mix them up.
- look_up: one or two titles of English Wikipedia articles, as they are most likely titled, that would give what test 1 or 2 asks and the articles given don't hold (for nearsightedness without the normal sharpness of sight, "Visual acuity"). The program then fetches them and asks you again. [] when the meaning passes the tests.
- question: the question of the term's own card, which asks only what the thing is: "What is a second mortgage?", "What are tectonic plates?"; for a word that names no thing, "What does insolvent mean?". Never what it does, causes or controls. When the cards use another word for it too, both stand in the question ("What is a heart attack, also called myocardial infarction?").`,
  userText: (e) =>
    `BOOK: ${e.title}\n\n${allTerms(e.all)}${e.terms.map((t) => `${termBlock(t)}\n${t.sources.map((s) => `ARTICLE "${s.title}":\n${s.text}`).join('\n\n') || 'ARTICLE: none found'}`).join('\n\n---\n\n')}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['terms'],
    properties: {
      terms: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: [
            'id',
            'here',
            'page',
            'quote',
            'more_page',
            'more_quote',
            'meaning',
            'look_up',
            'question',
          ],
          properties: {
            id: { type: 'string' },
            here: { type: 'string' },
            page: { type: 'string' },
            quote: { type: 'string' },
            more_page: { type: 'string' },
            more_quote: { type: 'string' },
            meaning: { type: 'string' },
            look_up: { type: 'array', items: { type: 'string' } },
            question: { type: 'string' },
          },
        },
      },
    },
  },
  schemaName: 'term_meanings',
  parseAnswer: (raw) => {
    const r = raw as { terms?: unknown };
    if (!r || !Array.isArray(r.terms)) return null;
    return {
      terms: (r.terms as Record<string, unknown>[])
        .filter((t) => t && typeof t.id === 'string')
        .map((t) => ({
          id: t.id as string,
          here: str(t.here),
          page: str(t.page),
          quote: str(t.quote),
          more_page: str(t.more_page),
          more_quote: str(t.more_quote),
          meaning: str(t.meaning),
          look_up: (Array.isArray(t.look_up) ? t.look_up.map(str) : []).filter(Boolean).slice(0, 2),
          question: str(t.question),
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: WORTH_SPEC.request,
};

/** The terms the first try left without a meaning, with more articles and the book's own lines. */
export const DEFINE_AGAIN_SPEC: AiStageSpec<
  Omit<DefineEvidence, 'terms'> & { terms: (DefineEvidence['terms'][number] & { off: string })[] },
  ModelRole
> = {
  ...DEFINE_SPEC,
  stage: 'cards.define-again',
  promptVersion: `t4.7.${EFFORT}`,
  system: `${DEFINE_SPEC.system}

These terms are tried a second time: OFF says what was wrong the first time, and the meaning that was refused, if any. Correct exactly that, in as few words as before: no exceptions, shares of cases or history of the word added to be safe. Where the article is said to be out of date or too narrow on a detail, leave that detail out.
- An article on the same thing under another name, or a paragraph of an article on the wider thing, will do when it says what this term means in the sense the cards use.
- The article titled "THE BOOK" is the book itself, its passages joined with "…". Use it when no other article explains the term in the cards' sense (a term of the book's own, a named method or scale): the quote then stands in one passage, and the meaning says only what the book says. It may also be the second sentence (more_page) beside another article's, for the side of the thing the book speaks of.
- A meaning taken from THE BOOK says what the thing is as the book describes it: what it consists of, how it works or, for a method, what one does in it. A sentence about its place in the book (that the book teaches it, that the rest is built on it) tells the reader nothing: leave it out. Don't open with "In this book": the program puts the book's name into the question.
- OFF may hold a note the reader wrote on the term's earlier card, which they removed. The note says what that meaning lacked or got wrong: mend exactly that from the articles, as far as they say it, and leave out what they don't say.`,
  userText: (e) =>
    `BOOK: ${e.title}\n\n${allTerms(e.all)}${e.terms.map((t) => `${termBlock(t)}\nOFF: ${t.off}\n${t.sources.map((x) => `ARTICLE "${x.title}":\n${x.text}`).join('\n\n') || 'ARTICLE: none found'}`).join('\n\n---\n\n')}`,
};

export interface DefineCheckEvidence {
  title: string;
  /** The meanings of the set's other terms, so that two nobody can tell apart are seen. */
  others?: { id: string; term: string; meaning: string }[];
  terms: (DefineEvidence['terms'][number] & {
    meaning: string;
    /** What was wrong with an earlier wording. */
    objection?: string;
    /** How the article's title stands to the term, when it isn't the term. */
    note?: string;
  })[];
}
export interface DefineVerdict {
  id: string;
  wrong: string;
  /** What the cards and the book's lines say the thing is or does, and what the meaning says first. */
  here: string;
  first: string;
  sense: 'same' | 'other';
  /** What the meaning tells beyond the word itself ('' = nothing). */
  tells: string;
  /** Another term of the set whose meaning can't be told from this one ('' = none). */
  like: string;
  verdict: 'right' | 'wrong';
}

export const DEFINE_CHECK_SPEC: AiStageSpec<DefineCheckEvidence, ModelRole> = {
  stage: 'cards.define-check',
  promptVersion: `t3.6.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You check the meanings of terms on flashcards. For each term you get the cards that use it, the book's lines around it, the text of the article (or the two) it was worded from, and the MEANING to check. A wrong meaning teaches a reader something false for years, so read every word of it. The standard is a good dictionary for general readers: what such a dictionary would print is right, though a specialist could name an exception, a rare sort or a neighbouring class. A meaning made longer to cover those serves the reader worse. Where a card itself says what the term means and says it more narrowly than the reference works (a measure counted for one outcome only, where they count any), the standard meaning is right and sense is same: the card's use is one case of it.
- wrong: what the meaning says that the article doesn't, says differently, or leaves out so that it becomes false or fits something else as well; also anything any standard reference work would call wrong, and a kind of thing that is true of only some of what the word covers. "True of only some" is meant of what a general reader knows the word for (medicine said to be what keeps blood from clotting), not of a rare sort. That it leaves out a further part, sort, share of cases or exception is not wrong as long as it doesn't deny it. "" when nothing.
- here: what the cards and the book's lines say the thing is or does there, in a few words; "" when they only name it.
- first: what the meaning says first that the thing does or is for, in a few words.
- sense: put the meaning in the term's place on each of the cards and read the card again. same: every card still says what it said, about the same kind of creature, thing and situation. other: a card becomes odd or untrue (the meaning is of another field's sense, in microbes when the card is about people), or it explains a wider or narrower thing without saying so, or it contradicts what a card says of the thing (another number of parts), or first is another side of the thing than here (aspirin first as a painkiller, in a book on the heart), unless the articles say nothing of that side. When you say other, wrong tells which card becomes odd or untrue, and how.
- tells: what a reader who has never met the word learns from the meaning, in a few words; plain words for a word made of foreign parts tell something. "" when it only says the word again in other words ("overheating: getting hotter than is good for something"), or names too much, too little, fast or slow and leaves the reader asking what is normal and how they would tell, or explains a measure without saying which values are normal for what the cards measure, though an article gives them, or only says where the thing stands in the book (that the book teaches it, that its method rests on it) without saying what it is.
- like: the id of another term, here or under OTHER MEANINGS, whose meaning would do for this one just as well, so that a reader who knows both couldn't say how they differ; "" when there is none. A whole and its part, or a thing and its opposite, are easily told apart.
- verdict: right only when wrong is "", sense is same, tells isn't "" and like is ""; else wrong. Plainer words for the same thing are right, and so is leaving out what isn't needed to know what it is.`,
  userText: (e) =>
    `BOOK: ${e.title}\n\n${e.terms.map((t) => `${termBlock(t)}\n${t.sources.map((s) => `ARTICLE "${s.title}":\n${s.text}`).join('\n\n')}${t.note ? `\nNOTE: ${t.note}` : ''}\nMEANING: ${t.meaning}${t.objection ? `\nAn earlier wording was refused for this; right only when this wording is free of it: ${t.objection}` : ''}`).join('\n\n---\n\n')}${e.others?.length ? `\n\nOTHER MEANINGS (not to judge):\n${e.others.map((x) => `${x.id} ${x.term}: ${x.meaning}`).join('\n')}` : ''}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['verdicts'],
    properties: {
      verdicts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'wrong', 'here', 'first', 'sense', 'tells', 'like', 'verdict'],
          properties: {
            id: { type: 'string' },
            wrong: { type: 'string' },
            here: { type: 'string' },
            first: { type: 'string' },
            sense: { type: 'string', enum: ['same', 'other'] },
            tells: { type: 'string' },
            like: { type: 'string' },
            verdict: { type: 'string', enum: ['right', 'wrong'] },
          },
        },
      },
    },
  },
  schemaName: 'term_verdicts',
  parseAnswer: (raw) => {
    const r = raw as { verdicts?: unknown };
    if (!r || !Array.isArray(r.verdicts)) return null;
    return {
      verdicts: (r.verdicts as Record<string, unknown>[])
        .filter((v) => v && typeof v.id === 'string')
        .map((v) => ({
          id: v.id as string,
          wrong: str(v.wrong),
          here: str(v.here),
          first: str(v.first),
          sense: v.sense === 'same' ? 'same' : 'other',
          tells: str(v.tells),
          like: str(v.like),
          verdict: v.verdict === 'right' ? 'right' : 'wrong',
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: WORTH_SPEC.request,
};

// ---------------------------------------------------------------------------------------------
// Evidence from outside the book: what to look for, the lines, and their check

export interface FoundTopic {
  topic: string;
  cards: string[];
  /** Search words for official health guidance. */
  guidance: string[];
  /** Search words for guidelines and reviews of many studies. */
  reviews: string[];
}

export const EVIDENCE_TOPICS_SPEC: AiStageSpec<TermsEvidence, ModelRole> = {
  stage: 'cards.evidence-topics',
  promptVersion: `e1.1.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You get flashcards made from a non-fiction book. Next to what the book says, a card may carry a separate line with what official guidance, or a review that combines many studies, says a person can do about it, or whether the studies bear the book's advice out. You decide what to look for; a program then searches with your words.
List the topics worth looking up: things on the cards a reader could act on (reduce, avoid, treat, train, test, notice), and advice or remedies of the book whose worth or safety matters. Not plain facts nothing can be done with, history, one person's story, or definitions. A book on a subject such research doesn't cover may have none: an empty list is then right.
- topic: the question a reader would ask, in a few words ("how to get rid of cold sores", "is it safe and useful to take lysine for them").
- cards: the ids of the cards it belongs to. A card may be under two topics.
- guidance: one or two names of a health topic as a public health site titles it, each one to three words ("cold sores", "headache"); empty when it isn't a health matter.
- reviews: one to three searches of a database of medical and scientific papers, each two to five plain English words that must all occur ("lysine cold sores", "sunscreen cold sores prevention"); the program adds "review" itself. Make them different from each other, the broader one last.
Cards about the same question go under one topic, each topic once.`,
  userText: TERMS_SPEC.userText,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['topics'],
    properties: {
      topics: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['topic', 'cards', 'guidance', 'reviews'],
          properties: {
            topic: { type: 'string' },
            cards: { type: 'array', items: { type: 'string' } },
            guidance: { type: 'array', items: { type: 'string' } },
            reviews: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  },
  schemaName: 'evidence_topics',
  parseAnswer: (raw) => {
    const r = raw as { topics?: unknown };
    if (!r || !Array.isArray(r.topics)) return null;
    const strings = (v: unknown) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [];
    return {
      topics: (r.topics as Record<string, unknown>[])
        .filter((t) => t && str(t.topic))
        .map((t) => ({
          topic: str(t.topic),
          cards: strings(t.cards),
          guidance: strings(t.guidance).slice(0, 2),
          reviews: strings(t.reviews).slice(0, 3),
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: WORTH_SPEC.request,
};

export interface EvidenceEvidence {
  title: string;
  topic: string;
  /** Second try: lines that were refused for how they were worded. */
  off?: { card: string; text: string; why: string }[];
  cards: { id: string; front: string; back: string; context: string; action: string }[];
  sources: { id: string; about: string; title: string; text: string }[];
}
export interface EvidenceLine {
  card: string;
  source: string;
  quote: string;
  text: string;
  stance: 'adds' | 'agrees' | 'disagrees';
}
const STANCES = ['adds', 'agrees', 'disagrees'] as const;

export const EVIDENCE_SPEC: AiStageSpec<EvidenceEvidence, ModelRole> = {
  stage: 'cards.evidence',
  promptVersion: `e3.2.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `Flashcards were made from a non-fiction book. You write the Evidence line some of them get: what a source outside the book says that helps a reader act on the card, or know how far to trust its advice. The line is shown apart from the book's text, with the name of the source. You get one topic, its cards and the sources (SOURCE: official health guidance, guidelines, reviews of many studies; of papers, the abstract). Use only the sources' texts, never your memory.
- Write a line only when a source speaks to the very thing the card is about, and only when the reader would do or believe something else after reading it: a danger or a doubt about what the card advises, the step the card leaves open, how strong the proof for its advice is. What only says the card again, or puts one more figure beside it, is no line. A source on something near it, or on other people than a general reader or the people the card is about (patients of another disease, premature babies), is no use: then no line. No lines at all is a right answer.
- Each card asks one thing, and a line bears on that card's own answer. Read the question and the answer, then your line: does it say whether that answer is true, how well it is borne out, what danger lies in following it, or the step it leaves open? On a card about how to do something, whether doing it brings what people do it for, and what harm it can do, is its evidence too: a review of that very method always gets a line there, with what it found and how strong the proof is. What to do about something the card only mentions is no line: on a card about when not to climb a ladder, "after a fall, rest the leg" helps nobody.
- Never a line that only tells the reader to see, ask or call a doctor or another expert, to be tested by one, or to write things down for one.
- card: the id of the one card it fits best. Never the same statement on two cards, at most two lines on a card.
- source: the id of the source.
- quote: the sentence, or part of one, of that source the line rests on, copied exactly, character for character.
- text: one or two short sentences, at most 35 words together, in plain words, no technical word unexplained: what to do and what it does, or what the studies found. Nothing the source doesn't say. As strongly as it says it: "may", "low certainty", "small studies", "in adults with …" stay. A number only with what it counts; a rounded one with "about". When the studies are mixed, say so with both sides. When it names a danger or who should not do it, say that. Don't name the source, and never say "the book".
- stance: agrees (the source bears out what the card says), disagrees (on that very thing it finds otherwise, or warns of it: not a case the card doesn't speak of, nor another method), adds (it says something more).
When sources differ, prefer official guidance and guidelines, then the newest and largest review. A source on that very thing that disagrees with the book's advice, or warns of it, always gets a line: the reader must not learn the advice without it. One on something near it stays out, whatever it finds.`,
  userText: (e) =>
    `BOOK: ${e.title}\nTOPIC: ${e.topic}\n\n${e.cards.map((c) => `CARD ${c.id}\nQUESTION: ${c.front}\nANSWER: ${c.back}${extraTexts({ ...c, explanation: '', example: '' })}`).join('\n\n')}\n\n${e.sources.map(sourceBlock).join('\n\n')}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['lines'],
    properties: {
      lines: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['card', 'source', 'quote', 'text', 'stance'],
          properties: {
            card: { type: 'string' },
            source: { type: 'string' },
            quote: { type: 'string' },
            text: { type: 'string' },
            stance: { type: 'string', enum: [...STANCES] },
          },
        },
      },
    },
  },
  schemaName: 'evidence_lines',
  parseAnswer: (raw) => {
    const r = raw as { lines?: unknown };
    if (!r || !Array.isArray(r.lines)) return null;
    return {
      lines: (r.lines as Record<string, unknown>[])
        .filter((l) => l && str(l.text) && STANCES.includes(l.stance as EvidenceLine['stance']))
        .map((l) => ({
          card: str(l.card),
          source: str(l.source),
          quote: str(l.quote),
          text: str(l.text),
          stance: l.stance as EvidenceLine['stance'],
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: WORTH_SPEC.request,
};

/** Lines refused for their wording, once more: a warning must not be lost to a slip. */
export const EVIDENCE_AGAIN_SPEC: AiStageSpec<EvidenceEvidence, ModelRole> = {
  ...EVIDENCE_SPEC,
  stage: 'cards.evidence-again',
  system: `${EVIDENCE_SPEC.system}

Some lines were refused for the way they were worded (REFUSED, each with what was off). Give only those again, for the same card, with exactly that put right: what was left out is put in, what went further than the source is brought back to it, the stance is what the source does to the card's own statement. What can't be put right in the length allowed gets no line.`,
  userText: (e) =>
    `${EVIDENCE_SPEC.userText(e)}\n\nREFUSED:\n${(e.off ?? []).map((x) => `- card ${x.card}: ${x.text}\n  OFF: ${x.why}`).join('\n')}`,
};

function sourceBlock(s: EvidenceEvidence['sources'][number]): string {
  return `SOURCE ${s.id} (${s.about}): "${s.title}"\n${s.text}`;
}

export interface EvidenceCheckEvidence {
  title: string;
  lines: {
    id: string;
    front: string;
    back: string;
    action: string;
    text: string;
    stance: string;
    source: EvidenceEvidence['sources'][number];
  }[];
}
export interface EvidenceVerdict {
  id: string;
  wrong: string;
  strength: 'same' | 'changed';
  people: 'same' | 'changed';
  stance: 'right' | 'wrong';
  /** What the card's question asks and what the line tells, side by side. */
  asks: string;
  tells: string;
  fits: boolean;
  /** All it tells the reader to do is to turn to a doctor or another expert. */
  expert: boolean;
  /** What a reader who knows the card would do or believe differently after the line ('' = nothing). */
  use: string;
}

export const EVIDENCE_CHECK_SPEC: AiStageSpec<EvidenceCheckEvidence, ModelRole> = {
  stage: 'cards.evidence-check',
  promptVersion: `e3.1.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `You check lines of evidence on flashcards. Each LINE says what one source, outside the book, found or advises; a reader may act on it for years. You get the card, the LINE with its stance, and the whole text of its source. Read every word of the line against the source.
- wrong: what the line says that the source doesn't, says differently, or leaves out so that a reader is misled: a danger, a condition, the other half of mixed results. "" when nothing.
- strength: changed when the line is surer or less sure than the source (a possibility told as a fact, "low certainty" or "small studies" dropped where it matters), else same.
- people: changed when the line speaks of other people, or of more people, than the source, else same.
- stance: right when "agrees", "disagrees" or "adds" is what the source does next to the card's own statement, else wrong.
- asks: what the card's question asks, in a few words.
- tells: what the line tells, in a few words.
- fits: put asks and tells side by side. true only when the line bears on the card's own answer: whether it is true, how well it is borne out, the danger in following it, the step it leaves open, and, on a card about how to do something, whether doing it brings what people do it for. false when it tells about something the card only mentions, when the source is about something else, or when a reader without training can't understand or use it.
- expert: true when all the line tells the reader to do is to see, ask or call a doctor or another expert, to be tested by one, or to write things down for one; else false.
- use: what a reader who knows the card would do or believe differently after this line, in a few words: a danger or doubt about advice on the card, the step the card leaves open, how strong the proof for its advice is. "" when it changes nothing: it says again what the card says, confirms a plain fact, gives a figure beside the one on the card, or is common sense.
Plainer words for the same thing are right, and so is a rounded number that says "about". What the line leaves out is wrong only when the reader would be misled about this card's answer.`,
  userText: (e) =>
    `BOOK: ${e.title}\n\n${e.lines.map((l) => `LINE ${l.id}: ${l.text}\nSTANCE: ${l.stance}\nON THE CARD: ${l.front} → ${l.back}${l.action ? `\nTHE CARD'S ACTION: ${l.action}` : ''}\n${sourceBlock(l.source)}`).join('\n\n---\n\n')}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['verdicts'],
    properties: {
      verdicts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: [
            'id',
            'wrong',
            'strength',
            'people',
            'stance',
            'asks',
            'tells',
            'fits',
            'expert',
            'use',
          ],
          properties: {
            id: { type: 'string' },
            wrong: { type: 'string' },
            strength: { type: 'string', enum: ['same', 'changed'] },
            people: { type: 'string', enum: ['same', 'changed'] },
            stance: { type: 'string', enum: ['right', 'wrong'] },
            asks: { type: 'string' },
            tells: { type: 'string' },
            fits: { type: 'boolean' },
            expert: { type: 'boolean' },
            use: { type: 'string' },
          },
        },
      },
    },
  },
  schemaName: 'evidence_verdicts',
  parseAnswer: (raw) => {
    const r = raw as { verdicts?: unknown };
    if (!r || !Array.isArray(r.verdicts)) return null;
    return {
      verdicts: (r.verdicts as Record<string, unknown>[])
        .filter((v) => v && typeof v.id === 'string')
        .map((v) => ({
          id: v.id as string,
          wrong: str(v.wrong),
          strength: v.strength === 'same' ? 'same' : 'changed',
          people: v.people === 'same' ? 'same' : 'changed',
          stance: v.stance === 'right' ? 'right' : 'wrong',
          asks: str(v.asks),
          tells: str(v.tells),
          fits: v.fits === true,
          expert: v.expert === true,
          use: str(v.use),
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: WORTH_SPEC.request,
};

// What a reader's note on a card they kept asks for: that is done, and nothing else on the card.

export type NoteAskKind =
  | 'wording'
  | 'action'
  | 'caution'
  | 'term'
  | 'evidence'
  | 'card-type'
  | 'question';
export interface NoteAsk {
  kind: NoteAskKind;
  /** For a term: the word that needs a meaning or a card. */
  term: string;
  what: string;
}
export interface NotesEvidence {
  title: string;
  author: string;
  cards: {
    id: string;
    /** A term's own card. */
    word: boolean;
    /** The reader removed the card: the note may say what would have made it worth keeping. */
    removed?: boolean;
    front: string;
    back: string;
    context: string;
    action: string;
    caution: string;
    terms: string;
    note: string;
  }[];
}
const NOTE_KINDS: NoteAskKind[] = [
  'wording',
  'action',
  'caution',
  'term',
  'evidence',
  'card-type',
  'question',
];

export const NOTES_SPEC: AiStageSpec<NotesEvidence, ModelRole> = {
  stage: 'cards.notes',
  promptVersion: `n1.2.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `A reader went through flashcards made from a non-fiction book, kept these, and left a note on each (THE READER). For each card, list what the note asks to have changed on THAT card. The program then does exactly that and leaves everything else on the card as the reader kept it, so what you list is binding: something the note asks for and you leave out is not done, and something you add changes a card the reader was content with.
One entry for each thing the note asks:
- kind "wording": the question, the answer or the context is to change. Something there is wrong, unclear, missing, sounds wider than what the book says, or stands in the wrong place. A question the reader asks about what the card says ("is that so for all of them or only for one?") is wording too: the card left it open.
- kind "action": the card should say what to do, or what its Action line says is doubted or wrong.
- kind "caution": the card should carry a warning, or something on it is a warning and should stand as one. A warning that stands in the context is two entries: "caution", and "wording" for the context that is to lose it.
- kind "term": a word needs a meaning on the card or a card of its own. term is that word as the reader writes it, in its base form; one entry for each word.
- kind "question": only on a word's own card: the reader asks something about the thing itself that its meaning doesn't say (why it matters, what it is for, how it comes about). what is that question in the reader's sense, as a question. Asking what a word means is "term", not this.
- kind "evidence": the note is about the lines from outside the book.
- kind "card-type": a picture, a sound, a new field, the layout, the order of the cards: the form of the card, which no wording gives.
- what: at most 15 words that say what is to be done, as an instruction ("say which of the diseases the claim is about"). term is "" for every kind but "term"; for "question" what is the question itself.
Don't read more into a note than it says. Praise, a note that the card is fine, and anything the note itself takes back ask for nothing. A note that speaks of all cards of a kind is listed for this card only. A note that asks for a card on another subject is not about this card: nothing.
A card marked REMOVED BY THE READER is a word's own card the reader threw out. List what its note says must be different for the card to be worth having, the same way. A note that says the card isn't wanted at all (the word is common, the thing doesn't matter to them) asks for nothing.
Give every card's id exactly once, with asks [] when the note asks for nothing.`,
  userText: (e) =>
    `BOOK: ${e.title}\nAUTHOR: ${e.author}\n\n${e.cards
      .map(
        (c) =>
          `CARD ${c.id}${c.word ? " (a word's own card)" : ''}${c.removed ? ' REMOVED BY THE READER' : ''}\nQUESTION: ${c.front}\nANSWER: ${c.back}${c.context ? `\nCONTEXT: ${c.context}` : ''}${c.action ? `\nACTION: ${c.action}` : ''}${c.caution ? `\nCAUTION: ${c.caution}` : ''}${c.terms ? `\nTERMS: ${c.terms}` : ''}\nTHE READER: ${c.note.replace(/\s+/g, ' ')}`,
      )
      .join('\n\n')}`,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['cards'],
    properties: {
      cards: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'asks'],
          properties: {
            id: { type: 'string' },
            asks: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['kind', 'term', 'what'],
                properties: {
                  kind: { type: 'string', enum: NOTE_KINDS },
                  term: { type: 'string' },
                  what: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
  },
  schemaName: 'note_asks',
  parseAnswer: (raw) => {
    const r = raw as { cards?: unknown };
    if (!r || !Array.isArray(r.cards)) return null;
    return {
      cards: (r.cards as Record<string, unknown>[])
        .filter((c) => c && typeof c.id === 'string' && Array.isArray(c.asks))
        .map((c) => ({
          id: c.id as string,
          asks: (c.asks as Record<string, unknown>[])
            .filter((a) => a && NOTE_KINDS.includes(a.kind as NoteAskKind))
            .map((a) => ({ kind: a.kind as NoteAskKind, term: str(a.term), what: str(a.what) })),
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: WORTH_SPEC.request,
};

// A question the reader wrote on a word's own card: answered beside the meaning, never in it.

export interface NoteAnswerEvidence {
  title: string;
  cards: {
    id: string;
    term: string;
    front: string;
    back: string;
    questions: string[];
    /** Articles and the book's lines, each under its name. */
    texts: { name: string; text: string }[];
  }[];
}
export interface NoteAnswer {
  id: string;
  context: string;
  quote: string;
  front: string;
  back: string;
}
const noteAnswerText = (e: NoteAnswerEvidence, a?: Map<string, NoteAnswer>): string =>
  `BOOK: ${e.title}\n\n${e.cards
    .map(
      (c) =>
        `CARD ${c.id}\nQUESTION: ${c.front}\nANSWER: ${c.back}\nTHE READER ASKS: ${c.questions.join(' ')}${a ? `\nCONTEXT LINE: ${a.get(c.id)?.context ?? ''}\nOWN CARD: ${a.get(c.id)?.front ?? ''} / ${a.get(c.id)?.back ?? ''}` : ''}\n${c.texts.map((t) => `${t.name}:\n${t.text}`).join('\n\n')}`,
    )
    .join('\n\n---\n\n')}`;

export const NOTE_ANSWER_SPEC: AiStageSpec<NoteAnswerEvidence, ModelRole> = {
  stage: 'cards.note-answer',
  promptVersion: `q1.0.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `A reader keeps a flashcard that says what a word means, and asked something more about the thing (THE READER ASKS). The card's answer stays as it is: one card, one thing. Answer the reader's question from the texts given, and only from them, twice:
- context: one or two plain sentences, at most 35 words, that answer it. It stands under the answer as background and is read after the card is turned: it doesn't say the meaning again and doesn't begin with the word's definition.
- front and back: the same as a flashcard of its own. front asks the reader's question so that it is clear without the other card (it names the thing). back answers in at most 25 words, one thing only.
- quote: one sentence copied word for word from the texts that shows the answer.
Say nothing the texts don't say: no number, cause or use from what you know yourself. Where the reader asks several things, answer what the texts answer. Where the texts answer none of it, give "" for all four.
Give every card's id exactly once.`,
  userText: (e) => noteAnswerText(e),
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['answers'],
    properties: {
      answers: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'context', 'quote', 'front', 'back'],
          properties: {
            id: { type: 'string' },
            context: { type: 'string' },
            quote: { type: 'string' },
            front: { type: 'string' },
            back: { type: 'string' },
          },
        },
      },
    },
  },
  schemaName: 'note_answers',
  parseAnswer: (raw) => {
    const r = raw as { answers?: unknown };
    if (!r || !Array.isArray(r.answers)) return null;
    return {
      answers: (r.answers as Record<string, unknown>[])
        .filter((v) => v && typeof v.id === 'string')
        .map((v) => ({
          id: v.id as string,
          context: str(v.context),
          quote: str(v.quote),
          front: str(v.front),
          back: str(v.back),
        })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: WORTH_SPEC.request,
};

export interface NoteAnswerCheckEvidence extends NoteAnswerEvidence {
  answers: NoteAnswer[];
}

export const NOTE_ANSWER_CHECK_SPEC: AiStageSpec<NoteAnswerCheckEvidence, ModelRole> = {
  stage: 'cards.note-answer-check',
  promptVersion: `q1.0.${EFFORT}`,
  tasks: CARD_TASKS,
  system: `A reader asked something about a flashcard that says what a word means (THE READER ASKS). Someone answered it from the texts given: as a CONTEXT LINE under the card, and as a card of its own (OWN CARD, question / answer). The reader will learn both for years. Read every word of both against the texts. For each card:
- wrong: what the context line or the own card says that the texts don't say, or say differently: another cause, use, number or amount, something said surer or wider than the texts. Also when it doesn't answer what the reader asked, or the own card's question can't be understood without the other card. "" when all of it stands in the texts and answers the question.
Plainer words for the same thing are right. Give every card's id exactly once.`,
  userText: (e) => noteAnswerText(e, new Map(e.answers.map((a) => [a.id, a]))),
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['verdicts'],
    properties: {
      verdicts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'wrong'],
          properties: { id: { type: 'string' }, wrong: { type: 'string' } },
        },
      },
    },
  },
  schemaName: 'note_answer_verdicts',
  parseAnswer: (raw) => {
    const r = raw as { verdicts?: unknown };
    if (!r || !Array.isArray(r.verdicts)) return null;
    return {
      verdicts: (r.verdicts as Record<string, unknown>[])
        .filter((v) => v && typeof v.id === 'string')
        .map((v) => ({ id: v.id as string, wrong: str(v.wrong) })),
    };
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: WORTH_SPEC.request,
};

// ---------------------------------------------------------------------------------------------
// One pass per chapter (2026-12-28, the price target: docs/design/anki-cards.md "The price
// target"): the chapter is read and its cards are written in one request, with the passages they
// rest on. The reader's remarks stand at the start, so every chapter's request reuses them.

export interface OnePassEvidence extends ReadChapterEvidence {
  remarks: Remark[];
}
export interface OnePassAnswer {
  /** The passages the cards rest on, in the answer's order: a card cites them by "f1", "f2", … */
  /** Where each passage starts and ends in the chapter: the program takes its text from the book. */
  facts: { from: string; to: string }[];
  cards: (WriteAnswer['cards'][number] & { action: string; caution: string })[];
  no_card: { id: string; reason: string }[];
}

const onePassHead = (e: OnePassEvidence): string =>
  `BOOK: ${e.title}\nAUTHOR: ${e.author}${remarksBlock(e.remarks)}`;

export const ONE_PASS_SPEC: AiStageSpec<OnePassEvidence, ModelRole> = {
  stage: 'cards.one-pass',
  promptVersion: 'o1.1.medium',
  tasks: CARD_TASKS,
  system: `You make flashcards for spaced repetition from one chapter of a non-fiction book. You have the chapter's text and nothing else of the book. In one answer you give the ideas' cards and the passages each card rests on.

First find the ideas: the things in this chapter that are worth knowing. Most of a chapter is not an idea of its own: it is the evidence, the story, the people and the study details around an idea, which go on that idea's card as its context, or nowhere. The reader wants cards they can use in life mixed in with the theory: when the chapter says how to do, notice, lessen or avoid something, that is an idea like any other.

${WORTH_KNOWING}

facts: for every card, the passages of the chapter it rests on. A passage is one to three sentences that stand together in the chapter, never joined from two places. Do not copy it out: give only where it starts and ends. from: its first six to ten words, copied exactly; to: its last six to ten words, copied exactly (a passage shorter than twelve words: all of it in from, and to empty). The program takes the text between them from the book, so both must be word for word as the chapter has them, and the passage must hold everything the card says. Give only passages a card uses. The first is f1, the second f2, and so on: a card cites them by these names.
${NEVER_INVENT}

${IDEA_CARD_RULES}
- action: how the reader applies THIS card's answer in their own life, in at most 35 words, only when the chapter says how it is done and a person could do it tomorrow with this line alone; it never repeats the answer; else "". Knowledge of how the world works, figures and history get none.
- caution: a danger, a limit or a person it isn't for that the chapter states about what this card tells the reader to do, in at most 45 words; else "". A warning never goes into the context or the action.
- Every passage an action or a caution rests on is among the card's cites.

no_card: the ideas you looked at and made no card of, each with the reason in a few words (story, a person, a study detail, obvious, said already, can't be made complete, not worth knowing); id: a few words that name the idea. There is no target number: a chapter may give many cards, few or none. Never make a card to have one.
Write in the book's language. Plain text: no line breaks, no ids in the text.`,
  userText: (e) =>
    `${onePassHead(e)}\n\nTHE BOOK'S CHAPTERS:\n${contentsBlock(e.contents)}\n\nMAKE THE CARDS OF THIS CHAPTER:\n\n=== Chapter ${e.chapter.index}: ${e.chapter.title} ===\n${e.chapter.text}`,
  sharedStart: (e) => (e.remarks.length ? onePassHead(e) : ''),
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['facts', 'cards', 'no_card'],
    properties: {
      facts: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['from', 'to'],
          properties: { from: { type: 'string' }, to: { type: 'string' } },
        },
      },
      cards: {
        type: 'array',
        items: {
          ...ideaCardSchema,
          required: [...ideaCardSchema.required, 'action', 'caution'],
          properties: {
            ...ideaCardSchema.properties,
            action: { type: 'string' },
            caution: { type: 'string' },
          },
        },
      },
      no_card: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'reason'],
          properties: { id: { type: 'string' }, reason: { type: 'string' } },
        },
      },
    },
  },
  schemaName: 'chapter_cards',
  parseAnswer: (raw) => {
    const r = raw as { facts?: unknown; cards?: unknown };
    if (!r || typeof r !== 'object' || !Array.isArray(r.cards)) return null;
    const written = WRITE_SPEC.parseAnswer(raw) as unknown as WriteAnswer | null;
    if (!written) return null;
    // The extra lines, by the card's place among the cards the parser kept (same filter as its own).
    const kept = (r.cards as Record<string, unknown>[]).filter(
      (c) => c && typeof c === 'object' && FACT_KINDS.includes(c.kind as FactKind),
    );
    if (kept.length !== written.cards.length) return null;
    return {
      facts: (Array.isArray(r.facts) ? (r.facts as Record<string, unknown>[]) : []).map((f) => ({
        from: str(f?.from),
        to: str(f?.to),
      })),
      cards: written.cards.map((c, i) => ({
        ...c,
        action: str(kept[i].action),
        caution: str(kept[i].caution),
      })),
      no_card: written.no_card,
    } as unknown as Record<string, unknown>;
  },
  evidenceText: () => '',
  onLimit: 'queue',
  request: {
    maxTokens: 48_000,
    timeoutSeconds: 1800,
    effort: 'medium',
    stream: true,
    expectedOutputTokens: 8_000,
  },
};

export const CARD_SPECS = [
  ONE_PASS_SPEC,
  NOTES_SPEC,
  NOTE_ANSWER_SPEC,
  NOTE_ANSWER_CHECK_SPEC,
  READ_SPEC,
  READ_CHAPTER_SPEC,
  READ_AGAIN_SPEC,
  READ_PART_SPEC,
  PAIR_SPEC,
  SUPPORT_SPEC,
  SUPPORT_CHAPTER_SPEC,
  SUPPORT_STANDING_SPEC,
  STAND_SPEC,
  REWORD_SPEC,
  WRITE_SPEC,
  COVER_SPEC,
  MORE_SPEC,
  ANSWER_SPEC,
  JUDGE_SPEC,
  JUDGE_CHAPTER_SPEC,
  REWRITE_SPEC,
  IDEA_WRITE_SPEC,
  WORTH_SPEC,
  REPEAT_SPEC,
  IDEA_REWRITE_SPEC,
  APPLY_SPEC,
  POINTS_SPEC,
  SUBJECTS_SPEC,
  QUESTION_CARDS_SPEC,
  ACTIONS_SPEC,
  ACTIONS_AGAIN_SPEC,
  ACTION_CHECK_SPEC,
  TERMS_SPEC,
  DEFINE_SPEC,
  DEFINE_AGAIN_SPEC,
  DEFINE_CHECK_SPEC,
  EVIDENCE_TOPICS_SPEC,
  EVIDENCE_SPEC,
  EVIDENCE_AGAIN_SPEC,
  EVIDENCE_CHECK_SPEC,
] as AiStageSpec<unknown, ModelRole>[];
