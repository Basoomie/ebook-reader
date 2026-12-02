/**
 * Book reviews' read-ahead (2026-12-02): one entry while books on the list wait for their
 * 読書メーター reviews. Its pages wait behind the cleanup in the fetch queue (need 'fetch'), so a
 * stuck queue alerts once, there. The service registers its progress here when it starts.
 */
import { registerProgressSource } from '../registry';
import type { ProgressEntry } from '../types';

export interface ReadAheadProgress {
  aheadOn: boolean;
  listed: number;
  fresh: number;
  waiting: number;
}

let provider: (() => ReadAheadProgress) | null = null;

/** Set by BookReviews (null: no reviews on this server). */
export function setReviewsProgress(p: (() => ReadAheadProgress) | null): void {
  provider = p;
}

registerProgressSource({
  id: 'book-reviews',
  tables: [],
  list() {
    if (!provider) return [];
    let p: ReadAheadProgress;
    try {
      p = provider();
    } catch {
      return [];
    }
    if (!p.aheadOn || p.listed === 0 || p.fresh >= p.listed) return [];
    const entry: ProgressEntry = {
      key: 'reviews:ahead',
      title: 'Reading 読書メーター reviews ahead',
      link: '/settings?tab=library',
      step: 'read ahead',
      part: null,
      done: p.fresh,
      total: p.listed,
      wait:
        p.waiting > 0
          ? { reason: 'fetch', text: 'Its pages wait in the fetch queue, behind the cleanup' }
          : null,
      needs: ['fetch'],
    };
    return [entry];
  },
});
