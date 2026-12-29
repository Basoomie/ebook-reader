/**
 * Anki cards from a book: one setup on one book, step by step, through the shared AI layer's
 * queue. Built like the summaries' engine and on its `ask` (every question's evidence is stored,
 * asking again with the same evidence is answered from the store, so a stopped run that starts
 * again asks nothing twice), with the cards' own steps:
 *
 *   read (each reader, the book in windows of chapters, then each chapter a second time for what
 *   the list misses) → the quote check → cross-check (pairs,
 *   then every fact against the book; refused facts are worded again and checked again) → write
 *   (facts into cards) → the code checks → a second reader answers each question from the passages
 *   alone → the judge (and the whole chapter for cards the passages didn't show whole) → refused
 *   cards are written again and checked again.
 *
 * Test-only for now (docs/design/anki-cards.md "The measuring step").
 */
import type { PlacedPage } from './printed-pages';
import type { StoredAnswer } from '../ai/types';
import type { BookScript } from '../audio/book-script';
import { evidenceForm } from '../ai/evidence-check';
import { ask, Refused, Unusable, type Asked, type EngineDeps } from '../summaries/engine';
import { modelOfRole, type ModelRole } from '../summaries/specs';
import { CardBook, chapterWindows } from './book';
import {
  addSecondLook,
  answerParts,
  checkRead,
  checkWritten,
  cleanPairs,
  coverParts,
  moreParts,
  readPartEvidence,
  standParts,
  crossChecked,
  decideCards,
  DEFAULT_CARD_OPTIONS,
  judgeChapterParts,
  inBookOrder,
  judgeParts,
  namesOf,
  needsChapter,
  pairEvidence,
  readAgainEvidence,
  readChapterEvidence,
  readEvidence,
  rewordedFacts,
  rewordParts,
  rewriteParts,
  supportChapterParts,
  secondWordings,
  supportParts,
  withShownQuotes,
  writeEvidence,
  writeGroups,
  type BookMeta,
  type CardOptions,
  type Decided,
  type OtherAnswers,
  type ReadCheck,
  type RefusedCard,
  cardId,
} from './pipeline';
import {
  cleanTerms,
  checkDefined,
  BOOK_SOURCE,
  bookLines,
  bookSentence,
  bookSource,
  defineEvidence,
  type OpenTerm,
  type SourcePage,
  sourcePages,
  sourcesFor,
  sameTerm,
  taughtTerm,
  termCard,
  termsLine,
  titleNote,
  withPages,
  type TermLookup,
} from './terms';
import { askAll, type Progress } from './ask-all';
import {
  asFinished,
  checkActions,
  droppedCards,
  openFacts,
  openQuestions,
  withActions,
  lineKey,
  type ActionReport,
} from './follow-up';
import { planWorth, repeatPairs, settleMended, type WorthPlan } from './worth';
import {
  checkLines,
  cleanTopics,
  evidenceOf,
  evidenceFaults,
  topicPages,
  withEvidence,
  type CheckedLine,
  type EvidenceLookup,
  type EvidencePage,
} from './evidence';
import {
  EVIDENCE_AGAIN_SPEC,
  EVIDENCE_CHECK_SPEC,
  EVIDENCE_SPEC,
  EVIDENCE_TOPICS_SPEC,
  type EvidenceEvidence,
  type EvidenceLine,
  type EvidenceVerdict,
  type FoundTopic,
  REPEAT_SPEC,
  type RepeatVerdict,
  ACTION_CHECK_SPEC,
  ACTIONS_AGAIN_SPEC,
  ACTIONS_SPEC,
  type ActionsEvidence,
  NOTES_SPEC,
  NOTE_ANSWER_SPEC,
  NOTE_ANSWER_CHECK_SPEC,
  type NoteAnswer,
  type NoteAsk,
  APPLY_SPEC,
  POINTS_SPEC,
  QUESTION_CARDS_SPEC,
  SUBJECTS_SPEC,
  type ActionLine,
  type ActionVerdict,
  type OpenQuestion,
  type SubjectsAnswer,
  DEFINE_CHECK_SPEC,
  DEFINE_AGAIN_SPEC,
  DEFINE_SPEC,
  IDEA_REWRITE_SPEC,
  TERMS_SPEC,
  type DefineAnswer,
  type DefineEvidence,
  type DefineCheckEvidence,
  type DefineVerdict,
  type FoundTerm,
  ANSWER_SPEC,
  COVER_SPEC,
  MORE_SPEC,
  READ_PART_SPEC,
  STAND_SPEC,
  SUPPORT_STANDING_SPEC,
  type CoverAnswer,
  type StandVerdict,
  JUDGE_CHAPTER_SPEC,
  JUDGE_SPEC,
  PAIR_SPEC,
  READ_AGAIN_SPEC,
  READ_CHAPTER_SPEC,
  READ_SPEC,
  REWORD_SPEC,
  REWRITE_SPEC,
  SUPPORT_CHAPTER_SPEC,
  SUPPORT_SPEC,
  WRITE_SPEC,
  IDEA_WRITE_SPEC,
  ONE_PASS_SPEC,
  type OnePassAnswer,
  WORTH_SPEC,
  type WorthCard,
  type WorthEvidence,
  type WorthVerdict,
  type AnswerStatus,
  type JudgeVerdict,
  type NoItems,
  type RawFact,
  type ReadAnswer,
  type RewordAnswer,
  type RewriteAnswer,
  type Verdict,
  type WriteAnswer,
} from './specs';
import type { Card, CardSuggestion, Fact, LeftOut, CardTerm } from './types';

/** The setups of the measuring step: the summaries' three, and the best model per job ("best"). */
export type CardSetup = 'two' | 'mixed' | 'opus' | 'best' | 'ideas' | 'mix' | 'one';
export interface CardSetupConf {
  label: string;
  /** Who reads the book into facts (one or two). */
  read: ModelRole[];
  /** Who checks a single reader's facts against the book (that reader when not given). */
  factChecker?: ModelRole;
  /** Who checks every checked fact a second time against its whole chapter (none when not given). */
  standing?: ModelRole;
  /** Who looks for what a fact says that no card asks (none when not given). */
  cover?: ModelRole;
  /** Characters per reading request, when not the options' (1 = every chapter alone). */
  windowChars?: number;
  /** Who pairs the two readers' facts (null with one reader). */
  pairer: ModelRole | null;
  writer: ModelRole;
  /** Who answers the cards' questions from the passages and judges the cards. */
  checker: ModelRole;
  /** Ideas first: the writer picks what is worth knowing and writes one card per idea. */
  ideas?: boolean;
  /** Who reads each finished card alone and decides whether it is worth studying (none when not given). */
  worth?: ModelRole;
  /**
   * Who adds what follows a chapter's ideas: the points no card teaches, the questions the cards
   * raise (looked for in the whole book) and the actions (none when not given).
   */
  apply?: ModelRole;
  /** Who looks through the whole book for what the cards leave open (`apply` when not given). */
  search?: ModelRole;
  /** Who finds the terms and words their meanings from an article, and who checks those. */
  terms?: { definer: ModelRole; checker: ModelRole };
  /** Who looks for evidence outside the book and words it, and who checks that. */
  evidence?: { writer: ModelRole; checker: ModelRole };
  /** One request per chapter reads it and writes its cards (`runOnePass`); the fact checker checks them. */
  onePass?: boolean;
}
export const CARD_SETUPS: Record<CardSetup, CardSetupConf> = {
  // The price target of 2026-12-28: one request per chapter by the writer, every passage and every
  // finished card checked against the book by the cheap checker, terms and evidence as in "ideas".
  // Not yet measured.
  one: {
    label:
      'Opus 5.5 reads each chapter and writes its cards in one request; GPT-6 Luna checks every passage and every card against the book; Opus 5.5 words the terms from a dictionary or Wikipedia; GPT-6.1 Sol checks the terms',
    read: ['opus'],
    factChecker: 'gpt-6-luna',
    pairer: null,
    writer: 'opus',
    checker: 'gpt-6-luna',
    ideas: true,
    onePass: true,
    terms: { definer: 'opus', checker: 'sol' },
    evidence: { writer: 'opus', checker: 'sol' },
  },
  two: {
    label: 'Sonnet 5.5 + GPT-6.1 Sol read; Sonnet writes; Sol checks the cards',
    read: ['sonnet', 'sol'],
    pairer: 'sonnet',
    writer: 'sonnet',
    checker: 'sol',
  },
  mixed: {
    label: 'Sonnet 5.5 + GPT-6.1 Sol read; Opus 5.5 writes; Sol checks the cards',
    read: ['sonnet', 'sol'],
    pairer: 'sonnet',
    writer: 'opus',
    checker: 'sol',
  },
  opus: {
    label: 'Opus 5.5 alone',
    read: ['opus'],
    pairer: null,
    writer: 'opus',
    checker: 'opus',
  },
  // The best of the comparisons of 2026-12-23, each in its job, as measured: chapters read alone.
  best: {
    label:
      'Opus 5.5 reads and rewords; GPT-6 Luna checks the facts; GPT-6.1 Terra writes; Opus 5.5 checks the cards',
    read: ['opus'],
    factChecker: 'gpt-6-luna',
    standing: 'opus',
    cover: 'gpt-6-luna',
    windowChars: 1,
    pairer: null,
    writer: 'gpt-6.1-terra',
    checker: 'opus',
  },
  // The user's card rules of 2026-12-24: the facts and their checks as in "best"; then one card per
  // thing worth knowing, with its context and terms, and a check of each finished card alone.
  ideas: {
    label:
      'Opus 5.5 reads and rewords; GPT-6 Luna checks the facts; Opus 5.5 picks the ideas, writes one card each, checks the cards and whether each is worth knowing, mends those with a fault, and words the terms from a dictionary or Wikipedia; GPT-6.1 Sol checks the terms',
    read: ['opus'],
    factChecker: 'gpt-6-luna',
    standing: 'opus',
    windowChars: 1,
    pairer: null,
    writer: 'opus',
    checker: 'opus',
    ideas: true,
    worth: 'opus',
    apply: 'opus',
    terms: { definer: 'opus', checker: 'sol' },
    evidence: { writer: 'opus', checker: 'sol' },
  },
  // "ideas" with, per job, a model that was no worse than Opus 5.6 in the comparison of 2026-12-26
  // (docs/design/anki-cards.md "Result of the comparison"): the whole-book search, the second
  // fact check and the meanings; Opus 5.6 where no cheaper model met the bar. Not yet measured
  // as a whole.
  mix: {
    label:
      'Opus 5.6 reads, picks the ideas, writes, checks the cards and their worth; GPT-6 Luna checks the facts, Sonnet 5.6 a second time; Sonnet 5.6 searches the whole book; Terra words the meanings, GPT-6.1 Sol checks them',
    read: ['claude-opus-5-6'],
    factChecker: 'gpt-6-luna',
    // Not Terra: it refused 2 of 77 right facts where Sonnet 5.6 refused none (no measure, cost
    // included, decides alone: the user, 2026-12-27).
    standing: 'claude-sonnet-5-6',
    windowChars: 1,
    pairer: null,
    writer: 'claude-opus-5-6',
    checker: 'claude-opus-5-6',
    ideas: true,
    worth: 'claude-opus-5-6',
    apply: 'claude-opus-5-6',
    search: 'claude-sonnet-5-6',
    terms: { definer: 'gpt-6.1-terra', checker: 'sol' },
    evidence: { writer: 'claude-opus-5-6', checker: 'sol' },
  },
};

export interface CardBookInput extends BookMeta {
  /** The book's key in the questions' keys (stable per book file). */
  key: string;
  lang: string;
  /** The reader's script, read with CARD_SCRIPT_MAX_SENTENCE. */
  script: BookScript;
  /** The file's own page marks placed in the whole book's text (`placePages`); none: counted pages. */
  printedPages?: PlacedPage[];
}

export interface CardRunReport {
  setup: string;
  options: CardOptions;
  chapters: number;
  characters: number;
  windows: number;
  /** Per reader: what it gave and what the quote check left. */
  read: Record<
    string,
    {
      model: string;
      extracted: number;
      quoteNotFound: number;
      facts: number;
      missedChapters: number[];
      /** Reading requests with no usable answer (cut off at the length limit, …): their chapters were asked alone. */
      windowsUnusable: number;
      /** Facts the second look added. */
      secondLook: number;
      nothing: number[];
      notContent: number[];
    }
  >;
  cross: {
    confirmed: number;
    confirmedFirst: number;
    confirmedSecond: number;
    confirmedOut: number;
    checked: number;
    supported: number;
    partly: number;
    notSupported: number;
    noVerdict: number;
    facts: number;
  };
  /** Refused facts worded again: how many, the new statements checked, those supported, and the facts saved by one. */
  reworded: { refused: number; statements: number; supported: number; saved: number };
  /** The second check: facts checked, found off, the new statements, those kept, and the facts saved by one. */
  /** unnamed: facts where the chapter's clause names nobody and more than one was just named (counted, not refused for it). */
  standing: {
    checked: number;
    off: number;
    statements: number;
    kept: number;
    saved: number;
    unnamed: number;
  };
  /** The cover check: facts looked at, those with something no card asks, and the cards added. */
  cover: { facts: number; missing: number; cards: number };
  /**
   * The worth check: cards read alone, those removed, repeats among them, contexts taken off, the
   * cards with a fault that can be mended and those mended.
   */
  worth: {
    judged: number;
    removed: number;
    noVerdict: number;
    repeats: number;
    /** Cards called repeats that a second look kept. */
    notRepeats: number;
    cleared: number;
    faulted: number;
    mended: number;
  };
  /**
   * What follows the ideas: central facts no card rested on and the cards written for them;
   * questions the cards raise, those no card answers and the cards written for them; those kept.
   */
  more: {
    open: number;
    points: number;
    questions: number;
    unanswered: string[];
    answers: number;
    kept: number;
  };
  actions: ActionReport;
  /** Facts found for those questions in the whole book: given, with a quote from the book, kept by the checks. */
  apply: { given: number; quoted: number; kept: number };
  /** Terms on the cards: listed, already asked by a card, explained, own cards made, left without a meaning. */
  terms: {
    listed: number;
    taught: number;
    explained: number;
    /** Terms an article explains that has a card already, under another word. */
    same: number;
    cards: number;
    missing: string[];
    /** Words not explained because most people know them, with how many of 100. */
    common: string[];
  };
  /** A rerun with the reader's notes: what each note asked for, and whether it was done. */
  notes?: {
    id: string;
    front: string;
    kind: string;
    term: string;
    what: string;
    done: boolean;
    why: string;
  }[];
  /** Evidence lines: topics looked up, those with a source, lines given, in their source, right; cards with one. */
  evidence: {
    topics: number;
    sourced: number;
    given: number;
    quoted: number;
    right: number;
    cards: number;
  };
  written: {
    /** Writing requests, and those with no usable answer (asked again as two halves). */
    requests: number;
    unusable: number;
    cards: number;
    noCard: number;
    unusedFacts: number;
    passedCode: number;
    /** Example lines not in the book's own words: the card is kept without the line. */
    examplesCleared: number;
  };
  checked: {
    answered: number;
    judged: number;
    rechecked: number;
    recheckedKept: number;
    /** Cards kept without their extra lines, which said more than the book (first check only). */
    extrasCleared: number;
  };
  /** Refused cards written again: how many, the new cards checked, those kept, and the cards saved by one. */
  rewritten: { refused: number; cards: number; kept: number; saved: number };
  kept: number;
  /** Kept cards whose quote is the passage the judge found the answer in. */
  quotesShown: number;
  leftOut: number;
  refusals: { stage: string; model: string }[];
}

export interface CardRun {
  /** The checked facts the cards were written from (the stored base of later steps). */
  facts: Fact[];
  cards: Card[];
  /**
   * The cards the reader removed, as they were: they stay with the run so that a later run still
   * reads the notes on them (the user, 2026-12-25).
   */
  removed?: Card[];
  leftOut: LeftOut[];
  /** Every refused fact and new wording, with what the check said of it. */
  rewordings: Rewording[];
  /** Every refused card, and what it became. */
  rewrites: Rewrite[];
  report: CardRunReport;
  asked: Asked[];
}

/** One wording a check refused, and what it became in the next round (nothing = no statement). */
export interface Rewording {
  id: string;
  round: number;
  text: string;
  off: string;
  became: { id: string; text: string; supported: boolean }[];
}

/** One card the check refused, and the cards written for it in the next round. */
export interface Rewrite {
  id: string;
  round: number;
  front: string;
  back: string;
  off: string;
  became: { id: string; front: string; back: string; kept: boolean; why: string }[];
}

function usable(a: StoredAnswer, stage: string): Record<string, unknown> {
  if (a.state === 'blocked') throw new Refused(stage, a.model);
  if (a.state !== 'answered' || !a.answer) throw new Unusable(stage, a.model, a.state);
  return a.answer;
}

/**
 * One reader: the windows, the chapters it left out, the quote check. A window with no usable
 * answer (a long one can be cut off at the model's length limit) is not the end: its chapters are
 * asked alone, like the chapters an answer left out. A chapter with no answer even alone stops the
 * run: cards are never made from a book a reader has only partly read.
 */
