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
 * Test-only: `cli cards test-run <epub> --compare <job> --models a,b,…`.
 */
import type { ModelRole } from '../summaries/specs';
import type { Asked, EngineDeps } from '../summaries/engine';
import { CardBook } from './book';
import {
  CARD_SETUPS,
  checkCards,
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

export type CompareJob = 'read' | 'facts' | 'check' | 'write' | 'reword' | 'rewrite' | 'cover';
export const COMPARE_JOBS: CompareJob[] = [
  'read',
  'facts',
  'check',
  'write',
  'reword',
  'rewrite',
  'cover',
];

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
): Promise<unknown> {
  const label = `compare|${model}`;
  const facts = input.facts ?? [];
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
        const result = await one(own, b, book, job, model, input, o, refusals, progress);
        return { model, error: null, result, refusals, asked };
      } catch (e) {
        // A run stopped from outside (the budget) stops them all.
        if (!['Refused', 'Unusable'].includes((e as Error).constructor.name)) throw e;
        return { model, error: (e as Error).message, result: null, refusals, asked };
      }
    }),
  );
}
