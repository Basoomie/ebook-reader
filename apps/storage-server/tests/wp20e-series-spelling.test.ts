/**
 * WP20e, the stage-4 On preparation (2026-11-21): one spelling per series ("most books'
 * spelling", decided with the user).
 */
import { describe, expect, it } from 'vitest';
import { cleanupRunner, makeAiCore } from './helpers/ai-env';
import {
  balanced,
  chooseSpellings,
  seriesKey,
  spellingOf,
} from '../src/cleanup/stage4/series-spelling';
import { proposeStage4 } from '../src/cleanup/stage4/proposals';
import type { RefRecord } from '../src/cleanup/stage4/rules-v3';
import type { Stage4Decision } from '../src/cleanup/stage4/stage4-rules';
import type { Stage2Book } from '../src/cleanup/stage2-snapshot';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { makeTempDir } from './helpers/spawn-server';
import {
  READINGS_VERSION,
  REPICK_VERSION,
  TITLE_FIT_VERSION,
  CONVERTED_LOOKUPS_VERSION,
  MOVED_BOOKS_VERSION,
  NDL_ROLES_VERSION,
  REREAD_VERSION,
  ERROR_READ_VERSION,
  TEXT_PAGES_VERSION,
} from '../src/cleanup/stage4/analysis';

describe('one spelling per series', () => {
  it('gives spellings that differ only in width, spaces, dashes or punctuation one key', () => {
    const k = seriesKey('Re:ゼロから始める異世界生活');
    expect(seriesKey('Re：ゼロから始める異世界生活')).toBe(k);
    expect(seriesKey('本好きの下剋上 〜司書になるためには手段を選んでいられません〜')).toBe(
      seriesKey('本好きの下剋上～司書になるためには手段を選んでいられません～'),
    );
    expect(seriesKey('「金田一耕助」シリーズ')).toBe(seriesKey('金田一耕助シリーズ'));
    // A short name and the name with its subtitle are different series (spin-offs look alike).
    expect(seriesKey('本好きの下剋上')).not.toBe(
      seriesKey('本好きの下剋上 〜司書になるためには手段を選んでいられません〜'),
    );
    // The long vowel mark is part of the name.
    expect(seriesKey('スター')).not.toBe(seriesKey('スタ'));
  });

  it('knows a name whose wave dashes or brackets do not pair up', () => {
    expect(balanced('無職転生 ~異世界行ったら本気だす~')).toBe(true);
    expect(balanced('無職転生 ~異世界行ったら本気だす')).toBe(false);
    expect(balanced('「金田一耕助」シリーズ')).toBe(true);
    expect(balanced('魔法科高校の劣等生(')).toBe(false);
    expect(balanced('喰 -kuu')).toBe(false);
    expect(balanced('喰 -kuu-')).toBe(true);
    expect(balanced('ソード-アート')).toBe(true);
  });

  it('takes the spelling most books would have, a whole name first, then Calibre, then code order', () => {
    const b = (after: string | null, now: string | null = null) => ({ after, now });
    const map = chooseSpellings([
      ...Array(48).fill(b('Re:ゼロから始める異世界生活')),
      ...Array(3).fill(b('Re：ゼロから始める異世界生活')),
      // The cut-off name has most books but never wins over the whole name.
      ...Array(22).fill(b('無職転生 ~異世界行ったら本気だす')),
      ...Array(4).fill(b('無職転生 ~異世界行ったら本気だす~')),
      ...Array(3).fill(b('無職転生 ～異世界行ったら本気だす～')),
      // A tie: the spelling Calibre has now.
      b('負けヒロインが多すぎる!'),
      b('負けヒロインが多すぎる！', '負けヒロインが多すぎる！'),
      // A tie Calibre doesn't break: code order (half-width first).
      b('りゅうおうのおしごと!'),
      b('りゅうおうのおしごと！'),
      // A name cut before its closing punctuation never wins over the whole name.
      ...Array(3).fill(b('F‐エフ')),
      b('F‐エフ‐'),
      ...Array(4).fill(b('ぷりぷり')),
      b('ぷりぷり!!'),
      // A stray ・ at the end is not a closing mark.
      ...Array(3).fill(b('シャーロック・ホームズ')),
      b('シャーロック・ホームズ・'),
      // One spelling: not in the map.
      ...Array(5).fill(b('ソードアート・オンライン')),
      // Calibre's own name for a book whose series stays counts as that book's.
      b('八男って、それはないでしょう!', '八男って、それはないでしょう!'),
      b('八男って、それはないでしょう！'),
      b('八男って、それはないでしょう!'),
    ]);
    expect(spellingOf(map, 'Re：ゼロから始める異世界生活')).toBe('Re:ゼロから始める異世界生活');
    expect(spellingOf(map, '無職転生 ~異世界行ったら本気だす')).toBe(
      '無職転生 ~異世界行ったら本気だす~',
    );
    expect(spellingOf(map, '負けヒロインが多すぎる!')).toBe('負けヒロインが多すぎる！');
    expect(spellingOf(map, 'りゅうおうのおしごと！')).toBe('りゅうおうのおしごと!');
    expect(spellingOf(map, '八男って、それはないでしょう！')).toBe('八男って、それはないでしょう!');
    expect(spellingOf(map, 'F‐エフ')).toBe('F‐エフ‐');
    expect(spellingOf(map, 'ぷりぷり')).toBe('ぷりぷり!!');
    expect(spellingOf(map, 'シャーロック・ホームズ・')).toBe('シャーロック・ホームズ');
    expect(map.has(seriesKey('ソードアート・オンライン'))).toBe(false);
    expect(spellingOf(map, 'ソードアート・オンライン')).toBe('ソードアート・オンライン');
  });
});

