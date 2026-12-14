/**
 * One pipeline (2026-12-13): every stage, card, one-time pass and command line repair of the
 * Calibre cleanup is on the list `src/cleanup/pipeline/steps.ts` with how a book the daily
 * new-arrivals run adds gets it. This test reads the code and fails when
 *
 *   - the service's round runs something the list does not name,
 *   - a pass has a "Look again" (`again()`) and is not on the list,
 *   - stage 4 has a one-time pass the list does not name,
 *   - `cli cleanup` has a command the list does not name,
 *   - the run has a phase no step claims, or a step claims a phase the run does not have,
 *   - the gaps are not exactly the ones named below.
 *
 * The user's rule this keeps: "a fix lives in exactly one place, the step every book goes
 * through", with no repair left that new books never get. A work package that closes a gap takes
 * it off `KNOWN_GAPS`; nothing may be added to it.
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { RUN_PHASES } from '../src/cleanup/arrivals/run';
import { PIPELINE_STEPS, pipelineGaps } from '../src/cleanup/pipeline/steps';

const SRC = path.resolve(__dirname, '../src');
const CLEANUP = path.join(SRC, 'cleanup');
const read = (rel: string) => fs.readFileSync(path.join(CLEANUP, rel), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

/** The body of a function or method, from its header to the brace that closes it. */
function bodyOf(src: string, header: RegExp): string {
  const m = header.exec(src);
  if (!m) throw new Error(`not found: ${header}`);
  const open = src.indexOf('{', m.index + m[0].length - 1);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(open, i + 1);
  }
  throw new Error(`unclosed: ${header}`);
}

/**
 * What the daily run does not give a new book today (2026-12-13, measured on copies of that
 * day's snapshots: decisions.md "One pipeline for new books"), by the package that closes it.
 * Only ever made shorter.
 */
const KNOWN_GAPS = {
  P1: ['shared-ids', 'wrong-volume'],
  P2: ['bookmeter-more', 'link-discovery', 'series-links'],
  P3: ['bookmeter-listing', 'rdb-series'],
  P4: [
    'cli:arrivals-continue',
    'gap:converted-redecide',
    'gap:hand-pictures',
    'gap:marks',
    'gap:ready-books',
    'gap:series-holds',
    'gap:stage3-rules',
    'one-time:bookmeter-editions',
    'one-time:error-read',
    'one-time:readings',
    'one-time:repick',
    'one-time:reread',
    'one-time:text-pages',
    'one-time:title-fit',
  ],
  P5: [],
};

