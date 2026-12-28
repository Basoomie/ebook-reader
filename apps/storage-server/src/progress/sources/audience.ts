/** Whom the books are for (audience/service.ts): one entry while saved store pages are read. */
import { registerProgressSource } from '../registry';

type Progress = { done: number; total: number } | null;
let provider: (() => Progress) | null = null;

/** Set by Audience (null: not running). */
export function setAudienceProgress(p: (() => Progress) | null): void {
  provider = p;
}

registerProgressSource({
  id: 'audience',
  tables: [],
  list() {
    const p = provider?.() ?? null;
    if (!p) return [];
    return [
      {
        key: 'audience',
        title: 'Working out whom the books are for',
        link: '/library',
        step: 'read the saved store pages',
        part: null,
        done: p.done,
        total: p.total,
        wait: null,
      },
    ];
  },
});