export async function readBook(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  windows: number[][],
  role: ModelRole,
  o: CardOptions,
  progress: Progress,
): Promise<ReadCheck & { windowsUnusable: number; secondLook: number }> {
  let done = 0;
  let windowsUnusable = 0;
  const step = `reading (${role})`;
  progress(step, 0, windows.length);
  const answers = await Promise.all(
    windows.map(async (w) => {
      const a = await ask(d, READ_SPEC, role, `${b.key}|w${w.join('-')}`, readEvidence(b, book, w));
      progress(step, ++done, windows.length);
      if (a.state === 'blocked') throw new Refused(READ_SPEC.stage, a.model);
      if (a.state !== 'answered' || !a.answer) {
        windowsUnusable++;
        return { chapters: [] } as ReadAnswer;
      }
      return a.answer as unknown as ReadAnswer;
    }),
  );
  const given = windows.flat();
  const model = modelOfRole(role);
  const first = checkRead(role, model, book, answers, new Map(), o.minQuoteForm, given);
  const follow = new Map<number, { none: NoItems; items: RawFact[] }>();
  let alone = 0;
  if (first.missedChapters.length)
    progress(`${step}, chapters alone`, 0, first.missedChapters.length);
  await Promise.all(
    first.missedChapters.map(async (ch) => {
      const a = await ask(
        d,
        READ_CHAPTER_SPEC,
        role,
        `${b.key}#${ch}`,
        readChapterEvidence(b, book, ch),
      );
      progress(`${step}, chapters alone`, ++alone, first.missedChapters.length);
      if (a.state === 'blocked') throw new Refused(READ_CHAPTER_SPEC.stage, a.model);
      if (a.state === 'answered' && a.answer)
        follow.set(ch, a.answer as unknown as { none: NoItems; items: RawFact[] });
    }),
  );
  const checked = checkRead(role, model, book, answers, follow, o.minQuoteForm, given);
  if (checked.unread.length)
    throw new Unusable(
      READ_CHAPTER_SPEC.stage,
      model,
      `chapters ${checked.unread.join(', ')} unread`,
    );
  if (!o.readAgain) return { ...checked, windowsUnusable, secondLook: 0 };

  // The second look, chapter by chapter: what the first list misses. One without an answer stops
  // the run, like an unread chapter.
  const chapters = given.filter((ch) => !checked.notContent.includes(ch));
  let looked = 0;
  progress(`${step}, second look`, 0, chapters.length);
  const more = await Promise.all(
    chapters.map(async (ch) => {
      // A long chapter is looked at part by part: read in one go, it is skimmed.
      const parts =
        o.readAgainChars > 0 ? readPartEvidence(b, book, ch, checked.facts, o.readAgainChars) : [];
      if (parts.length > 1) {
        const answers = await Promise.all(
          parts.map(async (e) => {
            const a = await ask(
              d,
              READ_PART_SPEC,
              role,
              `${b.key}#${ch}.p${e.part.n}of${e.part.of}`,
              e,
            );
            return usable(a, READ_PART_SPEC.stage) as unknown as { items: RawFact[] };
          }),
        );
        progress(`${step}, second look`, ++looked, chapters.length);
        const items = answers.flatMap((x) => x.items);
        const none: NoItems = items.length ? '' : 'nothing_worth_remembering';
        return { chapter: ch, none, items };
      }
      const a = await ask(
        d,
        READ_AGAIN_SPEC,
        role,
        `${b.key}#${ch}`,
        readAgainEvidence(b, book, ch, checked.facts),
      );
      progress(`${step}, second look`, ++looked, chapters.length);
      const { none, items } = usable(a, READ_AGAIN_SPEC.stage) as unknown as {
        none: NoItems;
        items: RawFact[];
      };
      return { chapter: ch, none, items };
    }),
  );
  const second = checkRead(
    role,
    model,
    book,
    [{ chapters: more }],
    new Map(),
    o.minQuoteForm,
    chapters,
  );
  const both = addSecondLook(checked, second);
  return { ...both, windowsUnusable, secondLook: both.facts.length - checked.facts.length };
}

/** The asked id an answer means: the id itself, or the only one it is the end of ("11:30" of "x:11:30"). */
export function askedId(id: string, asked: string[]): string | null {
  if (asked.includes(id)) return id;
  const ends = asked.filter((x) => x.endsWith(`:${id}`));
  return ends.length === 1 ? ends[0] : null;
}

/**
 * The support check of `facts` by `checker`: the passage, then the whole chapter for "partly".
 * Facts an answer leaves out are asked again once; one still without a verdict stops the run, so
 * none is lost unseen.
 */
export async function support(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  facts: Fact[],
  checker: ModelRole,
  label: string,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
  /** Filled with what the check found off, per fact not supported. */
  reasons: Map<string, string> = new Map(),
  /**
   * Whether a claim its passage doesn't support at all is also checked against the whole chapter
   * (a wording made from the chapter may say what stands pages away), not only one shown partly.
   */
  refusedToo = false,
): Promise<Map<string, Verdict>> {
  const out = new Map<string, Verdict>();
  const ids = facts.map((x) => x.id);
  // An id given twice in one answer names the wrong claim once: neither verdict counts, and both
  // claims are asked again like any left out.
  const verdictsOf = (a: Record<string, unknown>) => {
    const all = (
      a as { verdicts: { id: string; verdict: Verdict; differs: string }[] }
    ).verdicts.flatMap((v) => {
      const id = askedId(v.id, ids);
      return id ? [{ id, verdict: v.verdict, differs: v.differs }] : [];
    });
    return all.filter((v) => all.filter((x) => x.id === v.id).length === 1);
  };
  const check = (list: Fact[], again: string) =>
    askAll(
      d,
      SUPPORT_SPEC,
      checker,
      // In halves the second time: an answer can also be missing because it was cut off.
      supportParts(b, book, list, {
        ...o,
        perRequest: again ? Math.ceil(o.perRequest / 2) : o.perRequest,
      }).map((p) => ({
        ...p,
        key: `${b.key}|${label}|${p.key}${again}`,
      })),
      refusals,
      `checking facts${again ? ' again' : ''} (${checker})`,
      progress,
      (a) => {
        for (const v of verdictsOf(a)) {
          out.set(v.id, v.verdict);
          if (v.verdict !== 'supported') reasons.set(v.id, v.differs);
        }
      },
    );
  const refusedBefore = refusals.length;
  await check(facts, '');
  // A refused request has no verdicts either; it is reported as refused, not asked again.
  if (refusals.length === refusedBefore) {
    const open = () => facts.filter((x) => !out.has(x.id));
    if (open().length) await check(open(), '|again');
    if (refusals.length === refusedBefore && open().length)
      throw new Unusable(
        SUPPORT_SPEC.stage,
        modelOfRole(checker),
        `no verdict for ${open().length} facts`,
      );
  }
  const again = facts.filter(
    (x) => out.get(x.id) === 'partly' || (refusedToo && out.get(x.id) === 'not_supported'),
  );
  const asked = new Set(again.map((x) => x.id));
  await askAll(
    d,
    SUPPORT_CHAPTER_SPEC,
    checker,
    supportChapterParts(b, book, again).map((p) => ({
      ...p,
      key: `${b.key}|${label}|${p.key}`,
    })),
    refusals,
    `checking facts against their chapter (${checker})`,
    progress,
    (a) => {
      for (const v of verdictsOf(a)) {
        if (!asked.has(v.id)) continue;
        if (v.verdict === 'supported') {
          out.set(v.id, 'supported');
          reasons.delete(v.id);
        } else if (v.differs) reasons.set(v.id, v.differs);
      }
    },
  );
  return out;
}

/**
 * Refused facts, worded again by `reader` from their chapter and what the check found off, and
 * checked again by the same `checker`; what it refuses again goes round again (`rewordRounds`).
 * A new wording passes only the full check, and its quote must be in the book.
 */
export async function rewordRefused(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  refused: Fact[],
  reasons: Map<string, string>,
  reader: ModelRole,
  checker: ModelRole,
  label: string,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
): Promise<{ facts: Fact[]; rewordings: Rewording[]; saved: Set<string>; lost: Fact[] }> {
  const out = {
    facts: [] as Fact[],
    rewordings: [] as Rewording[],
    saved: new Set<string>(),
    /** Statements refused to the end, of facts another statement saved. */
    lost: [] as Fact[],
  };
  const origin = new Map(refused.map((x) => [x.id, x.id]));
  let open = refused;
  let off = reasons;
  for (let round = 1; round <= o.rewordRounds && open.length; round++) {
    const ids = open.map((x) => x.id);
    const byId = new Map(open.map((x) => [x.id, x]));
    const became = new Map<string, Fact[]>();
    await askAll(
      d,
      REWORD_SPEC,
      reader,
      rewordParts(b, book, open, off, o).map((p) => ({
        ...p,
        key: `${b.key}|${label}|r${round}|${p.key}`,
      })),
      refusals,
      `wording refused facts again, round ${round} (${reader})`,
      progress,
      (a) => {
        for (const f of (a as unknown as RewordAnswer).facts) {
          const id = askedId(f.id, ids);
          if (id) became.set(id, rewordedFacts(book, byId.get(id)!, f.statements, o.minQuoteForm));
        }
      },
    );
    const next = [...became.values()].flat();
    const nextOff = new Map<string, string>();
    const verdicts = await support(
      d,
      b,
      book,
      next,
      checker,
      `${label}|r${round}`,
      o,
      refusals,
      progress,
      nextOff,
      true,
    );
    for (const x of open) {
      const list = became.get(x.id) ?? [];
      out.rewordings.push({
        id: x.id,
        round,
        text: x.text,
        off: off.get(x.id) ?? '',
        became: list.map((y) => ({
          id: y.id,
          text: y.text,
          supported: verdicts.get(y.id) === 'supported',
        })),
      });
      for (const y of list) {
        origin.set(y.id, origin.get(x.id)!);
        if (verdicts.get(y.id) !== 'supported') continue;
        out.facts.push(y);
        out.saved.add(origin.get(x.id)!);
      }
    }
    open = next.filter((y) => verdicts.has(y.id) && verdicts.get(y.id) !== 'supported');
    off = nextOff;
  }
  if (o.rewordRounds) out.lost = open.filter((x) => out.saved.has(origin.get(x.id)!));
  return out;
}

/**
 * The second check of checked facts by `role`, each against its whole chapter: whose statement it
 * is, whether the chapter stands by it, and whether the chapter makes its links. Gives what is off,
 * per fact found off. A fact without a verdict is asked again once; one still without stops the
 * run, so none passes unseen.
 */
export async function stand(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  facts: Fact[],
  role: ModelRole,
  label: string,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
  unnamed?: Set<string>,
): Promise<Map<string, string>> {
  const ids = facts.map((x) => x.id);
  const seen = new Map<string, StandVerdict>();
  const check = (list: Fact[], again: string) =>
    askAll(
      d,
      STAND_SPEC,
      role,
      standParts(b, book, list, o).map((p) => ({
        ...p,
        key: `${b.key}|${label}|${p.key}${again}`,
      })),
      refusals,
      `second check of the facts${again ? ' again' : ''} (${role})`,
      progress,
      (a) => {
        const all = (a as { verdicts: StandVerdict[] }).verdicts.flatMap((v) => {
          const id = askedId(v.id, ids);
          return id ? [{ ...v, id }] : [];
        });
        for (const v of all) if (all.filter((x) => x.id === v.id).length === 1) seen.set(v.id, v);
      },
    );
  const open = () => facts.filter((x) => !seen.has(x.id));
  if (facts.length) await check(facts, '');
  if (open().length) await check(open(), '|again');
  if (open().length)
    throw new Unusable(
      STAND_SPEC.stage,
      modelOfRole(role),
      `no verdict for ${open().length} facts`,
    );
  const off = new Map<string, string>();
  for (const v of seen.values()) {
    // The check copied the chapter's clause and found it names nobody where more than one fits:
    // that decides, whatever it then wrote under off.
    const open = v.whose.find((w) => w.open && !w.named);
    const why =
      v.off ||
      (open
        ? `It says "${open.says}" for "${open.thing}"; the chapter's words "${open.words}" don't say who or what, and it has just named: ${open.others.join('; ')}.`
        : '');
    if (why) off.set(v.id, v.later ? `${why} Elsewhere the chapter says: "${v.later}"` : why);
    if (v.whose.some((w) => !w.named && w.others.length > 1)) unnamed?.add(v.id);
  }
  return off;
}

/**
 * The second check and what follows from it: a fact found off is worded again by `reader` from
 * its whole chapter, and the new wording must pass both `checker` (against the whole chapter)
 * and the second check; else the fact is left out.
 */
export async function checkStanding(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  facts: Fact[],
  reader: ModelRole,
  role: ModelRole,
  checker: ModelRole,
  label: string,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
): Promise<{
  facts: Fact[];
  rewordings: Rewording[];
  leftOut: LeftOut[];
  counts: CardRunReport['standing'];
}> {
  const unnamed = new Set<string>();
  const off = await stand(d, b, book, facts, role, label, o, refusals, progress, unnamed);
  const flagged = facts.filter((f) => off.has(f.id));
  const ids = flagged.map((x) => x.id);
  const byId = new Map(flagged.map((x) => [x.id, x]));
  const became = new Map<string, Fact[]>();
  await askAll(
    d,
    REWORD_SPEC,
    reader,
    rewordParts(b, book, flagged, off, o).map((p) => ({
      ...p,
      key: `${b.key}|${label}|st|${p.key}`,
    })),
    refusals,
    `wording facts again after the second check (${reader})`,
    progress,
    (a) => {
      for (const f of (a as unknown as RewordAnswer).facts) {
        const id = askedId(f.id, ids);
        if (id) became.set(id, rewordedFacts(book, byId.get(id)!, f.statements, o.minQuoteForm));
      }
    },
  );
  const next = [...became.values()].flat();
  const nextIds = next.map((x) => x.id);
  const supported = new Set<string>();
  await askAll(
    d,
    SUPPORT_STANDING_SPEC,
    checker,
    supportChapterParts(b, book, next).map((p) => ({
      ...p,
      key: `${b.key}|${label}|st|${p.key}`,
    })),
    refusals,
    `checking the new wordings against their chapter (${checker})`,
    progress,
    (a) => {
      const all = (a as { verdicts: { id: string; verdict: Verdict }[] }).verdicts.flatMap((v) => {
        const id = askedId(v.id, nextIds);
        return id ? [{ id, verdict: v.verdict }] : [];
      });
      for (const v of all)
        if (v.verdict === 'supported' && all.filter((x) => x.id === v.id).length === 1)
          supported.add(v.id);
    },
  );
  const passed = next.filter((y) => supported.has(y.id));
  const off2 = passed.length
    ? await stand(d, b, book, passed, role, `${label}|st`, o, refusals, progress)
    : new Map<string, string>();
  const good = new Set(passed.filter((y) => !off2.has(y.id)).map((y) => y.id));
  const saved = flagged.filter((x) => (became.get(x.id) ?? []).some((y) => good.has(y.id)));
  const savedIds = new Set(saved.map((x) => x.id));
  return {
    facts: inBookOrder([
      ...facts.filter((f) => !off.has(f.id)),
      ...next.filter((y) => good.has(y.id)),
    ]),
    rewordings: flagged.map((x) => ({
      id: x.id,
      round: 0,
      text: x.text,
      off: `second check: ${off.get(x.id)}`,
      became: (became.get(x.id) ?? []).map((y) => ({
        id: y.id,
        text: y.text,
        supported: good.has(y.id),
      })),
    })),
    leftOut: flagged
      .filter((x) => !savedIds.has(x.id))
      .map((x) => ({
        step: 'cross-check' as const,
        why: `the second check found it off, worded again too: ${off.get(x.id)}`,
        text: x.text,
        back: x.quote,
        chapter: x.chapter,
      })),
    counts: {
      checked: facts.length,
      off: flagged.length,
      statements: next.length,
      kept: good.size,
      saved: saved.length,
      unnamed: unnamed.size,
    },
  };
}

/**
 * The cover check: `checker` names what each fact says that none of its cards asks, and
 * `writer` writes cards for only that. The new cards go through the code checks, and then
 * through the card check like any other.
 */
export async function coverFacts(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  cards: Card[],
  facts: Fact[],
  checker: ModelRole,
  writer: ModelRole,
  label: string,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
): Promise<{
  cards: Card[];
  leftOut: LeftOut[];
  missing: Record<string, string[]>;
  counts: CardRunReport['cover'];
}> {
  const ids = facts.map((f) => f.id);
  const byId = new Map(facts.map((f) => [f.id, f]));
  const missing = new Map<string, string[]>();
  const parts = coverParts(b.title, cards, facts, o);
  await askAll(
    d,
    COVER_SPEC,
    checker,
    parts.map((p) => ({ ...p, key: `${b.key}|${label}|${p.key}` })),
    refusals,
    `looking for what no card asks (${checker})`,
    progress,
    (a) => {
      for (const f of (a as unknown as CoverAnswer).facts) {
        const id = askedId(f.id, ids);
        if (id && f.missing.length) missing.set(id, f.missing);
      }
    },
  );
  const have = new Set(cards.map((c) => c.id));
  const out = { cards: [] as Card[], leftOut: [] as LeftOut[] };
  await askAll(
    d,
    MORE_SPEC,
    writer,
    moreParts(b, missing, cards, facts, o).map((p) => ({
      ...p,
      key: `${b.key}|${label}|${p.key}`,
    })),
    refusals,
    `writing cards for what no card asks (${writer})`,
    progress,
    (a) => {
      for (const x of (a as unknown as RewriteAnswer).cards) {
        const id = askedId(x.id, ids);
        if (!id || !missing.has(id)) continue;
        const f = byId.get(id)!;
        const code = checkWritten(
          [{ cards: x.cards.map((c) => ({ ...c, cites: [f.id], quote_from: f.id })), no_card: [] }],
          [f],
          book,
          b,
          o,
        );
        out.leftOut.push(...code.leftOut);
        for (const c of code.cards) {
          if (have.has(c.id)) continue;
          have.add(c.id);
          out.cards.push(c);
        }
      }
    },
  );
  return {
    ...out,
    missing: Object.fromEntries(missing),
    counts: {
      facts: parts.reduce((n, p) => n + p.evidence.facts.length, 0),
      missing: missing.size,
      cards: out.cards.length,
    },
  };
}

