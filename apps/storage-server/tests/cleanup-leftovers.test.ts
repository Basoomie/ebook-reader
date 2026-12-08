/**
 * Cleanup leftovers (2026-12-08, branch `cleanup-leftovers`): the pure rules of items 1-5.
 * Cases from japanese-library and manga-library (the measurements in .tmp-e2e/clo).
 */
import { describe, expect, it } from 'vitest';
import { proposeStage2, type CalibreFacts, type FileFacts } from '../src/cleanup/stage2-rules';
import {
  editionMarks,
  editionWordsLost,
  putEditionsBack,
  sameButEditions,
  withoutEditions,
} from '../src/cleanup/stage4/edition-words';
import { episodeOf, issueNumber } from '../src/cleanup/stage4/series-order';
import { anthologyAuthors, bookletOf } from '../src/cleanup/stage4/anthology';
import { textPageNotTheBook } from '../src/cleanup/stage4/record-judge';

describe('item 1: a text book’s BOOK☆WALKER page that is another book', () => {
  const book = (title: string, text = '') => ({ title, text, textBook: true });
  it('sets aside a page that shares nothing with the book', () => {
    expect(
      textPageNotTheBook(
        book('永遠の手前'),
        '永遠の手前',
        { title: 'さいしょからはじめる' },
        { titles: ['永遠の手前'], authors: ['姫崎恋緒'] },
      ),
    ).toBe(true);
  });
  it('keeps a page that shares a run of the title or one of the authors', () => {
    expect(
      textPageNotTheBook(
        book('探偵ガリレオ'),
        '探偵ガリレオ',
        { title: '探偵ガリレオ 新装版の記録集' },
        { titles: ['探偵ガリレオ'], authors: ['東野圭吾'] },
      ),
    ).toBe(false);
    expect(
      textPageNotTheBook(
        book('てんのじ村'),
        'てんのじ村',
        { title: '難波利三' },
        { titles: ['てんのじ村'], authors: ['難波利三'] },
      ),
    ).toBe(false);
  });
});

describe('item 2: edition words the file prints', () => {
  it('finds the marks and the words a title lost', () => {
    expect(editionMarks('裏モノJAPAN 一般版').map((m) => m.word)).toEqual(['一般版']);
    expect(withoutEditions('姫様お忍び〈新装版〉').trim()).toBe('姫様お忍び');
    expect(editionWordsLost('裏モノJAPAN', '裏モノJAPAN 一般版')).toEqual(['一般版']);
    expect(sameButEditions('裏モノJAPAN', '裏モノJAPAN 一般版')).toBe(true);
    expect(sameButEditions('裏モノJAPAN', '表モノJAPAN 一般版')).toBe(false);
  });
  it('puts a lost word back where the file prints it', () => {
    expect(putEditionsBack('裏モノJAPAN', '裏モノJAPAN 一般版')).toBe('裏モノJAPAN 一般版');
    expect(putEditionsBack('姫様お忍び', '姫様お忍び〈新装版〉')).toBe('姫様お忍び〈新装版〉');
    // Never after a colon: the mark goes where the file has it.
    expect(putEditionsBack('穏やかな終末:1', '穏やかな終末【通常版】:1')).toBe(
      '穏やかな終末【通常版】:1',
    );
    // Another title is never touched.
    expect(putEditionsBack('別の本', '裏モノJAPAN 一般版')).toBeNull();
  });
});

describe('item 4a: episodes of a volume', () => {
  it('reads the volume and the episode', () => {
    expect(episodeOf('デッキひとつで異世界探訪1（分冊版）【第3話】')).toEqual({
      volume: 1,
      episode: 3,
    });
    expect(episodeOf('デッキひとつで異世界探訪1')).toBeNull();
  });
});

describe('item 4b: magazine issues', () => {
  it('numbers by the issue, zero-padded', () => {
    expect(issueNumber('週刊少年マガジン 2026年32号')).toBeCloseTo(2026.32, 6);
    expect(issueNumber('LaLa 2024年1月号')).toBeCloseTo(2024.01, 6);
  });
  it('leaves a printed running number to the store', () => {
    expect(issueNumber('Tarzan(ターザン) No.830')).toBeNull();
  });
});

