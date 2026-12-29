/** Renaming a tag on existing books, or putting it back (cleanup/stage5/tag-renames.ts). */
import { registerProgressSource } from '../registry';

type Progress = { undo: boolean; done: number; total: number } | null;
let provider: (() => Progress) | null = null;

export function setTagRenameProgress(p: (() => Progress) | null): void {
  provider = p;
}

registerProgressSource({
  id: 'tag-rename',
  tables: ['tag_renames'],
  list(env) {
    const p = env.cleanupDb ? (provider?.() ?? null) : null;
    if (!p) return [];
    return [
      {
        key: 'tag-rename',
        title: p.undo ? 'Putting a tag’s old name back' : 'Renaming a tag on your books',
        link: '/settings#setting-tags-you-can-pick',
        step: 'write each book in Calibre',
        part: null,
        done: p.done,
        total: p.total,
        wait: null,
        needs: ['batch', 'apply'],
      },
    ];
  },
});