/** What an ideas-first writer gets: the facts, who the people in them are, the reader's remarks. */
const ideaEvidence = (b: CardBookInput, book: CardBook, facts: Fact[], o: CardOptions) => ({
  ...writeEvidence(b, book, facts),
  names: namesOf(b, book, facts),
  remarks: o.remarks,
});

/** The facts by chapter. */
function ideaParts(facts: Fact[]): Fact[][] {
  const chapters = [...new Set(facts.map((f) => f.chapter))];
  return chapters.map((c) => facts.filter((f) => f.chapter === c));
}

/**
 * Facts into cards, before the code checks: requests of at most `factsPerWrite` facts. An answer
 * that can't be used (cut off at the length limit, …) is asked again as two halves; one fact or
 * topic alone with no answer stops the run.
 */
export async function writeFacts(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  facts: Fact[],
  writer: ModelRole,
  label: string,
  o: CardOptions,
  progress: Progress,
): Promise<{ answers: WriteAnswer[]; requests: number; unusable: number }> {
  // Ideas first: a chapter's facts stay together, so an idea meets its evidence and is carded once.
  const parts = o.ideas ? ideaParts(facts) : writeGroups(facts, o.factsPerWrite);
  const out = { answers: [] as WriteAnswer[], requests: 0, unusable: 0 };
  let done = 0;
  const write = async (part: Fact[], key: string): Promise<WriteAnswer[]> => {
    out.requests++;
    const a = o.ideas
      ? await ask(d, IDEA_WRITE_SPEC, writer, `${b.key}|${label}|${key}`, {
          ...ideaEvidence(b, book, part, o),
        })
      : await ask(d, WRITE_SPEC, writer, `${b.key}|${label}|${key}`, writeEvidence(b, book, part));
    if (a.state !== 'blocked' && (a.state !== 'answered' || !a.answer)) {
      const halves = writeGroups(part, Math.ceil(part.length / 2));
      if (halves.length > 1) {
        out.unusable++;
        return (await Promise.all(halves.map((h, k) => write(h, `${key}.${k}`)))).flat();
      }
    }
    return [usable(a, WRITE_SPEC.stage) as unknown as WriteAnswer];
  };
  if (parts.length) progress(`writing cards (${writer})`, 0, parts.length);
  const written = await Promise.all(
    parts.map(async (p, n) => {
      const answers = await write(p, `f${o.factsPerWrite}.${n}`);
      progress(`writing cards (${writer})`, ++done, parts.length);
      return answers;
    }),
  );
  out.answers = written.flat();
  return out;
}

/**
 * The cards' checks by `checker`: it answers each question from the passages alone, judges each
 * card, and judges again against the chapter the cards their passages don't show whole.
 */
export async function checkCards(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  cards: Card[],
  facts: Fact[],
  checker: ModelRole,
  label: string,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
  mendExtras = false,
): Promise<{
  decided: Decided;
  other: OtherAnswers;
  verdicts: Map<string, JudgeVerdict>;
  chapterVerdicts: Map<string, JudgeVerdict>;
}> {
  const other: OtherAnswers = new Map();
  await askAll(
    d,
    ANSWER_SPEC,
    checker,
    answerParts(b.title, book, cards, facts, o).map((p) => ({
      ...p,
      key: `${b.key}|${label}|${p.key}`,
    })),
    refusals,
    `answering the questions from the book alone (${checker})`,
    progress,
    (a) => {
      for (const x of (a as { answers: { id: string; status: AnswerStatus; answer: string }[] })
        .answers)
        other.set(x.id, { status: x.status, answer: x.answer });
    },
  );
  const verdicts = new Map<string, JudgeVerdict>();
  await askAll(
    d,
    JUDGE_SPEC,
    checker,
    judgeParts(b.title, book, cards, facts, other, o).map((p) => ({
      ...p,
      key: `${b.key}|${label}|${p.key}`,
    })),
    refusals,
    `checking the cards (${checker})`,
    progress,
    (a) => {
      for (const v of (a as { verdicts: JudgeVerdict[] }).verdicts) verdicts.set(v.id, v);
    },
  );
  const again = cards.filter((c) => needsChapter(verdicts.get(c.id), other.get(c.id)?.status));
  const chapterVerdicts = new Map<string, JudgeVerdict>();
  await askAll(
    d,
    JUDGE_CHAPTER_SPEC,
    checker,
    judgeChapterParts(b.title, book, again, other, facts).map((p) => ({
      ...p,
      key: `${b.key}|${label}|${p.key}`,
    })),
    refusals,
    `checking cards against their chapter (${checker})`,
    progress,
    (a) => {
      for (const v of (a as { verdicts: JudgeVerdict[] }).verdicts) chapterVerdicts.set(v.id, v);
    },
  );
  return {
    decided: decideCards(cards, other, verdicts, chapterVerdicts, mendExtras),
    other,
    verdicts,
    chapterVerdicts,
  };
}

/**
 * Refused cards, written again by `writer` from their facts and what the check found off. A new
 * card goes through the code checks and the whole card check like any other; what is refused again
 * goes round again (`rewriteRounds`).
 */
export async function rewriteRefused(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  refused: RefusedCard[],
  /** Cards already kept: a new card that is one of them is not needed. */
  kept: Card[],
  facts: Fact[],
  writer: ModelRole,
  checker: ModelRole,
  label: string,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
): Promise<{
  cards: Card[];
  rewrites: Rewrite[];
  saved: Set<string>;
  /** New cards refused to the end, of cards another new card saved. */
  lost: RefusedCard[];
  verdicts: Map<string, JudgeVerdict>;
}> {
  const out = {
    cards: [] as Card[],
    rewrites: [] as Rewrite[],
    saved: new Set<string>(),
    lost: [] as RefusedCard[],
    verdicts: new Map<string, JudgeVerdict>(),
  };
  const have = new Set(kept.map((c) => c.id));
  const origin = new Map(refused.map((x) => [x.card.id, x.card.id]));
  let open = refused;
  for (let round = 1; round <= o.rewriteRounds && open.length; round++) {
    const became = new Map<
      string,
      { card: Card | null; front: string; back: string; why: string }[]
    >();
    const next: Card[] = [];
    await askAll(
      d,
      o.ideas ? IDEA_REWRITE_SPEC : REWRITE_SPEC,
      writer,
      rewriteParts(b, book, open, facts, o, [...kept, ...out.cards]).map((p) => ({
        ...p,
        key: `${b.key}|${label}|r${round}|${p.key}`,
      })),
      refusals,
      `writing refused cards again, round ${round} (${writer})`,
      progress,
      (a) => {
        for (const x of (a as unknown as RewriteAnswer).cards) {
          const from = open.find((y) => y.card.id === x.id);
          if (!from || became.has(x.id)) continue;
          const most = from.ideas ?? 1;
          if (o.ideas && x.cards.length > most) {
            // Taken apart: the card it was is better than its pieces.
            became.set(x.id, [
              {
                card: null,
                front: '',
                back: '',
                why: `written as ${x.cards.length} cards where ${most} was asked for`,
              },
            ]);
            continue;
          }
          const own = facts.filter((f) => from.card.cites.includes(f.id));
          const code = checkWritten([{ cards: x.cards, no_card: [] }], own, book, b, o);
          became.set(x.id, [
            ...code.leftOut.map((l) => ({
              card: null,
              front: l.text,
              back: l.back ?? '',
              why: l.why,
            })),
            ...code.cards.map((card) => ({ card, front: card.front, back: card.back, why: '' })),
          ]);
          for (const c of code.cards) {
            if (have.has(c.id)) continue;
            have.add(c.id);
            origin.set(c.id, origin.get(x.id)!);
            next.push(c);
          }
        }
      },
    );
    const checked = await checkCards(
      d,
      b,
      book,
      // The measuring step can stop before the card check: the new cards are only written.
      o.until === 'cards' ? [] : next,
      facts,
      checker,
      `${label}|r${round}`,
      o,
      refusals,
      progress,
    );
    for (const c of next) {
      const v = checked.chapterVerdicts.get(c.id) ?? checked.verdicts.get(c.id);
      if (v) out.verdicts.set(c.id, v);
    }
    for (const c of checked.decided.kept) {
      out.cards.push(c);
      out.saved.add(origin.get(c.id)!);
    }
    const why = new Map(checked.decided.refused.map((x) => [x.card.id, x.off]));
    const good = new Set(checked.decided.kept.map((c) => c.id));
    for (const x of open)
      out.rewrites.push({
        id: x.card.id,
        round,
        front: x.card.front,
        back: x.card.back,
        off: x.off,
        became: (became.get(x.card.id) ?? []).map((y) => ({
          id: y.card?.id ?? '',
          front: y.front,
          back: y.back,
          kept: !!y.card && good.has(y.card.id),
          why: y.card ? (why.get(y.card.id) ?? '') : y.why,
        })),
      });
    open = checked.decided.refused;
  }
  for (const x of refused)
    if (x.fallback && !out.saved.has(x.card.id)) {
      out.cards.push(x.fallback);
      out.saved.add(x.card.id);
    }
  if (o.rewriteRounds) out.lost = open.filter((x) => out.saved.has(origin.get(x.card.id)!));
  return out;
}

/** The worth check: `role` reads each card alone, as the reader will, and says whether it is worth studying. */
export async function judgeWorth(
  d: EngineDeps,
  b: CardBookInput,
  cards: WorthCard[],
  role: ModelRole,
  label: string,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
  /** Cards that stay already, so a repeat of one is seen. */
  standing: WorthCard[] = [],
): Promise<Map<string, WorthVerdict>> {
  const out = new Map<string, WorthVerdict>();
  const ids = new Set(cards.map((c) => c.id));
  const brief = (c: WorthCard) => ({ id: c.id, front: c.front, back: c.back });
  const parts: {
    key: string;
    evidence: WorthEvidence;
  }[] = [];
  for (let i = 0; i < cards.length; i += o.perRequest) {
    const others = [...standing, ...cards.slice(0, i), ...cards.slice(i + o.perRequest)];
    parts.push({
      key: `${b.key}|${label}|worth${o.perRequest}.${i / o.perRequest}`,
      evidence: {
        title: b.title,
        author: b.author,
        cards: cards.slice(i, i + o.perRequest),
        ...(others.length ? { others: others.map(brief) } : {}),
        remarks: o.remarks,
      },
    });
  }
  const refusedBefore = refusals.length;
  await askAll(
    d,
    WORTH_SPEC,
    role,
    parts,
    refusals,
    `reading each card alone: is it worth knowing (${role})`,
    progress,
    (a) => {
      for (const v of (a as unknown as { verdicts: WorthVerdict[] }).verdicts)
        if (ids.has(v.id)) out.set(v.id, v);
    },
  );
  // An answer cut off for length (or left out) gives no verdicts and no refusal: those cards are
  // asked again in requests half the size, and a card with no verdict even alone stops the step.
  // Without this the group vanished from the result without a word (the comparison of 2026-12-26).
  const open = cards.filter((c) => !out.has(c.id));
  if (open.length && refusals.length === refusedBefore) {
    const size = Math.min(o.perRequest, cards.length);
    if (size <= 1)
      throw new Unusable(
        WORTH_SPEC.stage,
        modelOfRole(role),
        `no verdict for ${open.length} cards`,
      );
    const again = await judgeWorth(
      d,
      b,
      open,
      role,
      `${label}|half`,
      { ...o, perRequest: Math.ceil(size / 2) },
      refusals,
      progress,
      [...standing, ...cards.filter((c) => out.has(c.id))],
    );
    for (const [id, v] of again) out.set(id, v);
  }
  return out;
}

/**
 * The plan after the worth check, with a second look at every repeat before a card is dropped for
 * one: the pair side by side, and what a reader would lose with it.
 */
async function planWithRepeats(
  d: EngineDeps,
  b: CardBookInput,
  cards: Card[],
  verdicts: Map<string, WorthVerdict>,
  standing: Card[],
  role: ModelRole,
  label: string,
  refusals: CardRunReport['refusals'],
  progress: Progress,
): Promise<{ plan: WorthPlan; saved: number }> {
  const said = new Map(verdicts);
  const seen = new Set<string>();
  let saved = 0;
  // A card that stays after all can make its twin the repeat: that one is looked at too.
  for (let look = 1; ; look++) {
    const plan = planWorth(cards, said, standing);
    const pairs = repeatPairs(plan, cards, said, standing).filter((p) => !seen.has(p.id));
    if (!pairs.length) return { plan, saved };
    const ids = new Set(pairs.map((p) => p.id));
    for (const id of ids) seen.add(id);
    await askAll(
      d,
      REPEAT_SPEC,
      role,
      [
        {
          key: `${b.key}|${label}|repeats${look}`,
          evidence: {
            title: b.title,
            pairs: pairs.map((p) => ({
              id: p.id,
              card: asFinished([p.card])[0],
              other: asFinished([p.other])[0],
            })),
          },
        },
      ],
      refusals,
      `looking again at the cards said to repeat another (${role})`,
      progress,
      (a) => {
        for (const p of (a as unknown as { pairs: RepeatVerdict[] }).pairs)
          if (ids.has(p.id) && p.lost) {
            said.set(p.id, { ...said.get(p.id)!, same_as: '' });
            saved++;
          }
      },
    );
  }
}

const worthCard = (c: Card): WorthCard => ({
  id: c.id,
  front: c.front,
  back: c.back,
  explanation: c.explanation,
  example: c.example,
  context: c.context,
  terms: c.terms ?? '',
  action: c.action ?? '',
  references: c.references ?? '',
});

interface Judged {
  cards: Card[];
  leftOut: LeftOut[];
  rewrites: Rewrite[];
  /** The book check's verdicts on the cards written again. */
  verdicts: Map<string, JudgeVerdict>;
  repeats: Set<string>;
}

/**
 * The worth check with its mending: a card whose idea is worth knowing but which has a fault is
 * written again from its facts, checked against the book, and judged again, at most
 * `o.rewriteRounds` times.
 */
async function worthKnowing(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  cards: Card[],
  /** Cards that stay already. */
  standing: Card[],
  facts: Fact[],
  roles: { judge: ModelRole; writer: ModelRole; checker: ModelRole },
  label: string,
  o: CardOptions,
  counts: CardRunReport['worth'],
  refusals: CardRunReport['refusals'],
  progress: Progress,
  round = 1,
): Promise<Judged> {
  const at = `${label}${round === 1 ? '' : `|mended${round}`}`;
  const said = await judgeWorth(
    d,
    b,
    cards.map(worthCard),
    roles.judge,
    at,
    o,
    refusals,
    progress,
    standing.map(worthCard),
  );
  const { plan, saved } = await planWithRepeats(
    d,
    b,
    cards,
    said,
    standing,
    roles.judge,
    at,
    refusals,
    progress,
  );
  counts.notRepeats += saved;
  counts.judged += cards.length - plan.noVerdict;
  counts.noVerdict += plan.noVerdict;
  counts.repeats += plan.repeats.size;
  counts.cleared += plan.cleared;
  const out: Judged = {
    cards: [...plan.stay],
    leftOut: [...plan.out],
    rewrites: [],
    verdicts: new Map(),
    repeats: plan.repeats,
  };
  if (round === 1) counts.faulted += plan.mend.length;
  if (!plan.mend.length) return out;
  if (round > o.rewriteRounds) {
    out.cards.push(...plan.mend.filter((m) => m.worthy).map((m) => m.card));
    out.leftOut.push(...plan.mend.filter((m) => !m.worthy).map((m) => m.left));
    return out;
  }
  const stay = [...standing, ...plan.stay];
  const again = await rewriteRefused(
    d,
    b,
    book,
    plan.mend,
    stay,
    facts,
    roles.writer,
    roles.checker,
    `${at}|mend`,
    o,
    refusals,
    progress,
  );
  out.rewrites.push(...again.rewrites);
  out.verdicts = again.verdicts;
  const next = again.cards.length
    ? await worthKnowing(
        d,
        b,
        book,
        again.cards,
        stay,
        facts,
        roles,
        label,
        o,
        counts,
        refusals,
        progress,
        round + 1,
      )
    : null;
  if (next) {
    out.rewrites.push(...next.rewrites);
    out.leftOut.push(...next.leftOut);
    for (const [id, v] of next.verdicts) out.verdicts.set(id, v);
    for (const id of next.repeats) out.repeats.add(id);
  }
  const settled = settleMended(plan.mend, out.rewrites, next?.cards ?? [], out.repeats);
  if (round === 1) counts.mended += settled.mended;
  out.cards.push(...settled.cards);
  out.leftOut.push(...settled.out);
  return out;
}