const book: Stage2Book = {
  calibreId: 1,
  uuid: 'u1',
  title: 'Re:ゼロから始める異世界生活 3',
  titleSort: null,
  authors: ['作者'],
  authorSort: null,
  tags: [],
  hasCover: false,
  path: 'a/b (1)',
  filePath: 'a/b (1)/b.epub',
  lastModified: null,
  identifiers: {},
  publisher: null,
  languages: [],
  illustrators: [],
};
const record = {
  calibre: { cal_title: book.title },
  file: { opf_title: book.title },
  amazon: { product: { title: book.title }, picked_from_search: false },
  ranobedb: {},
  bookwalker: {},
} as unknown as RefRecord;
const decision = (se: string | null): Stage4Decision =>
  ({
    values: { t: book.title, au: ['作者'], il: [], se, ix: 3, fmt: 'light novel', kind: 'full' },
    auto: { t: true, au: true, il: true, se: true, ix: true, fmt: true, kind: true },
    numberGuess: null,
    amazonRejected: null,
    kindMarker: null,
    trace: {
      amazonIdentified: true,
      amazonByAsin: true,
      ranobedbIdentified: false,
      amazon: { se },
      cleaned: { file: '', amazon: null, ranobedb: null, bookwalker: null },
      colophonIllustrators: [],
      imprints: [],
    },
  }) as unknown as Stage4Decision;
const map = new Map([[seriesKey('Re:ゼロから始める異世界生活'), 'Re:ゼロから始める異世界生活']]);
const input = (
  se: string | null,
  extras: { series: string | null; seriesIndex: number | null },
  ai: Parameters<typeof proposeStage4>[0]['ai'] = null,
) => ({
  book,
  extras: { comments: null, ...extras } as never,
  record,
  decision: decision(se),
  bookmeter: null,
  natively: null,
  readings: new Map(),
  cover: null,
  applied: new Map(),
  sameDistance: 5,
  smallCoverPx: 800,
  ai,
  seriesSpelling: map,
});
const seriesOf = (ps: ReturnType<typeof proposeStage4>) => ps.find((p) => p.field === 'series');

