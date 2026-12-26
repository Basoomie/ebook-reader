/**
 * Anki cards from a book, comparing models on one job at a time (docs/design/anki-cards.md
 * "Comparing the models"): each model gets the same input and is asked through the engine's own
 * steps, so what is compared is what a full run would do with that model in that job.
 *
 *   read   the given chapters into facts (the quote check included)
 *   facts  checks given facts against the book (passage, then chapter)
 *   check  checks given cards (answers, judges, judges again against the chapter)
 *   write  given facts into cards (the code checks included)
 *   reword  given refused facts again (`off`: what was off), checked by the setup "best"'s fact checker
 *   rewrite  given refused cards again (`off`: what was off; `kept`: the cards that exist), checked by the setup "best"'s checker
 *   cover  what the given facts say that none of the given cards asks, and the setup "best"'s writer's cards for it
 *
 * The jobs of the setup "ideas" (docs/design/anki-cards.md "Comparing models for the current way"):
 *   ideas    given facts into one card per idea (the code checks included)
 *   stand    checks given facts a second time against their whole chapter (gives what it found off)
 *   worth    judges given cards, group by group, each group with the reader's marks it is given
 *   apply    looks in the whole book for what the given questions ask (the quote check included)
 *   terms    lists the given cards' terms and words their meanings, checked by the setup's own checker
 *   actions  writes the given cards' action lines, checked by the setup's own checker
 *   notes    reads the reader's notes on the given cards into asks
 *
 * Test-only: `cli cards test-run <epub> --compare <job> --models a,b,…`.
 */
import type { ModelRole } from '../summaries/specs';
import type { Asked, EngineDeps } from '../summaries/engine';
import { CardBook } from './book';
import {
  CARD_SETUPS,
  addActions,
  checkCards,
  explainTerms,
  findApplied,
  judgeWorth,
  readNotes,
  stand,
  readBook,
  coverFacts,
  rewordRefused,
  rewriteRefused,
  support,
  writeFacts,
  type CardBookInput,
  type CardRunReport,
} from './engine';
import { checkWritten, type CardOptions } from './pipeline';
import type { Progress } from './ask-all';
import type { Card, Fact } from './types';
import type { OpenQuestion, Remark, WorthCard } from './specs';
import type { TermLookup } from './terms';

export type CompareJob =
  | 'read'
  | 'facts'
  | 'check'
  | 'write'
  | 'reword'
  | 'rewrite'
  | 'cover'
  | 'ideas'
  | 'stand'
  | 'worth'
  | 'apply'
  | 'terms'
  | 'actions'
  | 'notes';
export const COMPARE_JOBS: CompareJob[] = [
  'read',
  'facts',
  'check',
  'write',
  'reword',
  'rewrite',
  'cover',
  'ideas',
  'stand',
  'worth',
  'apply',
  'terms',
  'actions',
  'notes',
];
/** What a job's input must hold. */
export const COMPARE_NEEDS: Record<CompareJob, keyof CompareInput> = {
  read: 'chapters',
  facts: 'facts',
  check: 'cards',
  write: 'facts',
  reword: 'facts',
  rewrite: 'cards',
  cover: 'cards',
  ideas: 'facts',
  stand: 'facts',
  worth: 'groups',
  apply: 'questions',
  terms: 'cards',
  actions: 'cards',
  notes: 'notes',
};

export interface CompareInput {
  /** read: the chapters, each asked on its own. */
  chapters?: number[];
  /** facts, write, reword: the facts; check: the facts the cards cite. */
  facts?: Fact[];
  /** check, rewrite: the cards. */
  cards?: Card[];
  /** rewrite: the cards that exist beside the refused ones. */
  kept?: Card[];
  /** rewrite: stop before the card check (the new cards are only written and code-checked). */
  noCheck?: boolean;
  /** reword, rewrite: per fact or card id, what the check found off. */
  off?: Record<string, string>;
  /** worth: the cards in groups, each with the reader's marks that group is given. */
  groups?: { name: string; cards: WorthCard[]; remarks: Remark[] }[];
  /** apply: per chapter index, the questions looked for in the whole book. */
  questions?: Record<string, OpenQuestion[]>;
  /** notes: the reader's note on each card. */
  notes?: { card: Card; note: string; removed?: boolean }[];
}

export interface Compared {
  model: string;
  /** Why the model gave no result (a refusal, no usable answer). */
  error: string | null;
  result: unknown;
  refusals: CardRunReport['refusals'];
  asked: Asked[];
}