/** What answers the questions a chapter's cards raise: passages of the whole book, still to be checked. */
export async function findApplied(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  asked: Map<number, OpenQuestion[]>,
  /** What is known already is not given again. */
  facts: Fact[],
  role: ModelRole,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
  /** Whose questions these are, when not the chapter's own cards' (a part of the key). */
  label = '',
): Promise<ReadCheck> {
  const have = new Set(facts.map((f) => evidenceForm(f.text)));
  const all = new Map<number, ReadCheck>();
  const chapters = [...asked.keys()].filter((ch) => asked.get(ch)!.length);
  // The whole book is the shared start of every chapter's request (APPLY_SPEC.sharedStart). A
  // provider can reuse it only once the first request has been answered, so the first chapter
  // is asked alone and the others side by side after it: they pay the reduced price for the book.
  const search = (ch: number) =>
    askAll(
      d,
      APPLY_SPEC,
      role,
      [
        {
          key: `${b.key}|${label}apply${ch}`,
          evidence: {
            title: b.title,
            author: b.author,
            chapter: { index: ch, title: book.chapters[ch].title },
            questions: asked.get(ch)!.map((q, i) => ({ id: `q${i}`, text: q.question })),
            ...(chapters.length > 1 ? { reuse: true as const } : {}),
            chapters: book.chapters.map((c) => ({
              index: c.index,
              title: c.title,
              text: c.text,
            })),
          },
        },
      ],
      refusals,
      `looking through the book for what chapter ${ch}'s cards leave open (${role})`,
      progress,
      (a) =>
        all.set(
          ch,
          checkRead(
            'apply',
            modelOfRole(role),
            book,
            [a as unknown as ReadAnswer],
            new Map(),
            o.minQuoteForm,
            [],
          ),
        ),
    );
  if (chapters.length) await search(chapters[0]);
  await Promise.all(chapters.slice(1).map(search));
  const out: ReadCheck = {
    facts: [],
    extracted: 0,
    quoteNotFound: 0,
    missedChapters: [],
    unread: [],
    nothing: [],
    notContent: [],
    leftOut: [],
  };
  for (const ch of chapters) {
    const r = all.get(ch);
    if (!r) continue;
    out.extracted += r.extracted;
    out.quoteNotFound += r.quoteNotFound;
    out.leftOut.push(...r.leftOut);
    for (const f of r.facts) {
      const form = evidenceForm(f.text);
      if (have.has(form)) continue;
      have.add(form);
      out.facts.push({ ...f, id: f.id.replace(/^apply/, `apply${ch}`) });
    }
  }
  return out;
}

interface FollowUps {
  /** The new cards as written, before any check. */
  cards: Card[];
  /** Facts found in the whole book, checked. */
  found: Fact[];
  leftOut: LeftOut[];
  rewordings: Rewording[];
}

/**
 * What follows the chapters' ideas: a card for each central point no card teaches, then the
 * questions a reader of the cards asks (cause, signs, avoiding, reaching); those no card answers
 * are looked for in the whole book, checked like every fact, and get their cards.
 */
async function writeFollowUps(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  kept: Card[],
  facts: Fact[],
  roles: { writer: ModelRole; finder: ModelRole; checker: ModelRole; standing?: ModelRole },
  /** What was left out so far: a card the worth check threw out must not come back as it was. */
  before: LeftOut[],
  label: string,
  o: CardOptions,
  report: Pick<CardRunReport, 'more' | 'apply' | 'refusals'>,
  progress: Progress,
): Promise<FollowUps> {
  const out: FollowUps = { cards: [], found: [], leftOut: [], rewordings: [] };
  const { more, apply, refusals } = report;
  const chapters = [...new Set(facts.map((f) => f.chapter))];
  const ofChapter = (cards: Card[], ch: number) => cards.filter((c) => c.chapter === ch);
  const written = (a: Record<string, unknown>, from: Fact[]): Card[] => {
    const r = checkWritten([a as unknown as WriteAnswer], from, book, b, o);
    out.leftOut.push(...r.leftOut);
    const ids = new Set([...kept, ...out.cards].map((c) => c.id));
    const cards = r.cards.filter((c) => !ids.has(c.id));
    out.cards.push(...cards);
    return cards;
  };
  const questions = new Map<number, OpenQuestion[]>();
  await Promise.all(
    chapters.map(async (ch) => {
      const own = facts.filter((f) => f.chapter === ch);
      const have = ofChapter(kept, ch);
      const open = openFacts(own, have);
      more.open += open.length;
      if (open.length)
        await askAll(
          d,
          POINTS_SPEC,
          roles.writer,
          [
            {
              key: `${b.key}|${label}|points${ch}`,
              evidence: {
                ...ideaEvidence(b, book, own, o),
                finished: asFinished(have),
                open: open.map((f) => f.id),
                dropped: droppedCards(before, ch),
              },
            },
          ],
          refusals,
          `writing the points of chapter ${ch} no card teaches (${roles.writer})`,
          progress,
          (a) => (more.points += written(a, own).length),
        );
      const cards = [...have, ...ofChapter(out.cards, ch)];
      if (!cards.length) return;
      await askAll(
        d,
        SUBJECTS_SPEC,
        roles.writer,
        [
          {
            key: `${b.key}|${label}|questions${ch}`,
            evidence: { title: b.title, author: b.author, finished: asFinished(cards) },
          },
        ],
        refusals,
        `listing the questions chapter ${ch}'s cards raise (${roles.writer})`,
        progress,
        (a) => {
          const asked = (a as unknown as SubjectsAnswer).questions;
          more.questions += asked.length;
          questions.set(ch, openQuestions(asked, cards));
        },
      );
    }),
  );
  for (const q of questions.values()) more.unanswered.push(...q.map((x) => x.question));

  const found = await findApplied(
    d,
    b,
    book,
    questions,
    facts,
    roles.finder,
    o,
    refusals,
    progress,
  );
  apply.given = found.extracted;
  apply.quoted = found.facts.length;
  out.leftOut.push(...found.leftOut);
  const by = `${roles.checker}-checks-apply`;
  const why = new Map<string, string>();
  const v = await support(d, b, book, found.facts, roles.checker, by, o, refusals, progress, why);
  let good = found.facts.filter((f) => v.get(f.id) === 'supported');
  for (const f of found.facts)
    if (!good.includes(f))
      out.leftOut.push({
        step: 'cross-check',
        why: `a fact found for a question, refused: ${why.get(f.id) ?? 'no reason given'}`,
        text: f.text,
        back: f.quote,
        chapter: f.chapter,
      });
  if (roles.standing && good.length) {
    const r = await checkStanding(
      d,
      b,
      book,
      good,
      roles.finder,
      roles.standing,
      roles.checker,
      by,
      o,
      refusals,
      progress,
    );
    good = r.facts;
    out.rewordings.push(...r.rewordings);
    out.leftOut.push(...r.leftOut);
  }
  apply.kept = good.length;
  out.found = good;

  await Promise.all(
    [...questions].map(async ([ch, open]) => {
      if (!open.length) return;
      const from = [
        ...facts.filter((f) => f.chapter === ch),
        ...good.filter((f) => f.id.startsWith(`apply${ch}:`)),
      ];
      await askAll(
        d,
        QUESTION_CARDS_SPEC,
        roles.writer,
        [
          {
            key: `${b.key}|${label}|answers${ch}`,
            evidence: {
              ...ideaEvidence(b, book, from, o),
              finished: asFinished([...ofChapter(kept, ch), ...ofChapter(out.cards, ch)]),
              questions: open,
              dropped: droppedCards(before, ch),
            },
          },
        ],
        refusals,
        `writing the answers to chapter ${ch}'s open questions (${roles.writer})`,
        progress,
        (a) => {
          more.answers += written(a, from).length;
          for (const n of (a as unknown as WriteAnswer).no_card) {
            const q = open[Number(/^q(\d+)$/.exec(n.id)?.[1] ?? NaN)];
            if (q)
              out.leftOut.push({
                step: 'writer',
                why: `a question the cards raise got no card: ${n.reason || 'no reason given'}`,
                text: q.question,
                chapter: ch,
              });
          }
        },
      );
    }),
  );
  return out;
}

/** What to do with the finished cards: a line for those whose question needs one, checked against its passages. */
export async function addActions(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  cards: Card[],
  facts: Fact[],
  roles: { writer: ModelRole; checker: ModelRole },
  label: string,
  o: CardOptions,
  counts: ActionReport,
  refusals: CardRunReport['refusals'],
  progress: Progress,
  /** The set's other cards: they get no line here, and what they ask is not told again. */
  beside: Card[] = [],
): Promise<{ cards: Card[]; leftOut: LeftOut[] }> {
  const leftOut: LeftOut[] = [];
  let out = cards;
  let off: NonNullable<ActionsEvidence['off']> = [];
  // A refused line is put right once: a warning must not be lost to a slip.
  for (const again of [false, true]) {
    if (!cards.length || (again && !off.length)) break;
    const at = `${b.key}|${label}|`;
    const given: ActionLine[] = [];
    await askAll(
      d,
      (again ? ACTIONS_AGAIN_SPEC : ACTIONS_SPEC) as typeof ACTIONS_SPEC,
      roles.writer,
      [
        {
          key: `${at}actions${again ? '-again' : ''}`,
          evidence: {
            ...ideaEvidence(b, book, facts, o),
            finished: asFinished([...beside, ...cards]),
            ...(beside.length ? { only: cards.map((c) => c.id) } : {}),
            ...(again ? { off } : {}),
          },
        },
      ],
      refusals,
      `writing what to do with the cards${again ? ', the refused lines again' : ''} (${roles.writer})`,
      progress,
      (a) => given.push(...(a as unknown as { actions: ActionLine[] }).actions),
    );
    const wanted = new Set(off.map((x) => x.id));
    const lines = again ? given.filter((l) => wanted.has(l.id)) : given;
    counts.given += again ? 0 : lines.length;
    const checked = checkActions(b.title, book, lines, cards, facts, o);
    counts.inBook += again ? 0 : checked.lines.length;
    const verdicts = new Map<string, ActionVerdict>();
    await askAll(
      d,
      ACTION_CHECK_SPEC,
      roles.checker,
      checked.evidence.length
        ? [
            {
              key: `${at}action-check${again ? '-again' : ''}`,
              evidence: { title: b.title, cards: checked.evidence },
            },
          ]
        : [],
      refusals,
      `checking the actions (${roles.checker})`,
      progress,
      (a) => {
        for (const v of (a as unknown as { verdicts: ActionVerdict[] }).verdicts)
          verdicts.set(v.id, v);
      },
    );
    const r = withActions(out, checked.lines, verdicts);
    out = r.cards;
    counts.kept += r.kept;
    const dropped = [...checked.dropped, ...r.dropped];
    if (again) {
      leftOut.push(...dropped.map((x) => x.left));
      const answered = new Set(lines.map((l) => l.id));
      for (const x of off)
        if (!answered.has(x.id))
          leftOut.push({
            step: 'action',
            why: `${x.why}; it could not be put right`,
            text: cards.find((c) => c.id === x.id)!.front,
            back: x.action,
            chapter: cards.find((c) => c.id === x.id)!.chapter,
          });
    } else
      off = dropped.map((x) => ({
        id: x.id,
        action: x.left.back ?? '',
        why: x.left.why,
        ...(x.warns ? { warns: true } : {}),
        // What the check read: the writer needs it to put in what the check found missing.
        passages:
          checked.evidence.find((e) => e.id === lineKey({ id: x.id, warns: !!x.warns }))
            ?.passages ?? [],
      }));
  }
  return { cards: out, leftOut };
}

/** What every term on the cards means: found, looked up, worded from the article, checked. */
export async function explainTerms(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  cards: Card[],
  roles: { definer: ModelRole; checker: ModelRole },
  lookup: TermLookup,
  label: string,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
  /** Meanings on cards the reader kept: they stay word for word. */
  settled: CardTerm[] = [],
  /** Terms whose own card the reader removed with a note: worded again with the note. */
  objections: { term: CardTerm; note: string }[] = [],
): Promise<{
  terms: Explained[];
  open: OpenTerm[];
  listed: number;
  common: string[];
}> {
  const found: FoundTerm[] = [];
  await askAll(
    d,
    TERMS_SPEC,
    roles.definer,
    [
      {
        key: `${b.key}|${label}|terms`,
        evidence: {
          title: b.title,
          author: b.author,
          cards: cards.map((c) => ({
            id: c.id,
            front: c.front,
            back: c.back,
            context: c.context,
            action: [c.action, c.caution].filter(Boolean).join(' '),
          })),
          remarks: o.remarks,
        },
      },
    ],
    refusals,
    `finding the terms on the cards (${roles.definer})`,
    progress,
    (a) => found.push(...(a as unknown as { terms: FoundTerm[] }).terms),
  );
  const listed = cleanTerms(found, cards, o.explainBelow);
  const { common } = listed;
  const done: Explained[] = [];
  const objected: OpenTerm[] = [];
  const terms = listed.terms.filter((t) => {
    const term = settled.find((x) => sameTerm(x, t));
    if (term) done.push({ term, cards: t.cards, taught: t.taught });
    if (term) return false;
    const ob = objections.find((x) => sameTerm(x.term, t));
    if (ob)
      objected.push({
        found: t,
        off: readerSaid(ob.note),
        meaning: ob.term.meaning,
      });
    return !ob;
  });
  const titles = [...new Set(terms.flatMap((t) => t.titles))];
  progress('looking the terms up (dictionary, Wikipedia)', 0, titles.length);
  const pages = await sourcePages(lookup, titles);
  progress('looking the terms up (dictionary, Wikipedia)', titles.length, titles.length);
  const evidence = defineEvidence(b.title, book, cards, terms, pages);
  const known = done.map((x) => x.term);
  evidence.all = [...known, ...terms].map((t) => t.term);
  const r = await wordTerms(
    d,
    b,
    terms,
    evidence,
    [...pages.values()],
    new Map(),
    known,
    roles,
    label,
    o,
    refusals,
    progress,
  );
  return {
    open: [...objected, ...r.open],
    terms: [...done, ...r.terms],
    listed: listed.terms.length,
    common,
  };
}

/** What the definer is told of a term whose own card the reader removed with a note. */
const readerSaid = (note: string): string =>
  `the reader removed this term's card with this note: ${note.replace(/\s+/g, ' ')}`;

type Explained = {
  term: CardTerm;
  cards: string[];
  taught: string;
  again?: boolean;
  /** Its meaning would do for another term, which has the card. */
  like?: boolean;
};

/** Meanings worded from the evidence's articles, found there by the program, then checked. */
async function wordTerms(
  d: EngineDeps,
  b: CardBookInput,
  terms: FoundTerm[],
  evidence: DefineEvidence,
  pages: (SourcePage | null)[],
  /** What was wrong the first time, by term id: the terms are tried again. */
  off: Map<string, string>,
  /** Terms explained already, so that a meaning like one of theirs is seen. */
  known: CardTerm[],
  roles: { definer: ModelRole; checker: ModelRole },
  label: string,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
): Promise<{ terms: Explained[]; open: OpenTerm[] }> {
  const answers: DefineAnswer['terms'] = [];
  const PER = 10;
  const again = off.size > 0;
  const parts = [];
  for (let i = 0; i < evidence.terms.length; i += PER)
    parts.push({
      key: `${b.key}|${label}|define${i / PER}`,
      evidence: {
        title: b.title,
        all: evidence.all,
        terms: evidence.terms
          .slice(i, i + PER)
          .map((t) => (again ? { ...t, off: off.get(t.id) ?? '' } : t)),
      },
    });
  await askAll(
    d,
    (again ? DEFINE_AGAIN_SPEC : DEFINE_SPEC) as typeof DEFINE_SPEC,
    roles.definer,
    parts,
    refusals,
    `wording the terms from their articles${again ? ', second try' : ''} (${roles.definer})`,
    progress,
    (a) => answers.push(...(a as unknown as DefineAnswer).terms),
  );
  const checked = checkDefined(evidence, answers, pages, o.minQuoteForm);
  const verdicts = await checkMeanings(
    d,
    b,
    evidence.terms.flatMap((t) => {
      const m = checked.terms.get(t.id);
      return m
        ? [
            {
              ...t,
              sources: [
                ...new Set([m.sourceTitle, ...(m.more ?? []).map((x) => x.sourceTitle)]),
              ].flatMap((x) => sourcesFor(evidence, t).find((s) => s.title === x) ?? []),
              meaning: m.meaning,
              ...noted(t.term, pages, m.sourceTitle),
              // Asked again, a refused meaning must not pass unchanged by luck.
              ...(off.get(t.id)?.startsWith(REFUSED) ? { objection: off.get(t.id) } : {}),
            },
          ]
        : [];
    }),
    roles.checker,
    label,
    refusals,
    progress,
    known.map((t, i) => ({ id: `k${i}`, term: t.term, meaning: t.meaning })),
  );
  const nameOf = (id: string): string =>
    terms[Number(/^t(\d+)$/.exec(id)?.[1] ?? NaN)]?.term ??
    known[Number(/^k(\d+)$/.exec(id)?.[1] ?? NaN)]?.term ??
    '';
  const out: Explained[] = [];
  const open: OpenTerm[] = [];
  terms.forEach((t, i) => {
    const id = `t${i}`;
    const m = checked.terms.get(id);
    const v = verdicts.get(id);
    const like = v && v.like !== id ? nameOf(v.like) : '';
    const off = !v
      ? ''
      : [
          v.wrong,
          v.sense === 'same'
            ? ''
            : v.here && v.first
              ? `the cards and the book speak of this side of it: ${v.here}; the meaning says first: ${v.first}`
              : 'another sense than the cards use',
          v.tells
            ? ''
            : 'it only says the word again: say what counts as it, what is normal, or how one notices it',
          like ? `a reader couldn't tell it from "${like}": say what sets the two apart` : '',
        ]
          .filter(Boolean)
          .join('; ');
    const right = !!m && !!v && !off && (v.verdict === 'right' || (!!v.like && !like));
    // Articles the definer still misses: they are read in the next try.
    const look = (answers.find((x) => x.id === id)?.look_up ?? []).filter(
      (x) => !t.titles.includes(x),
    );
    if (right && !look.length)
      out.push({ term: m, cards: t.cards, taught: t.taught, ...(again ? { again } : {}) });
    else
      open.push({
        found: { ...t, titles: [...look, ...t.titles] },
        off: right
          ? `right, but it still lacks what this article may say, which is given now: ${look.join(', ')}; keep the rest`
          : !m
            ? (checked.dropped.get(id) ?? 'no answer for it')
            : v
              ? `${REFUSED} ${off || 'no reason given'}`
              : 'no verdict on it',
        ...(right ? { best: m } : {}),
        meaning: m?.meaning ?? '',
        // Nothing else is wrong with it than the likeness.
        ...(m && v && like && !v.wrong && v.sense === 'same' && v.tells
          ? { like: { term: m, other: like } }
          : {}),
      });
  });
  return { terms: out, open };
}