describe('series proposals with the chosen spelling', () => {
  it('writes the chosen spelling and keeps the decided one in the evidence', () => {
    const p = seriesOf(
      proposeStage4(input('Re：ゼロから始める異世界生活', { series: null, seriesIndex: null })),
    );
    expect(p).toMatchObject({
      class: 'auto',
      new: { name: 'Re:ゼロから始める異世界生活', index: 3 },
      evidence: { spelling: { asDecided: 'Re：ゼロから始める異世界生活' } },
    });
  });

  it("changes only the spelling of Calibre's own name when nothing else changes", () => {
    const p = seriesOf(
      proposeStage4(
        input('Re：ゼロから始める異世界生活', {
          series: 'Re：ゼロから始める異世界生活',
          seriesIndex: 3,
        }),
      ),
    );
    expect(p).toMatchObject({
      class: 'auto',
      old: { name: 'Re：ゼロから始める異世界生活', index: 3 },
      new: { name: 'Re:ゼロから始める異世界生活', index: 3 },
    });
    // The decided name is the chosen one and equals Calibre's but for the spelling: Calibre's
    // name would be kept as it is, so only its spelling changes.
    const kept = seriesOf(
      proposeStage4(
        input('Re:ゼロから始める異世界生活', {
          series: 'Re：ゼロから始める異世界生活',
          seriesIndex: 3,
        }),
      ),
    );
    expect(kept).toMatchObject({
      source: 'spelling',
      new: { name: 'Re:ゼロから始める異世界生活', index: 3 },
    });
    // Already the chosen spelling: nothing.
    expect(
      seriesOf(
        proposeStage4(
          input('Re：ゼロから始める異世界生活', {
            series: 'Re:ゼロから始める異世界生活',
            seriesIndex: 3,
          }),
        ),
      ),
    ).toBeUndefined();
  });

  it('never changes a value the user set', () => {
    const user = {
      value: { name: 'Re：ゼロから始める異世界生活' },
      source: 'user',
      flagged: false,
      reason: null,
    };
    const p = seriesOf(
      proposeStage4(
        input('Re：ゼロから始める異世界生活', { series: null, seriesIndex: null }, {
          asked: true,
          se: user,
        } as never),
      ),
    );
    expect(p?.new).toMatchObject({ name: 'Re：ゼロから始める異世界生活' });
  });
});

describe('a series Calibre holds under two spellings (2026-11-28)', () => {
  // 最強少年はチートな(元)/（元）貴族だった: each side written by stage 4 and kept as written.
  const full = '最強少年はチートな（元）貴族だった';
  const half = '最強少年はチートな(元)貴族だった';
  const split = new Map([[seriesKey(half), half]]);
  it('a name written in the other spelling is brought to the one spelling, number kept', () => {
    const p = seriesOf(
      proposeStage4({
        ...input(full, { series: full, seriesIndex: 3 }),
        applied: new Map<string, unknown>([['series', { name: full, index: 3 }]]),
        calibreSplit: split,
      }),
    );
    expect(p).toMatchObject({
      class: 'auto',
      new: { name: half, index: 3 },
      evidence: { spelling: { split: true } },
    });
  });
  it('a book already in the one spelling: nothing', () => {
    expect(
      seriesOf(
        proposeStage4({
          ...input(full, { series: half, seriesIndex: 3 }),
          applied: new Map<string, unknown>([['series', { name: half, index: 3 }]]),
          calibreSplit: split,
        }),
      ),
    ).toBeUndefined();
  });
  it('a series Calibre holds in one spelling keeps the written-name rule', () => {
    expect(
      seriesOf(
        proposeStage4({
          ...input(half, { series: full, seriesIndex: 3 }),
          applied: new Map<string, unknown>([['series', { name: full, index: 3 }]]),
          calibreSplit: new Map(),
        }),
      ),
    ).toBeUndefined();
  });
  it('a value the user set is never respelled', () => {
    const user = { value: { name: full }, source: 'user', flagged: false, reason: null };
    expect(
      seriesOf(
        proposeStage4({
          ...input(full, { series: null, seriesIndex: null }, { asked: true, se: user } as never),
          calibreSplit: split,
        }),
      )?.new,
    ).toMatchObject({ name: full });
  });
});

