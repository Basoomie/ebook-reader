/**
 * The hand-checked books (reference-sample/…) measure the cleanup's rules OUTSIDE the app; the app
 * itself never reads them (the user, 2026-12-30: libraries deleted and started fresh, with the same
 * books or others, give the same result). Whatever a check once decided from them is a rule now:
 * a field that was never proven good enough is held for every library (stage4/en/gate.ts,
 * stage4/en/ai-gate.ts), and stage 5 is judged by its rules' own scores (stage5/gate.ts,
 * stage5/en/gate.ts).
 *
 * `CLEANUP_MEASURE=1` turns the files on, for the scripts that measure a rules change on a copy
 * and the tests of that scoring. The server never sets it.
 */
import fs from 'fs';

export const measuring = (): boolean => process.env.CLEANUP_MEASURE === '1';

/** A checked-books file's text. In the app: as if nobody had made the file. */
export function readChecked(file: string): string {
  if (!measuring())
    throw Object.assign(new Error('Checked books are only read when measuring'), {
      code: 'ENOENT',
    });
  return fs.readFileSync(file, 'utf8');
}