const REFUSED = 'its meaning failed the check:';

/** How often a term without a meaning is tried again, each time with what was wrong. */
const TERM_TRIES = 3;

/** The terms still without a meaning: more articles through a search, and the book's own lines. */
export async function explainAgain(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  cards: Card[],
  open: OpenTerm[],
  /** Terms explained already. */
  known: CardTerm[],
  /** Whether the article of one of them inside this term (hypertension) is read too. */
  wider: boolean,
  roles: { definer: ModelRole; checker: ModelRole },
  lookup: TermLookup,
  label: string,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
): Promise<{ terms: Explained[]; open: OpenTerm[] }> {
  if (!open.length) return { terms: [], open: [] };
  const terms: FoundTerm[] = [];
  progress('looking terms up again (Wikipedia)', 0, open.length);
  for (const x of open)
    terms.push({
      ...x.found,
      titles: [
        ...new Set([
          ...known
            .filter((k) => wider && k.sourceTitle !== BOOK_SOURCE)
            .filter((k) => evidenceForm(x.found.term).includes(evidenceForm(k.term)))
            .map((k) => k.sourceTitle),
          ...x.found.titles,
          ...(await lookup.search(x.found.term)),
        ]),
      ],
    });
  const pages = await sourcePages(lookup, [...new Set(terms.flatMap((t) => t.titles))]);
  progress('looking terms up again (Wikipedia)', open.length, open.length);
  const evidence = defineEvidence(b.title, book, cards, terms, pages);
  const all: (SourcePage | null)[] = [...pages.values()];
  const byId = new Map(cards.map((c) => [c.id, c]));
  const books = new Map<string, SourcePage>();
  evidence.terms.forEach((t, i) => {
    const own = bookSource(book, t.term, byId.get(terms[i].cards[0])!.chapter);
    // Titles found twice (a redirect) are given once.
    t.sources = t.sources.filter((s, k) => t.sources.findIndex((y) => y.title === s.title) === k);
    if (!own) return;
    books.set(t.id, own);
    t.sources.push({ title: own.title, text: own.text });
  });
  const off = new Map(
    open.map((x, i) => [
      `t${i}`,
      `${x.off}${x.meaning ? ` (the meaning so far: ${x.meaning})` : ''}`,
    ]),
  );
  // Every term's own book passages count as the page titled "THE BOOK".
  const first = [...books.values()][0];
  if (first) all.push(first);
  evidence.all = [...known.map((t) => t.term), ...terms.map((t) => t.term)];
  const r = await wordTerms(
    d,
    b,
    terms,
    evidence,
    all,
    off,
    known,
    roles,
    label,
    o,
    refusals,
    progress,
  );
  const had = new Map(open.map((x) => [x.found.term, x]));
  return {
    terms: r.terms,
    open: r.open.map((x) => {
      const { like, best } = had.get(x.found.term)!;
      return { ...x, like: x.like ?? like, best: x.best ?? best };
    }),
  };
}

/** The checker's note on an article that isn't titled like the term. */
function noted(term: string, pages: (SourcePage | null)[], title: string): { note?: string } {
  const page = pages.find((p) => p?.title === title);
  const note = page ? titleNote(term, page) : '';
  return note ? { note } : {};
}

/** The check of the terms' meanings against their articles. */
export async function checkMeanings(
  d: EngineDeps,
  b: CardBookInput,
  terms: DefineCheckEvidence['terms'],
  checker: ModelRole,
  label: string,
  refusals: CardRunReport['refusals'],
  progress: Progress,
  known: { id: string; term: string; meaning: string }[] = [],
): Promise<Map<string, DefineVerdict>> {
  const out = new Map<string, DefineVerdict>();
  const PER = 10;
  const parts = [];
  for (let i = 0; i < terms.length; i += PER) {
    const others = [
      ...known,
      ...[...terms.slice(0, i), ...terms.slice(i + PER)].map(({ id, term, meaning }) => ({
        id,
        term,
        meaning,
      })),
    ];
    parts.push({
      key: `${b.key}|${label}|defcheck${i / PER}`,
      evidence: {
        title: b.title,
        terms: terms.slice(i, i + PER),
        ...(others.length ? { others } : {}),
      },
    });
  }
  await askAll(
    d,
    DEFINE_CHECK_SPEC,
    checker,
    parts,
    refusals,
    `checking the terms' meanings (${checker})`,
    progress,
    (a) => {
      for (const v of (a as unknown as { verdicts: DefineVerdict[] }).verdicts) out.set(v.id, v);
    },
  );
  return out;
}

/** The evidence lines for the kept cards: topics, search, wording, the program's check, the second model's. */
export async function findEvidence(
  d: EngineDeps,
  b: CardBookInput,
  cards: Card[],
  roles: { writer: ModelRole; checker: ModelRole } | null,
  lookup: EvidenceLookup | null,
  label: string,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
): Promise<{ cards: Card[]; leftOut: LeftOut[]; counts: CardRunReport['evidence'] }> {
  const counts = { topics: 0, sourced: 0, given: 0, quoted: 0, right: 0, cards: 0 };
  const leftOut: LeftOut[] = [];
  if (!roles || !lookup || !cards.length) return { cards, leftOut, counts };
  const found: FoundTopic[] = [];
  await askAll(
    d,
    EVIDENCE_TOPICS_SPEC,
    roles.writer,
    [
      {
        key: `${b.key}|${label}|evidence-topics`,
        evidence: {
          title: b.title,
          author: b.author,
          cards: cards.map((c) => ({
            id: c.id,
            front: c.front,
            back: c.back,
            context: c.context,
            action: c.action ?? '',
          })),
        },
      },
    ],
    refusals,
    `finding what evidence to look up (${roles.writer})`,
    progress,
    (a) => found.push(...(a as unknown as { topics: FoundTopic[] }).topics),
  );
  const topics = cleanTopics(found, cards);
  counts.topics = topics.length;
  const parts: { evidence: EvidenceEvidence; pages: EvidencePage[] }[] = [];
  for (const [i, t] of topics.entries()) {
    progress('looking up guidance and reviews (MedlinePlus, PubMed)', i, topics.length);
    const pages = await topicPages(t, lookup);
    if (pages.length) parts.push({ evidence: evidenceOf(b.title, t, cards, pages), pages });
    else
      leftOut.push({ step: 'evidence', why: 'no guidance or review found on it', text: t.topic });
  }
  counts.sourced = parts.length;
  const byId = new Map(cards.map((c) => [c.id, c]));
  const right: CheckedLine[] = [];
  /** Per topic: the lines refused only for how they were worded. */
  let off: NonNullable<EvidenceEvidence['off']>[] = parts.map(() => []);
  for (const again of [false, true]) {
    const tried = again ? '-again' : '';
    const written = await Promise.all(
      parts.map(async (p, i) => {
        const lines: EvidenceLine[] = [];
        if (again && !off[i].length) return checkLines(p.evidence, p.pages, [], o.minQuoteForm);
        await askAll(
          d,
          (again ? EVIDENCE_AGAIN_SPEC : EVIDENCE_SPEC) as typeof EVIDENCE_SPEC,
          roles.writer,
          [
            {
              key: `${b.key}|${label}|evidence${i}${tried}`,
              evidence: again ? { ...p.evidence, off: off[i] } : p.evidence,
            },
          ],
          refusals,
          `wording the evidence${again ? ', refused lines again' : ''} (${roles.writer}), topic ${i + 1} of ${parts.length}`,
          progress,
          (a) => lines.push(...(a as unknown as { lines: EvidenceLine[] }).lines),
        );
        if (!again) counts.given += lines.length;
        const wanted = new Set(off[i].map((x) => x.card));
        const now = again ? lines.filter((l) => wanted.has(l.card)) : lines;
        for (const x of off[i])
          if (!now.some((l) => l.card === x.card))
            leftOut.push({
              step: 'evidence',
              why: `${x.why}; it could not be put right`,
              text: byId.get(x.card)!.front,
              back: x.text,
            });
        return checkLines(p.evidence, p.pages, now, o.minQuoteForm);
      }),
    );
    const next: typeof off = parts.map(() => []);
    /** A refused line: worded again when the slip is in its words, else left out for good. */
    const refuse = (topic: number, card: string, text: string, why: string, mendable: boolean) => {
      if (mendable && !again && byId.has(card)) next[topic].push({ card, text, why });
      else leftOut.push({ step: 'evidence', why, text: byId.get(card)?.front ?? '', back: text });
    };
    written.forEach((w, i) => w.dropped.forEach((x) => refuse(i, x.card, x.text, x.why, true)));
    const lines = written.flatMap((w, topic) => w.lines.map((l) => ({ ...l, topic })));
    if (!again) counts.quoted = lines.length;
    const verdicts = new Map<string, EvidenceVerdict>();
    const PER = 6;
    const checks = [];
    for (let i = 0; i < lines.length; i += PER)
      checks.push({
        key: `${b.key}|${label}|evidence-check${tried}${i / PER}`,
        evidence: {
          title: b.title,
          lines: lines.slice(i, i + PER).map((l, k) => {
            const c = byId.get(l.card)!;
            return {
              id: `l${i + k}`,
              front: c.front,
              back: c.back,
              action: c.action ?? '',
              text: l.line.text,
              stance: l.line.stance,
              source: l.source,
            };
          }),
        },
      });
    await askAll(
      d,
      EVIDENCE_CHECK_SPEC,
      roles.checker,
      checks,
      refusals,
      `checking the evidence against its sources (${roles.checker})`,
      progress,
      (a) => {
        for (const v of (a as unknown as { verdicts: EvidenceVerdict[] }).verdicts)
          verdicts.set(v.id, v);
      },
    );
    lines.forEach((l, i) => {
      const off = evidenceFaults(l.line, verdicts.get(`l${i}`));
      if (!off.why) right.push(l);
      else
        refuse(
          l.topic,
          l.card,
          l.line.text,
          `the evidence line failed the check: ${off.why}`,
          off.mendable,
        );
    });
    off = next;
  }
  counts.right = right.length;
  const out = withEvidence(cards, right);
  counts.cards = out.filter((c) => c.evidence?.length).length;
  return { cards: out, leftOut, counts };
}

/** The cards with their terms' meanings; a card that asks what a term is doesn't explain it again. */
function withTerms(cards: Card[], terms: Explained[]): Card[] {
  return cards.map((c) => {
    const glossary = terms
      .filter((t) => t.cards.includes(c.id) && t.taught !== c.id)
      .map((t) => t.term);
    return { ...c, glossary, terms: termsLine(glossary) };
  });
}

/**
 * The last steps on finished cards, which never change a question or an answer: the terms they
 * use, the evidence from outside the book, and the terms' own cards.
 */
export async function explainCards(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  finished: Card[],
  conf: CardSetupConf,
  lookups: { lookup: TermLookup | null; evidence: EvidenceLookup | null },
  label: string,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
  reader: {
    kept: Set<string>;
    terms: CardTerm[];
    words?: Card[];
    wanted?: string[];
    /** Terms whose own card the reader removed with a note that says what to mend. */
    objections?: { term: CardTerm; note: string }[];
    /** The removed cards among `words`, by id. */
    dropped?: Set<string>;
    /** Terms whose own card the reader removed for good: no card of their own again. */
    gone?: CardTerm[];
  } = {
    kept: new Set(),
    terms: [],
  },
): Promise<{
  cards: Card[];
  /** The terms' own cards. */
  own: Card[];
  leftOut: LeftOut[];
  terms: CardRunReport['terms'];
  evidence: CardRunReport['evidence'];
}> {
  const { lookup } = lookups;
  const leftOut: LeftOut[] = [];
  let kept = finished;
  // 6a. The terms the finished cards use, each explained from a dictionary or an article.
  let explained: Awaited<ReturnType<typeof explainTerms>> = {
    terms: [],
    open: [],
    listed: 0,
    common: [],
  };
  if (conf.terms && lookup && kept.length)
    explained = await explainTerms(
      d,
      b,
      book,
      [...kept, ...(reader.words ?? [])],
      conf.terms,
      lookup,
      label,
      o,
      refusals,
      progress,
      reader.terms,
      reader.objections,
    );
  // 6b. A term still without a meaning is tried again.
  let missing: OpenTerm[] = [];
  /** The book's definition cards a term's own card stands in for. */
  const replaced = new Map<string, Card>();
  if (conf.terms && lookup && kept.length) {
    const ids = new Set(kept.map((c) => c.id));
    // A kept card that asks what the term is explains it.
    missing = explained.open.filter((x) => !ids.has(x.found.taught));
    for (let round = 1; round <= TERM_TRIES && missing.length; round++) {
      const more = await explainAgain(
        d,
        b,
        book,
        [...kept, ...(reader.words ?? [])],
        missing,
        explained.terms.map((t) => t.term),
        round > 1,
        conf.terms,
        lookup,
        `${label}|again${round === 1 ? '' : round}`,
        o,
        refusals,
        progress,
      );
      // The reader's note holds in every try, whatever else the last one found.
      missing = more.open.map((x) => {
        const ob = reader.objections?.find((y) => sameTerm(y.term, x.found));
        return ob && !x.off.includes(readerSaid(ob.note))
          ? { ...x, off: `${x.off}; ${readerSaid(ob.note)}` }
          : x;
      });
      explained.terms.push(...more.terms);
    }
    // No article said more: the meaning that passed stands.
    for (const x of [...explained.open.filter((y) => ids.has(y.found.taught)), ...missing])
      if (x.best)
        explained.terms.push({ term: x.best, cards: x.found.cards, taught: x.found.taught });
    missing = missing.filter((x) => !x.best);
    // No try told it from another term: the cards show its meaning, the other term has the card.
    for (const x of missing)
      if (x.like)
        explained.terms.push({
          term: x.like.term,
          cards: x.found.cards,
          taught: x.found.taught,
          // Of two like each other, the first has the card.
          like: explained.terms.some((t) => t.term.term === x.like!.other),
        });
    missing = missing.filter((x) => !x.like);
    // A term only a card of the book's own explains: the other cards that use it show its answer.
    for (const x of explained.open) {
      const c = kept.find((k) => k.id === x.found.taught);
      if (c && !x.best)
        explained.terms.push({
          term: taughtTerm(x.found, c),
          cards: x.found.cards,
          taught: c.id,
        });
    }
    // A card of the book's that asks only what the term is must agree with the article too: a
    // definition is right or wrong. A wrong one gives way to the term's own card.
    const defines = explained.terms.flatMap((t) => {
      const c = kept.find((k) => k.id === t.taught && k.reverse && !reader.kept.has(k.id));
      return c && t.term.sourceTitle !== BOOK_SOURCE ? [{ t, c }] : [];
    });
    if (defines.length) {
      const pages = await sourcePages(
        lookup,
        defines.map((x) => x.t.term.sourceTitle),
      );
      const evidence = defineEvidence(
        b.title,
        book,
        kept,
        defines.map(({ t, c }) => ({
          term: t.term.term,
          also: t.term.also ?? [],
          could_say: 0,
          asked: false,
          titles: [t.term.sourceTitle],
          cards: [c.id],
          taught: '',
        })),
        pages,
      );
      const verdicts = await checkMeanings(
        d,
        b,
        evidence.terms.map((t, i) => ({
          ...t,
          meaning: defines[i].c.back,
          ...noted(t.term, [...pages.values()], defines[i].t.term.sourceTitle),
        })),
        conf.terms.checker,
        `${label}|own`,
        refusals,
        progress,
      );
      evidence.terms.forEach((e, i) => {
        const v = verdicts.get(e.id);
        if (v?.verdict === 'right' && v.sense === 'same') return;
        const { t, c } = defines[i];
        kept = kept.filter((k) => k.id !== c.id);
        replaced.set(c.id, c);
        t.taught = '';
        leftOut.push({
          step: 'term',
          why: `the book's description of the term is off, its own card has the standard meaning: ${v?.wrong || 'no verdict on it'}`,
          text: c.front,
          back: c.back,
          cites: c.cites,
          chapter: c.chapter,
        });
      });
    }
    kept = withTerms(kept, explained.terms);
    leftOut.push(
      ...missing.map((x) => ({
        step: 'term' as const,
        why: x.off,
        text: x.found.term,
        back: x.meaning,
      })),
    );
  }

  // 6c. What official guidance and reviews of many studies say, on lines of their own.
  const outside = await findEvidence(
    d,
    b,
    kept,
    conf.evidence ?? null,
    lookups.evidence,
    label,
    o,
    refusals,
    progress,
  );
  kept = outside.cards;
  leftOut.push(...outside.leftOut);

  // 6d. Every explained term gets a card of its own, once, unless a kept card already asks it.
  const own: Card[] = [];
  const keptById = new Map([...kept, ...(reader.words ?? [])].map((c) => [c.id, c]));
  /** The questions asked already: a term's card never asks one of them again. */
  const asked = new Set(kept.map((c) => evidenceForm(c.front)));
  let taught = 0;
  let same = 0;
  for (const t of explained.terms) {
    const on = t.cards.map((id) => keptById.get(id) ?? replaced.get(id)).find((c) => !!c);
    if (!on) continue;
    if (reader.gone?.some((g) => sameTerm(g, t.term))) continue;
    // A word only a term's own card uses gets a card when the reader's note asked for it.
    if (on.outside && !reader.wanted?.some((w) => sameTerm({ term: w }, t.term))) continue;
    // A card the reader removed teaches nothing: its word gets the new card.
    if (keptById.has(t.taught) && !reader.dropped?.has(t.taught)) taught++;
    // Two words one article explains (orthodontist, orthodontics) are one card.
    // The book's own terms have no article (url ''): they are never one card for that reason.
    else if (t.like || (!t.again && !!t.term.url && own.some((c) => c.outside!.url === t.term.url)))
      same++;
    else {
      const card = termCard(t.term, on, bookSentence(book, t.term.term, on.chapter), b.title);
      const front = evidenceForm(card.front);
      if (asked.has(front)) taught++;
      else own.push(card);
      asked.add(front);
    }
  }
  return {
    cards: kept,
    own,
    leftOut,
    terms: {
      listed: explained.listed,
      taught,
      explained: explained.terms.length,
      same,
      cards: own.length,
      missing: missing.map((x) => x.found.term),
      common: explained.common,
    },
    evidence: outside.counts,
  };
}