describe('a series merged into another name (series under two names)', () => {
  const merged = new Map([[seriesKey('十津川警部'), new Set([seriesKey('十津川警部シリーズ')])]]);
  it("keeps Calibre's name when the decision names the series merged into it", () => {
    const at = (index: number) =>
      seriesOf(
        proposeStage4({
          ...input('十津川警部シリーズ', { series: '十津川警部', seriesIndex: index }),
          mergedSeries: merged,
        }),
      );
    // Same number: nothing to do (it would have moved the book back to the full name).
    expect(at(3)).toBeUndefined();
    // Another number: only the number changes.
    expect(at(56)).toMatchObject({ new: { name: '十津川警部', index: 3 } });
    // Without the merge the full name would come back.
    expect(
      seriesOf(
        proposeStage4(input('十津川警部シリーズ', { series: '十津川警部', seriesIndex: 3 })),
      ),
    ).toMatchObject({ new: { name: '十津川警部シリーズ' } });
  });

  // New arrivals' copies have no series; deciding the merged-away name wrote it back after the
  // merge (2026-11-28: 27 books in 5 pairs, 忘却探偵シリーズ, ヘルモード ～…～).
  const into = new Map([[seriesKey('十津川警部シリーズ'), '十津川警部']]);
  it('a book under neither name gets the kept name', () => {
    expect(
      seriesOf(
        proposeStage4({
          ...input('十津川警部シリーズ', { series: null, seriesIndex: null }),
          mergedSeries: merged,
          mergedInto: into,
        }),
      ),
    ).toMatchObject({
      class: 'auto',
      new: { name: '十津川警部', index: 3 },
      evidence: { spelling: { asDecided: '十津川警部シリーズ', merged: true } },
    });
  });
  it('a merged-away name stage 4 wrote after the merge moves to the kept name', () => {
    const p = seriesOf(
      proposeStage4({
        ...input('十津川警部シリーズ', { series: '十津川警部シリーズ', seriesIndex: 3 }),
        applied: new Map<string, unknown>([['series', { name: '十津川警部シリーズ', index: 3 }]]),
        mergedSeries: merged,
        mergedInto: into,
      }),
    );
    expect(p).toMatchObject({ new: { name: '十津川警部', index: 3 } });
  });
  it('the kept name already held: nothing to do', () => {
    expect(
      seriesOf(
        proposeStage4({
          ...input('十津川警部シリーズ', { series: '十津川警部', seriesIndex: 3 }),
          mergedSeries: merged,
          mergedInto: into,
        }),
      ),
    ).toBeUndefined();
  });
  it('a value the user set is never moved', () => {
    const user = {
      value: { name: '十津川警部シリーズ' },
      source: 'user',
      flagged: false,
      reason: null,
    };
    expect(
      seriesOf(
        proposeStage4({
          ...input('十津川警部シリーズ', { series: null, seriesIndex: null }, {
            asked: true,
            se: user,
          } as never),
          mergedSeries: merged,
          mergedInto: into,
        }),
      )?.new,
    ).toMatchObject({ name: '十津川警部シリーズ' });
  });
  it('another series is not touched', () => {
    expect(
      seriesOf(
        proposeStage4({
          ...input('古典部シリーズ', { series: null, seriesIndex: null }),
          mergedSeries: merged,
          mergedInto: into,
        }),
      )?.new,
    ).toMatchObject({ name: '古典部シリーズ' });
  });
});

