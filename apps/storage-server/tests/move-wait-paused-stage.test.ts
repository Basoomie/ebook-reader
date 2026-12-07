/**
 * The move and Books without an EPUB wait for an earlier stage still writing, but not for a stage
 * whose every change left is held by a paused field (2026-12-07: japanese-library's stage 5 held
 * 160 changes on paused fields and the new-arrivals run sat at "Moving manga", 0 moved).
 */
import { describe, expect, it } from 'vitest';
import { EVERY_FIELD_PAUSED } from '../src/cleanup/stage2-batches';
import { makeCleanupEnv } from './helpers/cleanup-env';

type Waits = {
  lp(t: string): { waiting5: string | null };
  moveWriteWait(lib: string, target: string): string | null;
  formatsWriteWait(lib: string): string | null;
};

describe('the move and formats writes beside a stage held by paused fields', () => {
  it('wait for stage 5 writing, not for stage 5 held entirely by paused fields', async () => {
    const { env, setup } = await makeCleanupEnv();
    try {
      await setup();
      const db = env.cleanupDb;
      const lib = env.libraryId();
      db.prepare(
        `UPDATE stages SET mode = 'on', state = 'ready', progress_json = ? WHERE stage = 5`,
      ).run(JSON.stringify({ analysisId: 'a5', phase: 'done' }));
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, source,
           class, state, analysis_id, created_at, updated_at)
         VALUES (5, ?, 1, 'u1', 'tags', 'rules', 'auto', 'proposed', 'a5', 0, 0)`,
      ).run(lib);
      const s = env.service as unknown as Waits;
      const stage5 = 'Waiting for stage 5 to finish writing';
      // Stage 5 still writes (its planner hasn't said it holds everything): both wait, as before.
      expect(s.moveWriteWait(lib, 'manga-library')).toBe(stage5);
      expect(s.formatsWriteWait(lib)).toBe(stage5);
      // Every change left is held by a paused field: stage 5 writes nothing, nothing waits on it.
      s.lp(lib).waiting5 = EVERY_FIELD_PAUSED;
      expect(s.moveWriteWait(lib, 'manga-library')).not.toBe(stage5);
      expect(s.formatsWriteWait(lib)).not.toBe(stage5);
      // A field resumes: the planner writes again and both wait for it again.
      s.lp(lib).waiting5 = 'A batch is being applied';
      expect(s.moveWriteWait(lib, 'manga-library')).toBe(stage5);
      expect(s.formatsWriteWait(lib)).toBe(stage5);
      // Stage 5 in Preview: never waited for.
      s.lp(lib).waiting5 = null;
      db.prepare(`UPDATE stages SET mode = 'analyse' WHERE stage = 5`).run();
      expect(s.moveWriteWait(lib, 'manga-library')).not.toBe(stage5);
    } finally {
      await env.close();
    }
  });
});