describe('one pipeline: the list of steps matches the code', () => {
  it('names every loop the service’s round runs', () => {
    const round = bodyOf(read('cleanup-service.ts'), /private async round\(\): Promise<void> \{/);
    const called = [...round.matchAll(/this\.((?:run[A-Z]\w*)|(?:round\d))\(/g)].map((m) => m[1]);
    expect(called.length).toBeGreaterThan(15);
    const listed = new Set(PIPELINE_STEPS.map((s) => s.loop).filter(Boolean));
    expect(called.filter((c) => !listed.has(c))).toEqual([]);
    expect([...listed].filter((l) => !called.includes(l as string))).toEqual([]);
  });

  it('names every pass that has a "Look again"', () => {
    const withAgain = walk(CLEANUP)
      .filter((f) => /^ {2}again\(\): void \{/m.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(CLEANUP, f).replace(/\\/g, '/'));
    expect(withAgain.length).toBeGreaterThan(9);
    const files = new Set(PIPELINE_STEPS.flatMap((s) => s.files));
    expect(withAgain.filter((f) => !files.has(f))).toEqual([]);
    // A card the list says can be run for the whole library has the method.
    for (const s of PIPELINE_STEPS)
      if (s.whole === 'Look again from the start') expect(withAgain, s.id).toContain(s.files[0]);
  });

  it('names every one-time pass of stage 4', () => {
    const body = bodyOf(
      read('stage4/analysis.ts'),
      /export function oneTimePassesDone\(p: Stage4Progress\): boolean \{/,
    );
    const keys = [...new Set([...body.matchAll(/\bp\.(\w+)/g)].map((m) => m[1]))];
    expect(keys.length).toBeGreaterThan(7);
    const listed = new Set(PIPELINE_STEPS.map((s) => s.oneTime).filter(Boolean));
    expect(keys.filter((k) => !listed.has(k))).toEqual([]);
    expect([...listed].filter((k) => !keys.includes(k as string))).toEqual([]);
  });

  it('names every cli cleanup command', () => {
    const cli = fs.readFileSync(path.join(SRC, 'cli.ts'), 'utf8');
    const commands = [
      ...new Set([...cli.matchAll(/^ {2}cli cleanup ([a-z-]+)/gm)].map((m) => m[1])),
    ];
    expect(commands.length).toBeGreaterThan(5);
    const listed = new Set(PIPELINE_STEPS.map((s) => s.cli).filter(Boolean));
    expect(commands.filter((c) => !listed.has(c))).toEqual([]);
    expect([...listed].filter((c) => !commands.includes(c as string))).toEqual([]);
  });

  it('claims every phase of the daily run, and only phases it has', () => {
    const phases = [...RUN_PHASES] as string[];
    expect(phases.length).toBeGreaterThan(20);
    const claimed = PIPELINE_STEPS.flatMap((s) =>
      s.daily.kind === 'run-phase' ? s.daily.phases : [],
    );
    expect(phases.filter((p) => !claimed.includes(p))).toEqual([]);
    expect(claimed.filter((p) => !phases.includes(p))).toEqual([]);
  });

  it('every step’s files exist, and its id is its own', () => {
    const ids = PIPELINE_STEPS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of PIPELINE_STEPS) {
      expect(s.files.length, s.id).toBeGreaterThan(0);
      for (const f of s.files)
        expect(fs.existsSync(path.join(CLEANUP, f)), `${s.id}: ${f}`).toBe(true);
      if (!s.checked) expect(s.verifyIn, s.id).toBeTruthy();
    }
  });

  it('the gaps are exactly the known ones (a new fix the daily run does not call fails here)', () => {
    expect(pipelineGaps()).toEqual(KNOWN_GAPS);
  });

  it('a step added without a daily call is counted as a gap', () => {
    const gaps = pipelineGaps([
      ...PIPELINE_STEPS,
      {
        id: 'new-repair',
        name: 'A new repair',
        fixes: 'something',
        files: ['stage2.ts'],
        daily: { kind: 'gap', package: 'P5', missing: 'runs only by hand' },
        whole: 'Look again from the start',
        checked: true,
      },
    ]);
    expect(gaps.P5).toEqual(['new-repair']);
    expect(gaps).not.toEqual(KNOWN_GAPS);
  });
});

describe('one pipeline: the proof that a scoped run equals the whole-library run', () => {
  it('finds nothing when both runs give the scoped books the same rows, in any order', async () => {
    const { compareResults } = await import('../src/cleanup/pipeline/compare');
    const whole = {
      a: [
        { site: 'amazon_jp', id: 'B01' },
        { site: 'ranobedb', id: '7' },
      ],
      b: [{ site: 'bookwalker', id: 'x' }],
      old: [{ site: 'amazon_jp', id: 'B99' }],
    };
    const scoped = {
      a: [
        { id: '7', site: 'ranobedb' },
        { id: 'B01', site: 'amazon_jp' },
      ],
      b: [{ site: 'bookwalker', id: 'x' }],
    };
    expect(compareResults(whole, scoped, ['a', 'b'])).toEqual([]);
    // Without the scope, the older book the whole run also changed is a difference.
    expect(compareResults(whole, scoped).map((d) => [d.uuid, d.kind])).toEqual([
      ['old', 'missing'],
    ]);
  });

  it('lists a book the scoped run missed, one it changed alone and one it changed otherwise', async () => {
    const { compareResults } = await import('../src/cleanup/pipeline/compare');
    const whole = { a: [{ id: 'B01' }], c: [{ id: 'B03' }] };
    const scoped = { b: [{ id: 'B02' }], c: [{ id: 'B04' }] };
    expect(compareResults(whole, scoped, ['a', 'b', 'c']).map((d) => [d.uuid, d.kind])).toEqual([
      ['a', 'missing'],
      ['b', 'extra'],
      ['c', 'different'],
    ]);
  });
});
