/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * What waits for the user in one Calibre library (the cleanup page's "Needs you", redesign
 * 2026-12-26): each question with the step that explains it and what stays as it is meanwhile.
 * Counts only: every one is the total of a list its step shows. A count that can't be read is 0
 * (its step still shows the list's own error).
 */
import type { CleanupApi, CleanupLibrarySummary } from './cleanup-api';
import type { FormatsStatus } from './formats-text';
import { formatsWaiting } from './job-states';
import type { SeriesPairsStatus } from './series-pairs-text';

export interface Need {
  /** The step whose panel holds the list (a key of STEP). */
  step: string;
  count: number;
  title: string;
  until: string;
}

async function total(ask: () => Promise<unknown>, pick: (r: never) => unknown): Promise<number> {
  try {
    const v = pick((await ask()) as never);
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

const listTotal = (r: { total: number }) => r.total;

/**
 * @param arrivalReviews the new books left for the user (the daily run's own count)
 * @param primaryApi the first library's client: the move by language is run from it
 * @param jobs the two jobs' own status when the page already holds it (asked for here otherwise);
 *   their counts are the ones their rows and panels show
 */
export async function needsOf(
  api: CleanupApi,
  library: CleanupLibrarySummary,
  primaryApi: CleanupApi,
  arrivalReviews: number,
  jobs?: { sp: SeriesPairsStatus | null; fm: FormatsStatus | null }
): Promise<Need[]> {
  const passes = library.rules.passes;
  const has3 = library.rules.stages.includes(3);
  const [pairs3, moveHeld, langReview, editions, seriesPairs, nearCopies] = await Promise.all([
    has3 ? total(() => api.stage3Pairs('review', { limit: 1 }), listTotal) : 0,
    passes && library.primary ? total(() => api.moveHeld(null, 0, 1), listTotal) : 0,
    passes && library.primary ? total(() => primaryApi.langMoveReview(null, 0, 1), listTotal) : 0,
    passes ? total(() => api.sharedIdsEditions(0, 1), listTotal) : 0,
    passes
      ? total(
          () => (jobs ? Promise.resolve(jobs.sp) : api.seriesPairs()),
          (r: SeriesPairsStatus | null) => r?.progress?.counts?.review
        )
      : 0,
    passes
      ? total(
          () => (jobs ? Promise.resolve(jobs.fm) : api.formats()),
          (r: FormatsStatus | null) => (r ? formatsWaiting(r) : 0)
        )
      : 0
  ]);
  return [
    {
      step: 'compare',
      count: arrivalReviews,
      title: 'New books to look at',
      until: 'Until you decide, they are not added.'
    },
    {
      step: 's3',
      count: pairs3,
      title: 'Same text: which copy stays?',
      until: 'Until you decide, both copies stay.'
    },
    {
      step: 'mv',
      count: moveHeld,
      title: 'Manga held back',
      until: 'Until you decide, they stay in this library.'
    },
    {
      step: 'lm',
      count: langReview,
      title: 'Books that may be English',
      until: 'Until you decide, they stay in this library.'
    },
    {
      step: 'sid',
      count: editions,
      title: 'Two editions sharing an id',
      until: 'Until you choose, both books keep the id.'
    },
    {
      step: 'sp',
      count: seriesPairs,
      title: 'Series under two names',
      until: 'Until you decide, they stay two series.'
    },
    {
      step: 'fm',
      count: nearCopies,
      title: 'Near copies of EPUB books',
      until: 'Until you decide, both books stay.'
    }
  ].filter((x) => x.count > 0);
}

/** A library's line under its name: "55,472 books · running now · 1 stopped · 4 questions". */
export function libraryLine(
  books: number,
  state: { running: boolean; stopped: number; questions: number } | undefined
): string {
  const parts = [`${books.toLocaleString('en-US')} ${books === 1 ? 'book' : 'books'}`];
  if (state?.running) parts.push('running now');
  if (state?.stopped) parts.push(`${state.stopped.toLocaleString('en-US')} stopped`);
  if (state?.questions)
    parts.push(
      `${state.questions.toLocaleString('en-US')} ${state.questions === 1 ? 'question' : 'questions'}`
    );
  return parts.join(' · ');
}