describe("the AI step's spelling phase", () => {
  it("chooses after deciding, proposes those series' books again, then runs the gate", async () => {
    const { Stage4Ai, STAGE4_EVIDENCE_BUILD } = await import('../src/cleanup/stage4/ai-step');
    const s = initCleanupDatabase(makeTempDir('wp20e-spell'));
    if (!s.ok) throw new Error(s.error);
    const db = s.db;
    const ai: Record<string, unknown> = {
      analysisId: 'run1',
      rulesFinishedAt: 5,
      phase: 'spelling',
      // A run of the current code (an older build starts over at the evidence).
      evidenceBuild: STAGE4_EVIDENCE_BUILD,
      cursor: 0,
      items: 4,
      decided: 4,
      invented: 0,
      finishedAt: null,
      gate: null,
      times: {},
      seriesSpelling: { at: 1, names: { [seriesKey('古い')]: '古い' } },
    };
    const progress = {
      analysisId: 'run1',
      libraryId: 'lib',
      phase: 'done',
      finishedAt: 5,
      bookmeterEditions: { phase: 'done' },
      repick: { phase: 'done', version: REPICK_VERSION },
      readingNotes: { phase: 'done', version: READINGS_VERSION },
      titleFit: { phase: 'done', version: TITLE_FIT_VERSION, books: 0 },
      ndlRoles: { phase: 'done', version: NDL_ROLES_VERSION, cursor: '', asked: 0 },
      convertedLookups: { phase: 'done', version: CONVERTED_LOOKUPS_VERSION, listed: 0 },
      movedBooks: { phase: 'done', version: MOVED_BOOKS_VERSION, taken: 0 },
      reread: { phase: 'done', version: REREAD_VERSION, cursor: '', read: 0, changed: 0 },
      errorRead: { phase: 'done', version: ERROR_READ_VERSION },
      textPages: { phase: 'done', version: TEXT_PAGES_VERSION },
      ai,
    };
    const proposed: string[] = [];
    const analysis = {
      progress: () => progress,
      seriesAfterOn: () => [
        { uuid: 'a', after: 'X!', now: null },
        { uuid: 'b', after: 'X!', now: null },
        { uuid: 'c', after: 'X！', now: null },
        { uuid: 'd', after: 'Y', now: null },
        { uuid: 'e', after: null, now: '古い' },
      ],
      proposeWithAi: async (_p: unknown, uuid: string) => {
        proposed.push(uuid);
        return true;
      },
    };
    const step = new Stage4Ai({
      db,
      libraryId: 'lib',
      runner: cleanupRunner(db, makeAiCore().core),
      analysis: analysis as never,
    });
    await step.step(() => false);
    expect(ai.seriesSpelling).toMatchObject({ names: { [seriesKey('X!')]: 'X!' } });
    expect(Object.keys((ai.seriesSpelling as { names: object }).names)).toHaveLength(1);
    // X's books, and the book of the last choice's series.
    expect(proposed).toEqual(['a', 'b', 'c', 'e']);
    expect(ai.spelling).toEqual({ series: 1, books: 4, total: 4 });
    // The series order follows the spelling (series-order follow-up).
    expect(ai.phase).toBe('series');
  });
});

describe('the evidence built again (series-order follow-up, stop 2)', () => {
  it('a run whose evidence was built the old way starts over at the evidence, in any phase', async () => {
    const { Stage4Ai, STAGE4_EVIDENCE_BUILD } = await import('../src/cleanup/stage4/ai-step');
    const s = initCleanupDatabase(makeTempDir('wp20e-evbuild'));
    if (!s.ok) throw new Error(s.error);
    const ai: Record<string, unknown> = {
      analysisId: 'run1',
      rulesFinishedAt: 5,
      phase: 'models',
      cursor: 0,
      items: 4,
      askKey: 'asked-before',
      decided: 4,
      invented: 0,
      finishedAt: null,
      gate: null,
      times: {},
    };
    const progress = {
      analysisId: 'run1',
      libraryId: 'lib',
      phase: 'done',
      finishedAt: 5,
      bookmeterEditions: { phase: 'done' },
      repick: { phase: 'done', version: REPICK_VERSION },
      readingNotes: { phase: 'done', version: READINGS_VERSION },
      titleFit: { phase: 'done', version: TITLE_FIT_VERSION, books: 0 },
      ndlRoles: { phase: 'done', version: NDL_ROLES_VERSION, cursor: '', asked: 0 },
      convertedLookups: { phase: 'done', version: CONVERTED_LOOKUPS_VERSION, listed: 0 },
      movedBooks: { phase: 'done', version: MOVED_BOOKS_VERSION, taken: 0 },
      reread: { phase: 'done', version: REREAD_VERSION, cursor: '', read: 0, changed: 0 },
      errorRead: { phase: 'done', version: ERROR_READ_VERSION },
      textPages: { phase: 'done', version: TEXT_PAGES_VERSION },
      ai,
    };
    const step = new Stage4Ai({
      db: s.db,
      libraryId: 'lib',
      runner: cleanupRunner(s.db, makeAiCore().core),
      analysis: { progress: () => progress } as never,
    });
    expect(step.needsWork()).toBe(true);
    await step.step(() => false);
    // Built again (no books here), then on to the models with nothing decided yet.
    expect(ai).toMatchObject({ evidenceBuild: STAGE4_EVIDENCE_BUILD, decided: 0, phase: 'models' });
    // The models phase queues again for the new evidence (stop 2: 503 books went unasked).
    expect(ai.askKey).toBeNull();
    expect((ai.times as Record<string, unknown>).evidence).toBeDefined();
  });
});

