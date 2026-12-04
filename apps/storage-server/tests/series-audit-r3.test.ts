/**
 * Series audit R3 (2026-12-03): a series the cleanup wrote with no number, still as written in
 * Calibre, stays the cleanup's when stage 4 decides another spelling or no series today
 * (倫敦スコーンの謎 under 〈小市民〉シリーズ, 地にはマのつく星が降る！ under （マ）シリーズ). The name is kept;
 * a number goes on automatically only from the book itself or its store list.
 */
import { describe, expect, it } from 'vitest';
import { proposeStage4 } from '../src/cleanup/stage4/proposals';
import type { RefRecord } from '../src/cleanup/stage4/rules-v3';
import type { SeriesChoice } from '../src/cleanup/stage4/series-order';
import type { Stage4Decision } from '../src/cleanup/stage4/stage4-rules';
import type { Stage2Book } from '../src/cleanup/stage2-snapshot';

const SERIES = '〈小市民〉シリーズ';
const book: Stage2Book = {
  calibreId: 1,
  uuid: 'u1',
  title: '倫敦スコーンの謎',
  titleSort: null,
  authors: ['米澤穂信'],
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
    values: { t: book.title, au: ['米澤穂信'], il: [], se, ix: null, fmt: 'novel', kind: 'full' },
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
const choice = (c: Partial<SeriesChoice>): SeriesChoice => ({
  uuid: 'u1',
  index: 5,
  from: 'x',
  guess: false,
  reason: null,
  ...c,
});
const input = (
  se: string | null,
  opts: {
    written?: { name: string; index: number | null } | null;
    order?: SeriesChoice | null;
    ai?: Parameters<typeof proposeStage4>[0]['ai'];
    title?: string;
  } = {},
) => ({
  book: opts.title ? { ...book, title: opts.title } : book,
  extras: { comments: null, series: SERIES, seriesIndex: 1 } as never,
  record,
  decision: decision(se),
  bookmeter: null,
  natively: null,
  readings: new Map(),
  cover: null,
  applied:
    opts.written === null
      ? new Map()
      : new Map<string, unknown>([['series', opts.written ?? { name: SERIES, index: null }]]),
  sameDistance: 5,
  smallCoverPx: 800,
  ai: opts.ai ?? null,
  seriesOrder: opts.order ?? null,
});
const seriesOf = (ps: ReturnType<typeof proposeStage4>) => ps.find((p) => p.field === 'series');

describe('R3: a written series stage 4 no longer decides', () => {
  it('keeps the written name and takes a number its own title prints automatically', () => {
    const p = seriesOf(
      proposeStage4(
        input(null, {
          title: `${SERIES} 5 倫敦スコーンの謎`,
          order: choice({ index: 5, from: 'its own title' }),
        }),
      ),
    );
    expect(p).toMatchObject({ class: 'auto', new: { name: SERIES, index: 5 } });
  });

  it("a number only Amazon's list gives stays in review (as for every series), the name kept", () => {
    const p = seriesOf(
      proposeStage4(input(null, { order: choice({ index: 5, from: 'x', storeAgrees: true }) })),
    );
    expect(p).toMatchObject({ class: 'review', new: { name: SERIES, index: 5 } });
  });

  it('a best guess for the number goes to review with its reason, the name kept', () => {
    const p = seriesOf(
      proposeStage4(
        input(null, {
          order: choice({
            index: 5,
            from: 'first-publication dates',
            guess: true,
            reason: 'by date',
          }),
        }),
      ),
    );
    expect(p).toMatchObject({ class: 'review', new: { name: SERIES, index: 5 } });
    expect(p?.reason).toBeTruthy();
  });

  it('a number from no source of the book itself stays in review', () => {
    const p = seriesOf(proposeStage4(input(null, { order: choice({ index: 5, from: 'x' }) })));
    expect(p).toMatchObject({ class: 'review', new: { name: SERIES, index: 5 } });
  });

  it('never removes the written series (the old review stays the same when the step has no choice)', () => {
    const p = seriesOf(proposeStage4(input(null, { order: null })));
    expect(p?.class).not.toBe('auto');
  });

  it('a series written with another name than Calibre holds now is not kept', () => {
    const p = seriesOf(
      proposeStage4(
        input(null, {
          written: { name: '別の名前', index: null },
          order: choice({ index: 5, from: 'x', storeAgrees: true }),
        }),
      ),
    );
    expect(p?.new).not.toMatchObject({ name: SERIES, index: 5 });
  });

  it('another spelling decided today keeps the written spelling and takes the number', () => {
    const p = seriesOf(
      proposeStage4(
        input('小市民シリーズ', {
          title: `${SERIES} 5 倫敦スコーンの謎`,
          order: choice({ index: 5, from: 'its own title' }),
        }),
      ),
    );
    expect(p).toMatchObject({ class: 'auto', new: { name: SERIES, index: 5 } });
  });
});