/**
 * A finished run's cards through the steps that never change a question or an answer, once more:
 * the actions, then explainCards. A change to these steps is tried without a new run. A card the
 * reader kept (`remarks`) comes out as they kept it, its action, terms and evidence too, and a
 * meaning on it is the term's meaning everywhere, unless they removed the term's own card.
 */
/** A line set beside another: the same words, whatever the spacing, case or last full stop. */
const plainLine = (s: string | undefined): string =>
  (s ?? '').replace(/\s+/g, ' ').trim().replace(/\.$/, '').toLowerCase();

const NO_TERM: CardTerm = {
  term: '',
  meaning: '',
  question: '',
  quote: '',
  source: '',
  sourceTitle: '',
  url: '',
};

/** A suggestion the reader took becomes part of the card. */
function takeSuggestion(c: Card, s: CardSuggestion): Card {
  if (s.field === 'action') return { ...c, action: s.text };
  if (s.field === 'caution') return { ...c, caution: s.text };
  if (s.field === 'evidence')
    return s.evidence ? { ...c, evidence: [...(c.evidence ?? []), s.evidence] } : c;
  if (!s.term) return c;
  const glossary = [...(c.glossary ?? []), s.term];
  return { ...c, glossary, terms: termsLine(glossary) };
}

/** What the notes on kept cards ask for, card by card. A card with no answer asks for nothing. */
export async function readNotes(
  d: EngineDeps,
  b: CardBookInput,
  cards: { card: Card; note: string; removed?: boolean }[],
  role: ModelRole,
  label: string,
  refusals: CardRunReport['refusals'],
  progress: Progress,
): Promise<Map<string, NoteAsk[]>> {
  const out = new Map<string, NoteAsk[]>();
  if (!cards.length) return out;
  const ids = new Set(cards.map((x) => x.card.id));
  await askAll(
    d,
    NOTES_SPEC,
    role,
    [
      {
        key: `${b.key}|${label}|notes`,
        evidence: {
          title: b.title,
          author: b.author,
          cards: cards.map(({ card: c, note, removed }) => ({
            id: c.id,
            word: !!c.outside,
            ...(removed ? { removed } : {}),
            front: c.front,
            back: c.back,
            context: c.context,
            action: c.action ?? '',
            caution: c.caution ?? '',
            terms: (c.glossary ?? []).map((t) => t.term).join(', '),
            note,
          })),
        },
      },
    ],
    refusals,
    `reading what the reader's notes ask for (${role})`,
    progress,
    (a) => {
      for (const c of (a as unknown as { cards: { id: string; asks: NoteAsk[] }[] }).cards)
        if (ids.has(c.id) && !out.has(c.id)) out.set(c.id, c.asks);
    },
  );
  return out;
}

export async function finishRun(
  d: EngineDeps,
  b: CardBookInput,
  conf: CardSetupConf,
  tag: string,
  run: Omit<CardRun, 'asked'>,
  options: Partial<CardOptions>,
  progress: Progress,
  lookup: TermLookup | null,
  evidence: EvidenceLookup | null,
): Promise<CardRun> {
  const o = { ...DEFAULT_CARD_OPTIONS, ...options, ideas: !!conf.ideas };
  const asked: Asked[] = [];
  const dd: EngineDeps = { ...d, onAsk: (a) => void asked.push(a) };
  const book = new CardBook(b.script, b.lang);
  const refusals: CardRunReport['refusals'] = [];
  const actions: ActionReport = { given: 0, inBook: 0, kept: 0 };
  const said = new Map(o.remarks.map((r) => [`${r.front}\n${r.back}`, r]));
  const at = `${tag}|finish`;
  /** A kept card: as the reader kept it, their mark, and what their note asks for. */
  type Kept = { old: Card; now: Card; note: string; asks: NoteAsk[]; got: Set<string> };
  const kept = new Map<string, Kept>();
  const removed: CardTerm[] = [];
  /** Removed word cards with a note: the note may say what would have made the card worth keeping. */
  const removedNoted: { card: Card; note: string }[] = [];
  const input: Card[] = [];
  /** Cards made from a question on another card: they pass as they are, behind that card. */
  const asked4: Card[] = [];
  /** Every card the reader removed, now or in an earlier run. */
  const out: Card[] = [];
  const before = (run.removed ?? []).filter((c) => !run.cards.some((x) => x.id === c.id));
  // A word whose new card the reader kept is settled: its removed card asks for nothing more.
  const settled = (t: CardTerm): boolean =>
    run.cards.some(
      (c) => c.outside && sameTerm(c.outside, t) && said.get(`${c.front}\n${c.back}`)?.kept,
    );
  for (const c of [...run.cards, ...before]) {
    const m = said.get(`${c.front}\n${c.back}`);
    // A card the reader removed doesn't come back.
    if (m?.kept === false) {
      out.push(c);
      if (c.outside && !settled(c.outside)) {
        removed.push(c.outside);
        if (m.remark.trim()) removedNoted.push({ card: c, note: m.remark.trim() });
      }
      continue;
    }
    if (c.from) {
      asked4.push(c);
      continue;
    }
    if (!m) {
      input.push(c);
      continue;
    }
    // Suggestions of an earlier run: those the reader took are the card's now, those they turned
    // down are gone, the others still wait.
    let card = c;
    for (const s of c.suggestions ?? [])
      if (m.accepted?.includes(s.text)) {
        card = takeSuggestion(card, s);
        if (s.field === 'card' && s.card)
          asked4.push({
            ...termCard(c.outside ?? { ...NO_TERM, url: c.id }, c, ''),
            id: cardId([c.id], s.card.front, s.card.back),
            front: s.card.front,
            back: s.card.back,
            quote: s.card.quote,
            reverse: '',
            outside: undefined,
            from: c.front,
          });
      }
    const waiting = (c.suggestions ?? []).filter(
      (s) => !m.accepted?.includes(s.text) && !m.dismissed?.includes(s.text),
    );
    card = { ...card, suggestions: waiting.length ? waiting : undefined };
    input.push(card);
    kept.set(card.id, { old: card, now: card, note: m.remark.trim(), asks: [], got: new Set() });
  }
  const turnedDown = new Set(o.remarks.flatMap((r) => r.dismissed ?? []).map(plainLine));
  // Kept without a note: it comes out as it was. A note asks for something: that is done, and
  // whatever else the last steps would add to the card waits beside it as a suggestion.
  const notedCards = [...kept.values()].filter((k) => k.note);
  const read = await readNotes(
    dd,
    b,
    [
      ...notedCards.map((k) => ({ card: k.old, note: k.note })),
      ...removedNoted.map((x) => ({ ...x, removed: true })),
    ],
    conf.checker,
    at,
    refusals,
    progress,
  );
  const unread: Kept[] = [];
  for (const k of notedCards) {
    const asks = read.get(k.old.id);
    if (asks) k.asks = asks;
    else unread.push(k);
  }
  // A removed word card whose note says what was wrong with it is worded again with that note.
  const mending = removedNoted.flatMap((x) => {
    const asks = (read.get(x.card.id) ?? []).filter((a) =>
      ['wording', 'term', 'question'].includes(a.kind),
    );
    return asks.length ? [{ ...x, asks }] : [];
  });
  const wants = (k: Kept, kind: NoteAsk['kind']) => k.asks.some((a) => a.kind === kind);
  const suggest = (k: Kept, s: CardSuggestion) => {
    if (turnedDown.has(plainLine(s.text))) return;
    const have = k.now.suggestions ?? [];
    if (have.some((x) => x.field === s.field && plainLine(x.text) === plainLine(s.text))) return;
    k.now = { ...k.now, suggestions: [...have, s] };
  };

  // 0. A question on a word's own card: its answer goes under the meaning as context, never into
  // it, and a card of its own for it waits as a suggestion.
  const asking = notedCards.filter((k) => k.old.outside && wants(k, 'question'));
  if (asking.length) {
    const evCards = await Promise.all(
      asking.map(async (k) => {
        const t = k.old.outside!;
        const titles = [...new Set([t.sourceTitle, t.term].filter((x) => x && x !== BOOK_SOURCE))];
        const pages = lookup
          ? await sourcePages(lookup, titles).catch(() => new Map<string, null>())
          : new Map<string, null>();
        const texts = titles.flatMap((n) => {
          const p = pages.get(n);
          return p ? [{ name: `ARTICLE "${p.title}"`, text: p.text.slice(0, 8000) }] : [];
        });
        const lines = [t.term, ...(t.also ?? [])].flatMap((n) =>
          bookLines(book, n, k.old.chapter, 5, 500),
        );
        if (lines.length) texts.push({ name: 'THE BOOK', text: lines.join('\n') });
        return {
          id: k.old.id,
          term: t.term,
          front: k.old.front,
          back: k.old.back,
          questions: k.asks.filter((a) => a.kind === 'question').map((a) => a.what),
          texts,
        };
      }),
    );
    const ev = { title: b.title, cards: evCards.filter((c) => c.texts.length) };
    const answers = new Map<string, NoteAnswer>();
    if (ev.cards.length)
      await askAll(
        dd,
        NOTE_ANSWER_SPEC,
        conf.writer,
        [{ key: `${b.key}|${at}|note-answer`, evidence: ev }],
        refusals,
        `answering the reader's questions (${conf.writer})`,
        progress,
        (a) => {
          for (const x of (a as unknown as { answers: NoteAnswer[] }).answers) {
            const c = ev.cards.find((y) => y.id === x.id);
            // The quote stands in the texts given, word for word; else the answer is nobody's.
            const all = evidenceForm(c?.texts.map((y) => y.text).join('\n') ?? '');
            if (c && x.context.trim() && x.quote.trim() && all.includes(evidenceForm(x.quote)))
              answers.set(x.id, x);
          }
        },
      );
    const ok = new Set<string>();
    if (answers.size)
      await askAll(
        dd,
        NOTE_ANSWER_CHECK_SPEC,
        conf.checker,
        [
          {
            key: `${b.key}|${at}|note-answer-check`,
            evidence: {
              title: b.title,
              cards: ev.cards.filter((c) => answers.has(c.id)),
              answers: [...answers.values()],
            },
          },
        ],
        refusals,
        `checking the answers to the reader's questions (${conf.checker})`,
        progress,
        (a) => {
          for (const v of (a as unknown as { verdicts: { id: string; wrong: string }[] }).verdicts)
            if (answers.has(v.id) && !v.wrong.trim()) ok.add(v.id);
        },
      );
    for (const k of asking) {
      const a = answers.get(k.old.id);
      if (!a || !ok.has(a.id)) continue;
      const context = [k.now.context.trim(), a.context.trim()].filter(Boolean).join(' ');
      k.now = { ...k.now, context };
      k.got.add('question');
      if (a.front.trim() && a.back.trim())
        suggest(k, {
          field: 'card',
          text: `${a.front.trim()} / ${a.back.trim()}`,
          card: { front: a.front.trim(), back: a.back.trim(), quote: a.quote.trim() },
        });
    }
  }
  // 1. A note about the question, the answer or the context: the card is mended from its own
  // facts and checked against the book again. When that fails, the card stays as it was.
  /** Facts found in the whole book for a note, checked like every fact. */
  const noteFacts: Fact[] = [];
  const mend = async (k: Kept, extra: Fact[], round: string): Promise<boolean> => {
    const c = extra.length
      ? { ...k.old, cites: [...new Set([...k.old.cites, ...extra.map((f) => f.id)])] }
      : k.old;
    const todo = k.asks.filter((a) => a.kind === 'wording').map((a) => a.what);
    const mended = await rewriteRefused(
      dd,
      b,
      book,
      [
        {
          card: c,
          left: {
            step: 'worth',
            why: "the reader's note",
            text: c.front,
            back: c.back,
            cites: c.cites,
            chapter: c.chapter,
          },
          off: `THE READER kept this card and wrote on it: "${k.note.replace(/\s+/g, ' ')}" To do: ${todo.join('; ')}.${extra.length ? ' The facts now hold what the book says on this in other places.' : ''}`,
          ideas: 1,
        },
      ],
      input.filter((x) => !x.outside && x.id !== c.id),
      [...run.facts, ...extra],
      conf.writer,
      conf.checker,
      `${at}|note${round}|${c.id}`,
      { ...o, rewriteRounds: Math.max(2, o.rewriteRounds) },
      refusals,
      progress,
    );
    const got = mended.cards[0];
    // A context the check took away is no mend: the reader kept the old one, and only a note
    // that wants a warning out of it may leave it empty.
    const n =
      got && !got.context.trim() && c.context.trim() && !wants(k, 'caution')
        ? { ...got, context: c.context }
        : got;
    if (!n || (n.front === c.front && n.back === c.back && n.context === c.context)) return false;
    k.got.add('wording');
    k.now = {
      ...k.old,
      id: n.id,
      front: n.front,
      back: n.back,
      context: n.context,
      mentions: n.mentions,
      quote: n.quote || c.quote,
      ...(extra.length ? { cites: n.cites } : {}),
    };
    if (extra.length) noteFacts.push(...extra.filter((f) => n.cites.includes(f.id)));
    return true;
  };
  const unmended: Kept[] = [];
  /** Why a note's wording was not done, where the whole book was searched for it. */
  const searched = new Map<Kept, string>();
  await Promise.all(
    notedCards
      .filter((k) => !k.old.outside && wants(k, 'wording'))
      .map(async (k) => {
        if (!(await mend(k, [], ''))) unmended.push(k);
      }),
  );
  // 1b. What the card's own facts don't hold may stand elsewhere in the book: it is looked for
  // in the whole book, checked like every fact, and the card is mended once more with it (the
  // user, 2026-12-25: what a note asks for is done).
  if (unmended.length && conf.apply) {
    const questions = new Map<number, OpenQuestion[]>();
    for (const k of unmended)
      questions.set(k.old.chapter, [
        ...(questions.get(k.old.chapter) ?? []),
        ...k.asks
          .filter((a) => a.kind === 'wording')
          .map((a) => ({
            subject: k.old.front,
            asks: 'reach' as const,
            question: `A reader of the card "${k.old.front}" asks for this: ${a.what} What does the book say on it?`,
          })),
      ]);
    const found = await findApplied(
      dd,
      b,
      book,
      questions,
      run.facts,
      conf.search ?? conf.apply,
      o,
      refusals,
      progress,
      `${at}|note-`,
    );
    const by = `${conf.checker}-checks-note`;
    const supported = await support(
      dd,
      b,
      book,
      found.facts,
      conf.checker,
      by,
      o,
      refusals,
      progress,
    );
    let good = found.facts.filter((f) => supported.get(f.id) === 'supported');
    if (conf.standing && good.length)
      good = (
        await checkStanding(
          dd,
          b,
          book,
          good,
          conf.apply,
          conf.standing,
          conf.checker,
          by,
          o,
          refusals,
          progress,
        )
      ).facts;
    // Its own ids: a fact found for a note is no fact of the chapter's follow-ups.
    good = good.map((f) => ({ ...f, id: f.id.replace(/^apply/, 'note') }));
    await Promise.all(
      unmended.map(async (k) => {
        const extra = good.filter((f) => f.id.startsWith(`note${k.old.chapter}:`));
        const done = extra.length > 0 && (await mend(k, extra, '2'));
        if (!done)
          searched.set(
            k,
            extra.length
              ? 'the book says it in another place, but no mended card passed the check against the book'
              : "the card's own facts don't hold it, and nothing found for it in the whole book passed the checks",
          );
      }),
    );
  }
  for (const k of [...kept.values()])
    if (k.now.id !== k.old.id) {
      kept.delete(k.old.id);
      kept.set(k.now.id, k);
    }
  const cardsNow = input.map((c) => [...kept.values()].find((k) => k.old.id === c.id)?.now ?? c);
  const frozen = (c: Card) => !!kept.get(c.id) && !kept.get(c.id)!.note;
  const keptCards = [...kept.values()].map((k) => k.now);
  const reader = {
    // No kept card gives way to a term's own card.
    kept: new Set(keptCards.map((c) => c.id)),
    terms: keptCards
      .flatMap((c) => c.outside ?? c.glossary ?? [])
      .filter((t) => !removed.some((x) => sameTerm(x, t))),
    // A term's own card whose note asks for a word: the words step reads that card too.
    words: [
      ...[...kept.values()].filter((k) => k.now.outside && wants(k, 'term')).map((k) => k.now),
      ...mending.filter((x) => x.asks.some((a) => a.kind === 'term')).map((x) => x.card),
    ],
    wanted: [
      ...notedCards.flatMap((k) => k.asks.filter((a) => a.kind === 'term').map((a) => a.term)),
      ...mending.flatMap((x) => [
        x.card.outside!.term,
        ...x.asks.filter((a) => a.kind === 'term').map((a) => a.term),
      ]),
    ],
    objections: mending.map((x) => ({ term: x.card.outside!, note: x.note })),
    dropped: new Set(mending.map((x) => x.card.id)),
    // A note that asks for nothing on a removed word card: the reader doesn't want the card.
    gone: removedNoted
      .filter((x) => read.has(x.card.id) && !mending.some((y) => y.card === x.card))
      .map((x) => x.card.outside!),
  };
  const bare = (c: Card): Card => ({
    ...c,
    action: '',
    caution: undefined,
    terms: '',
    glossary: [],
    evidence: undefined,
    suggestions: undefined,
  });
  /** The lines of this run on a kept card with a note: the asked ones are its own, the others wait. */
  const settleLines = (k: Kept, written: Card | undefined): void => {
    for (const f of ['action', 'caution'] as const) {
      const line = (written?.[f] ?? '').trim();
      const was = (k.now[f] ?? '').trim();
      if (!line) continue;
      if (wants(k, f)) {
        k.now = { ...k.now, [f]: line };
        k.got.add(f);
      } else if (plainLine(line) !== plainLine(was))
        suggest(k, { field: f, text: line, ...(was ? { replaces: was } : {}) });
    }
  };
  // 2. Actions and cautions. A frozen card keeps its own and no line is written for it; the steps
  // after this one read every kept card as the reader has it.
  const ideas = cardsNow.filter((c) => !c.outside);
  const acted = await addActions(
    dd,
    b,
    book,
    ideas.filter((c) => !frozen(c)).map(bare),
    [...run.facts, ...noteFacts],
    { writer: conf.writer, checker: conf.checker },
    at,
    o,
    actions,
    refusals,
    progress,
    ideas.filter(frozen),
  );
  const written = new Map(acted.cards.map((c) => [c.id, c]));
  for (const k of notedCards) if (!k.now.outside) settleLines(k, written.get(k.now.id));
  const done = await explainCards(
    dd,
    b,
    book,
    ideas.map((c) => {
      const k = kept.get(c.id);
      return k
        ? { ...bare(k.now), action: k.now.action, caution: k.now.caution }
        : (written.get(c.id) ?? bare(c));
    }),
    conf,
    { lookup, evidence },
    at,
    o,
    refusals,
    progress,
    reader,
  );
  const leftOut = [
    ...run.leftOut.filter((l) => !['action', 'term', 'evidence'].includes(l.step)),
    ...acted.leftOut,
    ...done.leftOut,
  ];
  // 3. Terms and evidence on a kept card: what it has stays. It gains the evidence it never had,
  // and what its note asks for; the rest waits.
  for (const c of done.cards) {
    const k = kept.get(c.id);
    if (!k) continue;
    const had = k.now.glossary ?? [];
    const fresh = (c.glossary ?? []).filter((g) => !had.some((x) => sameTerm(x, g)));
    const add = fresh.filter((g) =>
      k.asks.some((a) => a.kind === 'term' && sameTerm({ term: a.term }, g)),
    );
    if (add.length) {
      const glossary = [...had, ...add];
      k.now = { ...k.now, glossary, terms: termsLine(glossary) };
    }
    if (k.note)
      for (const g of fresh.filter((x) => !add.includes(x)))
        suggest(k, { field: 'terms', text: `${g.term}: ${g.meaning}`, term: g });
    const lines = c.evidence ?? [];
    const was = k.now.evidence ?? [];
    if (!lines.length) continue;
    if (!was.length) k.now = { ...k.now, evidence: lines };
    else if (wants(k, 'evidence')) {
      k.now = { ...k.now, evidence: lines };
      k.got.add('evidence');
    } else if (k.note)
      for (const e of lines)
        if (!was.some((x) => plainLine(x.text) === plainLine(e.text)))
          suggest(k, { field: 'evidence', text: e.text, evidence: e });
  }
  // A term's own card gets what to do with it too, when the book says and no card asks.
  const ownNoted = notedCards.filter((k) => k.now.outside);
  const finishedIdeas = done.cards.map((c) => kept.get(c.id)?.now ?? c);
  const ownActed = await addActions(
    dd,
    b,
    book,
    [
      ...done.own.filter(
        (c) => !keptCards.some((k) => k.outside && sameTerm(k.outside, c.outside!)),
      ),
      ...ownNoted.map((k) => ({
        ...k.now,
        action: '',
        caution: undefined,
        suggestions: undefined,
      })),
    ],
    [...run.facts, ...noteFacts],
    { writer: conf.writer, checker: conf.checker },
    `${at}|own`,
    o,
    actions,
    refusals,
    progress,
    finishedIdeas,
  );
  leftOut.push(...ownActed.leftOut);
  const ownWritten = new Map(ownActed.cards.map((c) => [c.id, c]));
  for (const k of ownNoted) settleLines(k, ownWritten.get(k.now.id));
  const cards = [
    ...finishedIdeas,
    // A kept card the last steps lost is still the reader's.
    ...keptCards
      .filter((c) => !c.outside && !done.cards.some((x) => x.id === c.id))
      .map((c) => kept.get(c.id)!.now),
    ...[...kept.values()].filter((k) => k.now.outside).map((k) => k.now),
  ];
  // A new card for a word no card explains is nobody's: the cards that use the word are the
  // reader's as they kept them, without it (the user: a kept card is not changed; a word is
  // explained on the card and as its own card, both).
  const explainedOn = (t: CardTerm): boolean =>
    cards.some(
      (c) =>
        (c.glossary ?? []).some((g) => sameTerm(g, t)) ||
        (c.suggestions ?? []).some((x) => x.term && sameTerm(x.term, t)),
    ) || reader.wanted.some((w) => sameTerm({ term: w }, t));
  for (const c of ownActed.cards) {
    // A word's card that comes out exactly as the one the reader removed stays out.
    if (kept.has(c.id) || said.get(`${c.front}\n${c.back}`)?.kept === false) continue;
    if (kept.size && c.outside && !explainedOn(c.outside)) {
      leftOut.push({
        step: 'term',
        why: 'no card explains this word: the cards that use it are kept as they are, without it',
        text: c.outside.term,
        back: c.outside.meaning,
      });
      continue;
    }
    cards.push(c);
  }
  // A card made from a question stands behind the card the question was written on.
  for (const c of asked4) {
    const i = cards.findIndex((x) => x.front === c.from);
    cards.splice(i < 0 ? cards.length : i + 1, 0, c);
  }
  // What each note asked for, and whether it was done: nothing asked goes missing silently.
  const notes: NonNullable<CardRunReport['notes']> = [
    ...unread.map((k) => ({
      id: k.now.id,
      front: k.now.front,
      kind: 'unread',
      term: '',
      what: '',
      done: false,
      why: 'the note was not read: the model gave no answer for this card, so the card is unchanged',
    })),
    ...mending.map((x) => {
      const done = cards.some((c) => c.outside && sameTerm(c.outside, x.card.outside!));
      return {
        id: x.card.id,
        front: x.card.front,
        kind: 'removed',
        term: x.card.outside!.term,
        what: x.asks.map((a) => a.what).join('; '),
        done,
        why: done ? '' : 'no new meaning for the word passed the check',
      };
    }),
    ...notedCards.flatMap((k) =>
      k.asks.map((a) => {
        const term = { term: a.term };
        const done =
          a.kind === 'term'
            ? (k.now.glossary ?? []).some((g) => sameTerm(g, term)) ||
              cards.some((c) => c.outside && sameTerm(c.outside, term))
            : a.kind !== 'card-type' && k.got.has(a.kind);
        const why = done
          ? ''
          : a.kind === 'card-type'
            ? 'the form of the card (picture, sound, field, order): it comes with the card type'
            : a.kind === 'term'
              ? 'the words step gave no meaning for it that passed the check'
              : a.kind === 'question'
                ? 'neither the article nor the book gave an answer that passed the check'
                : a.kind === 'wording'
                  ? k.now.outside
                    ? "a word's own card is not worded again in this step"
                    : (searched.get(k) ?? 'no mended card passed the check against the book')
                  : a.kind === 'evidence'
                    ? 'no evidence line passed the check'
                    : 'the book gave no such line that passed the check';
        return {
          id: k.now.id,
          front: k.now.front,
          kind: a.kind,
          term: a.term,
          what: a.what,
          done,
          why,
        };
      }),
    ),
  ];
  return {
    ...run,
    facts: [...run.facts, ...noteFacts],
    cards: withPages(book, cards, o.pageChars, b.printedPages),
    ...(out.length ? { removed: out } : {}),
    leftOut,
    asked,
    report: {
      ...run.report,
      setup: tag,
      options: o,
      actions,
      terms: done.terms,
      evidence: done.evidence,
      notes,
      kept: cards.length,
      leftOut: leftOut.length,
      refusals,
    },
  };
}

