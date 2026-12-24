/**
 * The picture reader's pass (2026-12-23, src/pages/page-service.ts): one entry while books wait
 * to have their pages looked at. It waits on nothing: a count that stands still has stalled.
 */
import { registerProgressSource } from '../registry';

let provider: (() => { done: number; total: number } | null) | null = null;

/** Set by the server's start (null: no pass on this server). */
export function setPagesProgress(p: (() => { done: number; total: number } | null) | null): void {
  provider = p;
}

registerProgressSource({
  id: 'book-pages',
  tables: [],
  list() {
    if (!provider) return [];
    let p: { done: number; total: number } | null;
    try {
      p = provider();
    } catch {
      return [];
    }
    if (!p || p.done >= p.total) return [];
    return [
      {
        key: 'pages:pass',
        title: 'Looking at each book’s pages',
        link: '/settings?tab=setup',
        step: 'reading books',
        part: null,
        done: p.done,
        total: p.total,
        wait: null,
      },
    ];
  },
});
