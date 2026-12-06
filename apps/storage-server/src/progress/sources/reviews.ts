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
  /** "What readers say" read-ahead (null: off on this server). */
  readersSay?: {
    on: boolean;
    listed: number;
    done: number;
    open: number;
    wait: string | null;
    waitKind: string | null;
  } | null;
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
    const out: ProgressEntry[] = [];
    const rs = p.readersSay;
    if (rs && rs.on && rs.listed > 0 && rs.done < rs.listed) {
      const limit = rs.waitKind === 'limit_reached' || rs.waitKind === 'no_limit';
      out.push({
        key: 'reviews:readers-say',
        title: 'Writing review summaries ahead',
        link: '/settings?tab=library',
        step: 'read ahead',
        part: null,
        done: rs.done,
        total: rs.listed,
        marks: [rs.open],
        wait: limit
          ? { reason: 'ai_limit', text: rs.wait ?? 'The monthly AI limit' }
          : rs.wait
            ? { reason: 'recorded', text: rs.wait }
            : rs.open > 0
              ? { reason: 'ai', text: 'Its questions are out at the AI provider’s batch' }
              : null,
      });
    }
    if (!p.aheadOn || p.listed === 0 || p.fresh >= p.listed) return out;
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
    return [entry, ...out];
  },
});