describe('a series name stage 4 wrote keeps its spelling (series-order stop 2)', () => {
  const written = (name: string, index: number | null, ix: number) => ({
    ...input('〈小市民〉シリーズ', { series: name, seriesIndex: ix }),
    // The chosen spelling would be the other one.
    seriesSpelling: new Map([[seriesKey('小市民シリーズ'), '小市民シリーズ']]),
    applied: new Map<string, unknown>([['series', { name, index }]]),
  });
  it('only the number changes', () => {
    // Written with no number (Calibre shows 1); the decision gives 3 with the other spelling.
    const d = written('〈小市民〉シリーズ', null, 1);
    const p = seriesOf(proposeStage4({ ...d, decision: decision('小市民シリーズ') }));
    expect(p).toMatchObject({
      class: 'auto',
      new: { name: '〈小市民〉シリーズ', index: 3 },
      evidence: { spelling: { asDecided: '〈小市民〉シリーズ' } },
    });
  });
  it('no respelling of its own when the number is the same', () => {
    const d = written('〈小市民〉シリーズ', 3, 3);
    expect(seriesOf(proposeStage4({ ...d, decision: decision('小市民シリーズ') }))).toBeUndefined();
  });
  it('another series is still proposed', () => {
    const d = written('〈小市民〉シリーズ', 3, 3);
    expect(
      seriesOf(proposeStage4({ ...d, decision: decision('古典部シリーズ') }))?.new,
    ).toMatchObject({ name: '古典部シリーズ' });
  });
});

describe('a series stage 4 wrote is never removed automatically (series-order stop 2)', () => {
  it('goes to review', () => {
    const d = {
      ...input('〈小市民〉シリーズ', { series: '〈小市民〉シリーズ', seriesIndex: 3 }),
      applied: new Map<string, unknown>([['series', { name: '〈小市民〉シリーズ', index: 3 }]]),
    };
    expect(seriesOf(proposeStage4({ ...d, decision: decision(null) }))).toMatchObject({
      class: 'review',
      new: { name: null },
      reason: 'Would remove a series the cleanup wrote',
    });
  });
  it('a series from before the cleanup is not removed automatically either', () => {
    // Absence is no evidence (the user, 2026-11-22: "must not overwrite a correct field with an
    // incorrect one"): the rules finding no series sends its removal to review.
    const d = input('〈小市民〉シリーズ', { series: '〈小市民〉シリーズ', seriesIndex: 3 });
    expect(seriesOf(proposeStage4({ ...d, decision: decision(null) }))).toMatchObject({
      class: 'review',
      new: { name: null },
    });
  });
});

describe('a series Series from RanobeDB wrote', () => {
  const written = { name: 'Re:ゼロから始める異世界生活 Re:zeropedia', index: 1 };
  const withWrite = (rdb: boolean, now = written) => ({
    ...input('Re：ゼロから始める異世界生活', { series: now.name, seriesIndex: now.index }),
    applied: new Map<string, unknown>([['series', written]]),
    appliedRdb: rdb ? new Set(['series']) : null,
  });

  it('is never changed by deciding again while Calibre holds it as written', () => {
    expect(seriesOf(proposeStage4(withWrite(true)))).toBeUndefined();
    // Written by another pass: proposed as before.
    expect(seriesOf(proposeStage4(withWrite(false)))).toBeDefined();
  });

  it('is decided again once Calibre holds something else', () => {
    const p = seriesOf(
      proposeStage4(withWrite(true, { name: 'Re:ゼロから始める異世界生活', index: 7 })),
    );
    expect(p?.new).toMatchObject({ index: 3 });
  });
});