/** One setup on one book. */
export async function runCards(
  d: EngineDeps,
  b: CardBookInput,
  conf: CardSetupConf,
  tag: string,
  options: Partial<CardOptions> = {},
  progress: Progress = () => {},
  lookup: TermLookup | null = null,
  evidence: EvidenceLookup | null = null,
): Promise<CardRun> {
  if (conf.terms && !lookup) throw new Error('this setup explains terms: it needs a term lookup');
  if (conf.evidence && !evidence)
    throw new Error('this setup gives evidence from outside the book: it needs its lookup');
  const o = { ...DEFAULT_CARD_OPTIONS, ...options, ideas: !!conf.ideas };
  // Ideas first: a refused card is written again once.
  if (conf.ideas) o.rewriteRounds = Math.min(1, o.rewriteRounds);
  const asked: Asked[] = [];
  const dd: EngineDeps = {
    ...d,
    onAsk: (a) => {
      asked.push(a);
      d.onAsk?.(a);
    },
  };
  const book = new CardBook(b.script, b.lang);
  const windows = chapterWindows(book, conf.windowChars ?? o.windowChars)
    .map((w) => w.filter((c) => !o.onlyChapters || o.onlyChapters.includes(c)))
    .filter((w) => w.length);
  const refusals: CardRunReport['refusals'] = [];
  const leftOut: LeftOut[] = [];

  // 1. Read: every reader, side by side. A reader that refuses is out for the whole book.
  const read: Record<string, ReadCheck & { windowsUnusable: number; secondLook: number }> = {};
  const roles: ModelRole[] = [];
  await Promise.all(
    conf.read.map(async (role) => {
      try {
        read[role] = await readBook(dd, b, book, windows, role, o, progress);
        roles.push(role);
      } catch (e) {
        if (e instanceof Refused) refusals.push({ stage: e.stage, model: e.model });
        else throw e;
      }
    }),
  );
  if (!roles.length)
    throw new Refused(READ_SPEC.stage, conf.read.map((r) => modelOfRole(r)).join(', '));
  roles.sort((x, y) => conf.read.indexOf(x) - conf.read.indexOf(y));
  for (const r of roles) leftOut.push(...read[r].leftOut);

  // 2. Cross-check.
  const reasons = new Map<string, string>();
  const checkerOf = (reader: ModelRole): ModelRole =>
    roles.length === 2 ? roles.find((r) => r !== reader)! : (conf.factChecker ?? reader);
  let cross;
  if (roles.length === 2) {
    const [ra, rb] = roles;
    const A = read[ra].facts;
    const B = read[rb].facts;
    const pairs: { a: string; b: string }[] = [];
    const parts = windows
      .map((w, i) => {
        const inW = new Set(w);
        return {
          key: `${b.key}|${ra}+${rb}|w${o.windowChars}.${i}`,
          a: A.filter((x) => inW.has(x.chapter)),
          b: B.filter((x) => inW.has(x.chapter)),
        };
      })
      .filter((p) => p.a.length && p.b.length);
    let done = 0;
    if (parts.length) progress('pairing the two readers’ facts', 0, parts.length);
    await Promise.all(
      parts.map(async (p) => {
        const m = await ask(dd, PAIR_SPEC, conf.pairer!, p.key, pairEvidence(b.title, p.a, p.b));
        progress('pairing the two readers’ facts', ++done, parts.length);
        pairs.push(
          ...cleanPairs(
            (usable(m, PAIR_SPEC.stage) as { pairs: { a: string; b: string }[] }).pairs,
            p.a,
            p.b,
          ),
        );
      }),
    );
    const pb = new Set(pairs.map((p) => p.b));
    const [va, vb] = await Promise.all([
      support(dd, b, book, A, rb, `${rb}-checks-${ra}`, o, refusals, progress, reasons),
      support(
        dd,
        b,
        book,
        B.filter((x) => !pb.has(x.id)),
        ra,
        `${ra}-checks-${rb}`,
        o,
        refusals,
        progress,
        reasons,
      ),
    ]);
    const vb2 = await support(
      dd,
      b,
      book,
      secondWordings(B, pairs, va),
      ra,
      `${ra}-checks-${rb}-again`,
      o,
      refusals,
      progress,
    );
    cross = crossChecked(A, B, pairs, new Map([...va, ...vb, ...vb2]));
  } else {
    const [r] = roles;
    const A = read[r].facts;
    cross = crossChecked(
      A,
      [],
      [],
      await support(
        dd,
        b,
        book,
        A,
        checkerOf(r),
        `${checkerOf(r)}-checks-${r}`,
        o,
        refusals,
        progress,
        reasons,
      ),
    );
  }
  // Refused facts are worded again by the reader that gave them, before they are left out.
  const again = await Promise.all(
    roles.map((r) => {
      const mine = new Set(read[r].facts.map((x) => x.id));
      return rewordRefused(
        dd,
        b,
        book,
        cross.refused.map((x) => x.fact).filter((x) => mine.has(x.id)),
        reasons,
        r,
        checkerOf(r),
        `${checkerOf(r)}-checks-${r}`,
        o,
        refusals,
        progress,
      );
    }),
  );
  const rewordings = again.flatMap((x) => x.rewordings);
  const saved = new Set(again.flatMap((x) => [...x.saved]));
  const savedLines = new Set(cross.refused.filter((x) => saved.has(x.fact.id)).map((x) => x.left));
  leftOut.push(...cross.leftOut.filter((l) => !savedLines.has(l)));
  for (const x of again.flatMap((y) => y.lost))
    leftOut.push({
      step: 'cross-check',
      why: "part of a refused fact: the check found the book doesn't say it, worded again too",
      text: x.text,
      back: x.quote,
      chapter: x.chapter,
    });
  let facts = inBookOrder([...cross.facts, ...again.flatMap((x) => x.facts)]);
  const lunaFacts = facts.length;

  // 2b. The second check: every checked fact against its whole chapter.
  let standing: CardRunReport['standing'] = {
    checked: 0,
    off: 0,
    statements: 0,
    kept: 0,
    saved: 0,
    unnamed: 0,
  };
  if (conf.standing && facts.length) {
    const r = await checkStanding(
      dd,
      b,
      book,
      facts,
      roles[0],
      // A reader that was left out gives way to the one that read; any other model checks itself.
      conf.read.includes(conf.standing) && !roles.includes(conf.standing)
        ? roles[0]
        : conf.standing,
      checkerOf(roles[0]),
      `${checkerOf(roles[0])}-checks-${roles[0]}`,
      o,
      refusals,
      progress,
    );
    facts = r.facts;
    standing = r.counts;
    rewordings.push(...r.rewordings);
    leftOut.push(...r.leftOut);
  }

  // 3. Write. A writer that is a reader that refused is replaced by the reader that is left.
  const writer =
    conf.read.includes(conf.writer) && !roles.includes(conf.writer) ? roles[0] : conf.writer;
  const written = await writeFacts(
    dd,
    b,
    book,
    o.until === 'facts' ? [] : facts,
    writer,
    `${tag}|${roles.join('+')}`,
    o,
    progress,
  );
  const code = checkWritten(written.answers, facts, book, b, o);
  leftOut.push(...code.leftOut);

  // 3b. What a fact says that no card asks gets its cards.
  let cover: CardRunReport['cover'] = { facts: 0, missing: 0, cards: 0 };
  if (conf.cover && code.cards.length) {
    const more = await coverFacts(
      dd,
      b,
      book,
      code.cards,
      facts,
      conf.cover,
      writer,
      `${tag}|${roles.join('+')}`,
      o,
      refusals,
      progress,
    );
    code.cards.push(...more.cards);
    leftOut.push(...more.leftOut);
    cover = more.counts;
  }

  // 4. The cards' checks, by the checker (the writer checks its own when the checker refused to read).
  const checker =
    conf.read.includes(conf.checker) && !roles.includes(conf.checker) ? roles[0] : conf.checker;
  const toCheck = o.until ? [] : code.cards;
  const { decided, other, verdicts, chapterVerdicts } = await checkCards(
    dd,
    b,
    book,
    toCheck,
    facts,
    checker,
    `${tag}|${roles.join('+')}|${checker}`,
    o,
    refusals,
    progress,
    o.ideas,
  );

  // 5. Refused cards are written again before they are left out.
  const second = await rewriteRefused(
    dd,
    b,
    book,
    decided.refused,
    decided.kept,
    facts,
    writer,
    checker,
    `${tag}|${roles.join('+')}|${checker}`,
    o,
    refusals,
    progress,
  );
  const savedCards = new Set(
    decided.refused.filter((x) => second.saved.has(x.card.id)).map((x) => x.left),
  );
  leftOut.push(...decided.leftOut.filter((l) => !savedCards.has(l)));
  leftOut.push(...second.lost.map((x) => x.left));
  let kept = [...decided.kept, ...second.cards].sort(
    (x, y) => x.chapter - y.chapter || x.position - y.position,
  );

  // 6. The worth check: each kept card read alone; one with a fault is written again. A card with
  // no verdict is not kept.
  const worth: CardRunReport['worth'] = {
    judged: 0,
    removed: 0,
    noVerdict: 0,
    repeats: 0,
    notRepeats: 0,
    cleared: 0,
    faulted: 0,
    mended: 0,
  };
  /** The last word of the book check on each card, for the quote it shows. */
  const last = new Map([...verdicts, ...chapterVerdicts, ...second.verdicts]);
  const rewrites = [...second.rewrites];
  const inOrder = (cards: Card[]) =>
    [...cards].sort((x, y) => x.chapter - y.chapter || x.position - y.position);
  const worthwhile = async (cards: Card[], standing: Card[], at: string): Promise<Card[]> => {
    if (!conf.worth || !cards.length) return cards;
    const r = await worthKnowing(
      dd,
      b,
      book,
      cards,
      standing,
      facts,
      { judge: conf.worth, writer, checker },
      at,
      o,
      worth,
      refusals,
      progress,
    );
    for (const [id, v] of r.verdicts) last.set(id, v);
    rewrites.push(...r.rewrites);
    leftOut.push(...r.leftOut);
    worth.removed += r.leftOut.length;
    return r.cards;
  };
  kept = inOrder(await worthwhile(kept, [], `${tag}|${roles.join('+')}`));

  // 6'. What follows the ideas: missing points, the questions the cards raise, and the actions.
  const apply: CardRunReport['apply'] = { given: 0, quoted: 0, kept: 0 };
  const more: CardRunReport['more'] = {
    open: 0,
    points: 0,
    questions: 0,
    unanswered: [],
    answers: 0,
    kept: 0,
  };
  const actions: ActionReport = { given: 0, inBook: 0, kept: 0 };
  if (conf.apply && facts.length && !o.until) {
    const at = `${tag}|${roles.join('+')}|more`;
    const r = await writeFollowUps(
      dd,
      b,
      book,
      kept,
      facts,
      {
        writer,
        finder: conf.search ?? conf.apply,
        checker: checkerOf(roles[0]),
        standing: conf.standing,
      },
      leftOut,
      at,
      o,
      { more, apply, refusals },
      progress,
    );
    facts = [...facts, ...r.found];
    leftOut.push(...r.leftOut);
    rewordings.push(...r.rewordings);
    const first = await checkCards(
      dd,
      b,
      book,
      r.cards,
      facts,
      checker,
      `${at}|${checker}`,
      o,
      refusals,
      progress,
      true,
    );
    const again = await rewriteRefused(
      dd,
      b,
      book,
      first.decided.refused,
      [...kept, ...first.decided.kept],
      facts,
      writer,
      checker,
      `${at}|${checker}`,
      o,
      refusals,
      progress,
    );
    for (const m of [first.verdicts, first.chapterVerdicts, again.verdicts])
      for (const [id, v] of m) last.set(id, v);
    rewrites.push(...again.rewrites);
    leftOut.push(
      ...first.decided.refused.filter((x) => !again.saved.has(x.card.id)).map((x) => x.left),
      ...again.lost.map((x) => x.left),
    );
    const added = await worthwhile([...first.decided.kept, ...again.cards], kept, at);
    more.kept = added.length;
    const acted = await addActions(
      dd,
      b,
      book,
      inOrder([...kept, ...added]),
      facts,
      { writer, checker },
      at,
      o,
      actions,
      refusals,
      progress,
    );
    kept = acted.cards;
    leftOut.push(...acted.leftOut);
  }

  const finishing = await explainCards(
    dd,
    b,
    book,
    kept,
    conf,
    { lookup, evidence },
    `${tag}|${roles.join('+')}`,
    o,
    refusals,
    progress,
  );
  kept = finishing.cards;
  leftOut.push(...finishing.leftOut);
  // A term's own card gets what to do with it too, when the book says and no card asks.
  const ownActed = await addActions(
    dd,
    b,
    book,
    finishing.own,
    facts,
    { writer, checker },
    `${tag}|own`,
    o,
    actions,
    refusals,
    progress,
    kept,
  );
  const own = ownActed.cards;
  leftOut.push(...ownActed.leftOut);
  const quoted = withShownQuotes(book, kept, facts, (id) => last.get(id), o.minQuoteForm);

  return {
    facts,
    cards: withPages(
      book,
      o.until === 'cards' ? code.cards : [...quoted.cards, ...own],
      o.pageChars,
      b.printedPages,
    ),
    leftOut,
    rewordings,
    rewrites,
    asked,
    report: {
      setup: tag,
      options: o,
      chapters: book.chapters.length,
      characters: book.characters,
      windows: windows.length,
      read: Object.fromEntries(
        roles.map((r) => [
          r,
          {
            model: modelOfRole(r),
            extracted: read[r].extracted,
            quoteNotFound: read[r].quoteNotFound,
            facts: read[r].facts.length,
            missedChapters: read[r].missedChapters,
            windowsUnusable: read[r].windowsUnusable,
            secondLook: read[r].secondLook,
            nothing: read[r].nothing,
            notContent: read[r].notContent,
          },
        ]),
      ),
      cross: {
        confirmed: cross.confirmed,
        confirmedFirst: cross.confirmedFirst,
        confirmedSecond: cross.confirmedSecond,
        confirmedOut: cross.confirmedOut,
        checked: cross.checked,
        supported: cross.supported,
        partly: cross.partly,
        notSupported: cross.notSupported,
        noVerdict: cross.noVerdict,
        facts: facts.length,
      },
      reworded: {
        refused: cross.refused.length,
        statements: rewordings.reduce((n, x) => n + x.became.length, 0),
        supported: lunaFacts - cross.facts.length,
        saved: saved.size,
      },
      standing,
      cover,
      worth,
      more,
      actions,
      apply,
      terms: finishing.terms,
      evidence: finishing.evidence,
      written: {
        requests: written.requests,
        unusable: written.unusable,
        cards: code.written,
        noCard: code.noCard,
        unusedFacts: code.unused.length,
        passedCode: code.cards.length,
        examplesCleared: code.examplesCleared,
      },
      checked: {
        answered: other.size,
        judged: verdicts.size,
        rechecked: decided.rechecked,
        recheckedKept: decided.recheckedKept,
        extrasCleared: decided.extrasCleared,
      },
      rewritten: {
        refused: decided.refused.length,
        cards: second.rewrites.reduce((n, x) => n + x.became.length, 0),
        kept: second.cards.length,
        saved: second.saved.size,
      },
      kept: kept.length + own.length,
      quotesShown: quoted.shown,
      leftOut: leftOut.length,
      refusals,
    },
  };
}