describe('item 4d: anthology contributors', () => {
  const book = (title: string, authors: string[]) => ({ title, authors }) as never;
  const rec = (title: string, authors: { name: string; role: string }[]) =>
    ({ amazon: { product: { title, authors } }, bookwalker: null }) as never;
  const dec = { trace: { amazonIdentified: true, cleaned: {} } } as never;
  it("takes Amazon's list in place of a placeholder", () => {
    expect(
      anthologyAuthors(
        book('お兄ちゃんはおしまい！ 公式アンソロジー 5', ['アンソロジー']),
        rec('お兄ちゃんはおしまい！ 公式アンソロジー 5', [
          { name: 'ねことうふ', role: '著' },
          { name: '甲', role: '著' },
          { name: '乙', role: '著' },
        ]),
        dec,
      ),
    ).toEqual(['ねことうふ', '甲', '乙']);
  });
  it('never drops someone a record credits, nor takes a placeholder', () => {
    expect(
      anthologyAuthors(
        book('作品アンソロジー', ['渡航', '甲']),
        rec('作品アンソロジー', [
          { name: '甲', role: '著' },
          { name: '乙', role: '著' },
          { name: '渡航', role: '原作' },
        ]),
        dec,
      ),
    ).toBeNull();
    expect(
      anthologyAuthors(
        book('作品アンソロジー', ['甲']),
        rec('作品アンソロジー', [
          { name: '編集部', role: '著' },
          { name: '乙', role: '著' },
        ]),
        dec,
      ),
    ).toBeNull();
    // Another volume's record (2025 vs 2026) is no list of this book's.
    expect(
      anthologyAuthors(
        book('闇BLアンソロジー2025', ['甲']),
        rec('闇BLアンソロジー2026', [
          { name: '甲', role: '著' },
          { name: '乙', role: '著' },
        ]),
        dec,
      ),
    ).toBeNull();
  });
});

describe('item 4e: booklets', () => {
  it('reads the series and the volume', () => {
    expect(
      bookletOf('「お兄ちゃんはおやすみ！」お兄ちゃんはおしまい！7巻 特装版小冊子電子版'),
    ).toEqual({
      series: 'お兄ちゃんはおしまい!',
      volume: 7,
    });
    expect(bookletOf('きみが死ぬまで恋をしたい：5 「けんかのあとは」 特装版小冊子電子版')).toEqual({
      series: 'きみが死ぬまで恋をしたい',
      volume: 5,
    });
    expect(bookletOf('「古谷家」大室家 特装版小冊子電子版')).toEqual({
      series: '大室家',
      volume: null,
    });
    expect(bookletOf('大室家 1')).toBeNull();
  });
});

describe('item 5: an empty language on a Japanese text', () => {
  const JA =
    '終物語 上 西尾維新 講談社 本書は二〇一三年十月に講談社ＢＯＸより刊行されたものです。私立直江津高校の二年生、阿良々木暦は、ある日の放課後、後輩の忍野扇に呼び出された。';
  const file = (o: Partial<FileFacts> = {}): FileFacts => ({
    title: '終物語 上',
    creators: [],
    publishers: [],
    languages: ['en'],
    identifiers: [],
    asin: null,
    cover: null,
    frontText: JA,
    colophonText: JA,
    ...o,
  });
  const cal = (o: Partial<CalibreFacts> = {}): CalibreFacts => ({
    title: '終物語 上',
    titleSort: null,
    authors: ['西尾維新'],
    authorSort: null,
    tags: [],
    hasCover: false,
    cover: null,
    identifiers: {},
    publisher: null,
    languages: [],
    illustrators: null,
    ...o,
  });
  const lang = (c: CalibreFacts, f: FileFacts) =>
    proposeStage2(c, f).find((p) => p.field === 'languages');
  it("fills Japanese, not the file's declared English", () => {
    expect(lang(cal(), file())?.new).toEqual(['jpn']);
  });
  it("still fills a declared language that isn't contradicted", () => {
    const en =
      'The Doctor’s Wife. Translated from the Japanese by Wakako Hironaka and Ann Siller Kostant. Kodansha International, Tokyo and New York.';
    expect(lang(cal(), file({ frontText: en, colophonText: en }))?.new).toEqual(['eng']);
    expect(lang(cal(), file({ languages: ['ja'] }))?.new).toEqual(['jpn']);
  });
  it('leaves a language Calibre has', () => {
    expect(lang(cal({ languages: ['jpn'] }), file())).toBeUndefined();
  });
});
