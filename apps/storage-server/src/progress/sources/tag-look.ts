/** Looking for the user's tags in the books already there (cleanup/stage5/tag-looks.ts). */
import { registerProgressSource } from '../registry';

type Progress = {
  state: string;
  done: number;
  total: number;
  note: string | null;
  at: number;
} | null;
let provider: (() => Progress) | null = null;

export function setTagLookProgress(p: (() => Progress) | null): void {
  provider = p;
}

const STEP: Record<string, string> = {
  choose: 'look through the libraries',
  sites: 'read the free sites',
  ai: 'ask the AI',
  write: 'write each book in Calibre',
  stopping: 'stop',
};

registerProgressSource({
  id: 'tag-look',
  tables: ['tag_looks'],
  list(env) {
    const p = env.cleanupDb ? (provider?.() ?? null) : null;
    if (!p) return [];
    return [
      {
        key: 'tag-look',
        title: 'Looking for tags in your books',
        link: '/cleanup?tab=settings#cleanup-set-tags',
        step: STEP[p.state] ?? p.state,
        part: null,
        done: p.done,
        total: p.total,
        // A provider answers a batch in its own time, and a full limit has its own alert.
        wait:
          p.state === 'ai'
            ? { reason: p.note ? 'recorded' : 'ai', text: p.note ?? 'the AI’s answers' }
            : null,
        needs: p.state === 'sites' ? ['fetch'] : ['batch', 'apply'],
      },
    ];
  },
});