async function one(
  d: EngineDeps,
  b: CardBookInput,
  book: CardBook,
  job: CompareJob,
  model: ModelRole,
  input: CompareInput,
  o: CardOptions,
  refusals: CardRunReport['refusals'],
  progress: Progress,
  lookup: TermLookup | null,
): Promise<unknown> {
  const label = `compare|${model}`;
  const facts = input.facts ?? [];
  const ideas = CARD_SETUPS.ideas;
  if (job === 'ideas') {
    const oo = { ...o, ideas: true };
    const w = await writeFacts(d, b, book, facts, model, label, oo, progress);
    return {
      requests: w.requests,
      unusable: w.unusable,
      ...checkWritten(w.answers, facts, book, b, oo),
    };
  }
  // Every fact given got a verdict (else the step stops): what is listed is what was found off.
  if (job === 'stand')
    return {
      checked: facts.map((f) => f.id),
      off: Object.fromEntries(await stand(d, b, book, facts, model, label, o, refusals, progress)),
    };
  if (job === 'worth') {
    const verdicts = [];
    for (const g of input.groups ?? [])
      verdicts.push(
        ...(
          await judgeWorth(
            d,
            b,
            g.cards,
            model,
            `${label}|${g.name}`,
            { ...o, ideas: true, remarks: g.remarks },
            refusals,
            progress,
          )
        ).values(),
      );
    return verdicts;
  }
  if (job === 'apply') {
    const r = await findApplied(
      d,
      b,
      book,
      new Map(Object.entries(input.questions ?? {}).map(([ch, q]) => [Number(ch), q])),
      facts,
      model,
      { ...o, ideas: true },
      refusals,
      progress,
      `${label}|`,
    );
    return r;
  }
  if (job === 'terms') {
    if (!lookup) throw new Error('the terms job needs the look-up of articles');
    return explainTerms(
      d,
      b,
      book,
      input.cards ?? [],
      { definer: model, checker: ideas.terms!.checker },
      lookup,
      label,
      { ...o, ideas: true },
      refusals,
      progress,
    );
  }
  if (job === 'actions') {
    const counts = { given: 0, inBook: 0, kept: 0 };
    const r = await addActions(
      d,
      b,
      book,
      input.cards ?? [],
      facts,
      { writer: model, checker: ideas.checker },
      label,
      { ...o, ideas: true },
      counts,
      refusals,
      progress,
    );
    return { cards: r.cards, leftOut: r.leftOut, counts };
  }
  if (job === 'notes')
    return Object.fromEntries(
      await readNotes(d, b, input.notes ?? [], model, label, refusals, progress),
    );
  if (job === 'read')
    return readBook(
      d,
      b,
      book,
      (input.chapters ?? []).map((c) => [c]),
      model,
      o,
      progress,
    );
  if (job === 'facts')
    return Object.fromEntries(
      await support(d, b, book, facts, model, label, o, refusals, progress),
    );
  if (job === 'check') {
    const r = await checkCards(
      d,
      b,
      book,
      input.cards ?? [],
      facts,
      model,
      label,
      o,
      refusals,
      progress,
    );
    return {
      kept: r.decided.kept.map((c) => c.id),
      leftOut: r.decided.leftOut,
      other: Object.fromEntries(r.other),
      verdicts: Object.fromEntries(r.verdicts),
      chapterVerdicts: Object.fromEntries(r.chapterVerdicts),
    };
  }
  if (job === 'reword') {
    const r = await rewordRefused(
      d,
      b,
      book,
      facts,
      new Map(Object.entries(input.off ?? {})),
      model,
      CARD_SETUPS.best.factChecker!,
      label,
      o,
      refusals,
      progress,
    );
    return { ...r, saved: [...r.saved] };
  }
  if (job === 'rewrite') {
    const cards = input.cards ?? [];
    const r = await rewriteRefused(
      d,
      b,
      book,
      cards.map((card) => {
        const off = input.off?.[card.id] ?? '';
        return { card, off, left: { step: 'judge', why: off, text: card.front } };
      }),
      input.kept ?? [],
      facts,
      model,
      CARD_SETUPS.best.checker,
      label,
      input.noCheck ? { ...o, rewriteRounds: 1, until: 'cards' } : o,
      refusals,
      progress,
    );
    return { cards: r.cards, rewrites: r.rewrites, saved: [...r.saved] };
  }
  if (job === 'cover')
    return coverFacts(
      d,
      b,
      book,
      input.cards ?? [],
      facts,
      model,
      CARD_SETUPS.best.writer,
      label,
      o,
      refusals,
      progress,
    );
  const w = await writeFacts(d, b, book, facts, model, label, o, progress);
  return {
    requests: w.requests,
    unusable: w.unusable,
    ...checkWritten(w.answers, facts, book, b, o),
  };
}

/** Every model on the same job and input, side by side; one that fails doesn't stop the others. */
export async function compareModels(
  d: EngineDeps,
  b: CardBookInput,
  job: CompareJob,
  models: ModelRole[],
  input: CompareInput,
  o: CardOptions,
  progress: Progress = () => {},
  /** terms: where the articles and dictionary entries come from. */
  lookup: TermLookup | null = null,
): Promise<Compared[]> {
  const book = new CardBook(b.script, b.lang);
  return Promise.all(
    models.map(async (model) => {
      const asked: Asked[] = [];
      const refusals: CardRunReport['refusals'] = [];
      const own: EngineDeps = {
        ...d,
        onAsk: (a) => {
          asked.push(a);
          d.onAsk?.(a);
        },
      };
      try {
        const result = await one(own, b, book, job, model, input, o, refusals, progress, lookup);
        return { model, error: null, result, refusals, asked };
      } catch (e) {
        // A run stopped from outside (the budget) stops them all.
        if (!['Refused', 'Unusable'].includes((e as Error).constructor.name)) throw e;
        return { model, error: (e as Error).message, result: null, refusals, asked };
      }
    }),
  );
}