/**
 * A passage named by its first and last words, as the book has it. One that cannot be found keeps
 * the words given, so that it is left out as a quote that is not in the book.
 */
export function passageOf(
  book: CardBook,
  chapter: number,
  from: string,
  to: string,
  minForm: number,
  maxChars = 1200,
): RawFact {
  const raw = (quote: string): RawFact => ({
    kind: 'finding',
    topic: '',
    importance: 2,
    text: quote,
    quote,
  });
  const start = book.find(from, Math.min(minForm, 8), chapter);
  if (!start || start.chapter !== chapter) return raw(to ? `${from} … ${to}` : from);
  if (!to) return raw(start.text);
  const end = book.findFrom(to, 4, start.position);
  if (!end || end.chapter !== chapter || end.end < start.end || end.end - start.start > maxChars)
    return raw(`${from} … ${to}`);
  return raw(book.chapters[chapter].text.slice(start.start, end.end));
}

/**
 * One pass per chapter (the price target of 2026-12-28): the writer reads a chapter and gives its
 * cards with the passages they rest on, in one request. The passages are found in the book by the
 * program, each passage's statement and each finished card are checked against the book by the
 * fact checker, and the terms and evidence follow as in every other setup.
 */
export async function runOnePass(
  d: EngineDeps,
  b: CardBookInput,
  conf: CardSetupConf,
  tag: string,
  options: Partial<CardOptions> = {},
  progress: Progress = () => {},
  lookup: TermLookup | null = null,
  evidence: EvidenceLookup | null = null,
): Promise<CardRun> {
  if (conf.terms && !lookup) throw new Error('this setup explains terms: it needs a term lookup');
  if (conf.evidence && !evidence)
    throw new Error('this setup gives evidence from outside the book: it needs its lookup');
  const o = { ...DEFAULT_CARD_OPTIONS, ...options, ideas: true };
  const asked: Asked[] = [];
  const dd: EngineDeps = {
    ...d,
    onAsk: (a) => {
      asked.push(a);
      d.onAsk?.(a);
    },
  };
  const book = new CardBook(b.script, b.lang);
  const chapters = chapterWindows(book, 1)
    .flat()
    .filter((c) => !o.onlyChapters || o.onlyChapters.includes(c));
  const writer = conf.writer;
  const checker = conf.factChecker ?? writer;
  const refusals: CardRunReport['refusals'] = [];
  const leftOut: LeftOut[] = [];

  // 1. One request per chapter. With remarks, the first is asked alone: the others reuse its start.
  let done = 0;
  const step = `reading and writing (${writer})`;
  progress(step, 0, chapters.length);
  const one = async (ch: number): Promise<{ ch: number; a: OnePassAnswer }> => {
    const a = await ask(dd, ONE_PASS_SPEC, writer, `${b.key}|${tag}#${ch}`, {
      ...readChapterEvidence(b, book, ch),
      remarks: o.remarks,
    });
    progress(step, ++done, chapters.length);
    if (a.state === 'blocked') throw new Refused(ONE_PASS_SPEC.stage, a.model);
    return { ch, a: usable(a, ONE_PASS_SPEC.stage) as unknown as OnePassAnswer };
  };
  const alone = o.remarks.length && chapters.length > 1 ? [await one(chapters[0])] : [];
  const raws = [...alone, ...(await Promise.all(chapters.slice(alone.length).map(one)))];

  // 2. The passages: found in the book by the program, their statements checked by the checker.
  const read = checkRead(
    writer,
    modelOfRole(writer),
    book,
    [
      {
        chapters: raws.map((r) => ({
          chapter: r.ch,
          none: '' as NoItems,
          items: r.a.facts.map((f) => passageOf(book, r.ch, f.from, f.to, o.minQuoteForm)),
        })),
      },
    ],
    new Map(),
    o.minQuoteForm,
    chapters,
  );
  leftOut.push(...read.leftOut);
  // A passage is the book's own words, taken by the program: there is no statement of it to check.
  const facts = inBookOrder(read.facts);

  // 3. The cards, with the code checks every written card gets. "f3" is the chapter's third passage.
  const idOf = (ch: number, name: string): string => {
    const m = /^f?(\d+)$/i.exec(name.trim());
    return m ? `${writer}:${ch}:${Number(m[1]) - 1}` : name;
  };
  const extra = new Map<string, { action: string; caution: string }>();
  const answers: WriteAnswer[] = raws.map((r) => ({
    cards: r.a.cards.map((c) => {
      extra.set(`${c.front}\n${c.back}`, { action: c.action, caution: c.caution });
      return {
        ...c,
        cites: c.cites.map((x) => idOf(r.ch, x)),
        quote_from: idOf(r.ch, c.quote_from),
      };
    }),
    no_card: [],
  }));
  for (const r of raws)
    for (const n of r.a.no_card)
      leftOut.push({
        step: 'writer',
        why: `the writer made no card: ${n.reason || 'no reason given'}`,
        text: n.id,
        back: '',
        chapter: r.ch,
      });
  const code = checkWritten(answers, facts, book, b, o);
  leftOut.push(...code.leftOut.filter((l) => l.step !== 'writer'));
  const written = code.cards.map((c) => {
    const x = extra.get(`${c.front}\n${c.back}`);
    return { ...c, action: x?.action ?? '', ...(x?.caution ? { caution: x.caution } : {}) };
  });

  // 4. Each finished card against the book: what it says as one claim, what it tells the reader to
  // do or beware as another, so that a wrong action costs the action and not the card.
  const byId = new Map(facts.map((f) => [f.id, f]));
  const claims: Fact[] = written.flatMap((c, i) => {
    const cited = c.cites.map((id) => byId.get(id)).filter((f): f is Fact => !!f);
    if (!cited.length) return [];
    return [
      {
        ...cited[0],
        id: `card:${i}`,
        text: [`To the question "${c.front}" the answer is: ${c.back}`, c.context]
          .filter(Boolean)
          .join(' '),
        quote: cited.map((f) => f.quote).join(' … '),
        start: Math.min(...cited.filter((f) => f.chapter === cited[0].chapter).map((f) => f.start)),
        end: Math.max(...cited.filter((f) => f.chapter === cited[0].chapter).map((f) => f.end)),
      },
    ].flatMap((f) =>
      c.action || c.caution
        ? [
            f,
            {
              ...f,
              id: `act:${i}`,
              text: [
                c.action ? `The book advises the reader: ${c.action}` : '',
                c.caution ? `The book warns: ${c.caution}` : '',
              ]
                .filter(Boolean)
                .join(' '),
            },
          ]
        : [f],
    );
  });
  const off = new Map<string, string>();
  const said = await support(
    dd,
    b,
    book,
    claims,
    checker,
    `${checker}-checks-cards-one`,
    o,
    refusals,
    progress,
    off,
    true,
  );
  const kept: Card[] = [];
  written.forEach((c, i) => {
    if (said.get(`card:${i}`) === 'supported') {
      if (!(c.action || c.caution) || said.get(`act:${i}`) === 'supported') return kept.push(c);
      leftOut.push({
        step: 'action',
        why: `the check found the book doesn't advise it: ${off.get(`act:${i}`) ?? 'no verdict'}`,
        text: c.front,
        back: [c.action, c.caution].filter(Boolean).join(' / '),
        chapter: c.chapter,
      });
      const { caution: _c, ...rest } = c;
      return kept.push({ ...rest, action: '' });
    }
    leftOut.push({
      step: 'judge',
      why: `the check found the card says what the book doesn't: ${off.get(`card:${i}`) ?? 'no verdict'}`,
      text: c.front,
      back: c.back,
      chapter: c.chapter,
    });
  });

  // 5. Terms and evidence, as in every setup.
  const finishing = await explainCards(
    dd,
    b,
    book,
    kept,
    // "until cards": the idea cards alone, without the words and the evidence.
    o.until ? { ...conf, terms: undefined, evidence: undefined } : conf,
    { lookup, evidence },
    `${tag}|${writer}`,
    o,
    refusals,
    progress,
  );
  leftOut.push(...finishing.leftOut);
  const none = { checked: 0, off: 0, statements: 0, kept: 0, saved: 0, unnamed: 0 };
  return {
    facts,
    cards: withPages(book, [...finishing.cards, ...finishing.own], o.pageChars, b.printedPages),
    leftOut,
    rewordings: [],
    rewrites: [],
    asked,
    report: {
      setup: tag,
      options: o,
      chapters: book.chapters.length,
      characters: book.characters,
      windows: chapters.length,
      read: {
        [writer]: {
          model: modelOfRole(writer),
          extracted: read.extracted,
          quoteNotFound: read.quoteNotFound,
          facts: read.facts.length,
          missedChapters: [],
          windowsUnusable: 0,
          secondLook: 0,
          nothing: [],
          notContent: [],
        },
      },
      cross: {
        confirmed: 0,
        confirmedFirst: 0,
        confirmedSecond: 0,
        confirmedOut: 0,
        checked: 0,
        supported: 0,
        partly: 0,
        notSupported: 0,
        noVerdict: 0,
        facts: facts.length,
      },
      reworded: { refused: 0, statements: 0, supported: 0, saved: 0 },
      standing: none,
      cover: { facts: 0, missing: 0, cards: 0 },
      worth: {
        judged: 0,
        removed: 0,
        noVerdict: 0,
        repeats: 0,
        notRepeats: 0,
        cleared: 0,
        faulted: 0,
        mended: 0,
      },
      more: { open: 0, points: 0, questions: 0, unanswered: [], answers: 0, kept: 0 },
      actions: {
        given: written.filter((c) => c.action).length,
        inBook: kept.filter((c) => c.action).length,
        kept: kept.filter((c) => c.action).length,
      },
      apply: { given: 0, quoted: 0, kept: 0 },
      terms: finishing.terms,
      evidence: finishing.evidence,
      written: {
        requests: raws.length,
        unusable: 0,
        cards: code.written,
        noCard: raws.reduce((n, r) => n + r.a.no_card.length, 0),
        unusedFacts: code.unused.length,
        passedCode: code.cards.length,
        examplesCleared: code.examplesCleared,
      },
      checked: {
        answered: 0,
        judged: claims.length,
        rechecked: 0,
        recheckedKept: 0,
        extrasCleared: 0,
      },
      rewritten: { refused: written.length - kept.length, cards: 0, kept: 0, saved: 0 },
      kept: finishing.cards.length + finishing.own.length,
      quotesShown: 0,
      leftOut: leftOut.length,
      refusals,
    },
  };
}
