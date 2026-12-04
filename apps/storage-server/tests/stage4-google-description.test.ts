/**
 * Rules 27 (2026-12-04, `.tmp-e2e/s4rules/report.md`): the Google Books run's description on a
 * book no store gives one for is cleared only when it is proven another book's. The 9 books the
 * rule cleared on the live copies, as labeled: 7 right for their book (kept), 2 another book's.
 */
import { describe, expect, it } from 'vitest';
import { googleDescriptionWrong } from '../src/cleanup/stage4/desc';
import { proposeStage4 } from '../src/cleanup/stage4/proposals';
import type { RefRecord } from '../src/cleanup/stage4/rules-v3';
import { decideStage4 } from '../src/cleanup/stage4/stage4-rules';
import type { Stage2Book } from '../src/cleanup/stage2-snapshot';

const ja = (title: string, fileText = '') => ({ title, fileText, fileJapanese: true });

describe('the Google run description: kept unless proven another book', () => {
  it('keeps the 7 right ones', () => {
    expect(
      googleDescriptionWrong(
        "Allan H. Meltzer's monumental history of the Federal Reserve System tells the story…",
        {
          title: 'A History of the Federal Reserve, Volume 1: 1913-1951',
          fileText: '',
          fileJapanese: false,
        },
      ),
    ).toBeNull();
    expect(
      googleDescriptionWrong(
        '悪の天才少年アルテミス・ファウルは、スペインのバルセロナでバトラーとともにデーモンを待っていた。映画化原作シリーズ第5巻。',
        ja('アルテミス・ファウル 失われし島'),
      ),
    ).toBeNull();
    expect(
      googleDescriptionWrong(
        '「どこでもない、伊賀」。ここでしか出会えない、そんな伊賀の魅力に出会う旅。',
        {
          title: '輪土第1話: 伊賀への旅',
          fileText: 'in',
          fileJapanese: false,
        },
      ),
    ).toBeNull();
  });

  it("clears a Japanese book's description written in Chinese (another edition's)", () => {
    const zh =
      '珍惜能夠相遇的緣分就是一切奇蹟的開始。單程15MIN的電車旅程X偶遇乘客的人生風景前進、後退，或轉身。就算是中途下車，也許會看見更美好的風景。';
    expect(
      googleDescriptionWrong(zh, ja('阪急電車', '幻冬舎文庫 阪急電車 有川 浩 いろんな話をして')),
    ).toBe('language');
  });

  it("clears another volume's description (volume 1 with 「…第2巻」)", () => {
    const d = 'ガールスカウト集団「HUG」――大川ぶくぶが贈るJC百合ギャグコミック第2巻。';
    expect(googleDescriptionWrong(d, ja('ハイパーウルトラガーリッシュ(1)'))).toBe('volume');
    expect(googleDescriptionWrong(d, ja('ハイパーウルトラガーリッシュ(2)'))).toBeNull();
    expect(googleDescriptionWrong('第十二巻の物語', ja('〇〇 12'))).toBeNull();
    expect(googleDescriptionWrong('第十二巻の物語', ja('〇〇 3'))).toBe('volume');
  });

  it('proposes no clear for a right description, and the clear for a proven wrong one', () => {
    const rec = (title: string): RefRecord =>
      ({
        calibre: { cal_title: title, cal_authors: '', cal_tags: '', has_cover: 1 },
        file: {
          opf_title: title,
          creators: [],
          chars: 90000,
          images: 2,
          front_text: '',
          colophon_text: '',
          language: ['ja'],
        },
        amazon: null,
        ranobedb: {},
        bookwalker: { detail: null },
        ndl: null,
      }) as unknown as RefRecord;
    const book = (title: string): Stage2Book => ({
      calibreId: 1,
      uuid: 'u1',
      title,
      titleSort: null,
      authors: ['有川浩'],
      authorSort: null,
      tags: ['metadata-processed'],
      hasCover: true,
      path: 'a/b (1)',
      filePath: 'a/b (1)/b.epub',
      lastModified: null,
      identifiers: {},
      publisher: null,
      languages: [],
      illustrators: [],
    });
    const run = (title: string, comments: string) => {
      const r = rec(title);
      return proposeStage4({
        book: book(title),
        extras: { series: null, seriesIndex: null, comments } as never,
        record: r,
        decision: decideStage4(r),
        bookmeter: null,
        natively: null,
        readings: new Map(),
        cover: null,
        applied: new Map(),
        sameDistance: 5,
        smallCoverPx: 800,
        ai: { asked: false } as never,
      }).find((p) => p.field === 'description');
    };
    expect(run('旅の本', 'ここでしか出会えない、そんな伊賀の魅力に出会う旅。')).toBeUndefined();
    expect(run('ハイパーウルトラガーリッシュ(1)', 'JC百合ギャグコミック第2巻。')).toMatchObject({
      class: 'auto',
      new: '',
      source: 'rules',
    });
  });
});
