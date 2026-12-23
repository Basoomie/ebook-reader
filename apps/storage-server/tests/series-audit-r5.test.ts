/**
 * Series audit R5 (2026-12-03): Calibre's metadata of another language's edition on a Japanese
 * book (the Google run's 台灣角川, Yen Press, Scholastic records) gives way to the book's own file.
 * Cases from japanese-library (m18, 2026-12-03).
 */
import { describe, expect, it } from 'vitest';
import {
  fileJapaneseIsbn,
  japaneseText,
  proposeStage2,
  type CalibreFacts,
  type FileFacts,
} from '../src/cleanup/stage2-rules';
import { mayCorrect } from '../src/cleanup/stage2';

const JA =
  '終物語 上 西尾維新 講談社 本書は二〇一三年十月に講談社ＢＯＸより刊行されたものです。私立直江津高校の二年生、阿良々木暦は、ある日の放課後、後輩の忍野扇に呼び出された。';
const ZH =
  '終物語 上 西尾維新 尖端出版 本書為日本講談社授權台灣中文版。私立直江津高中二年級的阿良良木曆，某天放學後被學妹忍野扇叫了出來。內容簡介如下所述。';

const file = (o: Partial<FileFacts> = {}): FileFacts => ({
  title: '終物語 上',
  creators: [],
  publishers: ['講談社'],
  languages: ['ja'],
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
  identifiers: { isbn: '9789571064673', bookwalker: 'x' },
  publisher: '尖端出版',
  languages: ['jpn'],
  illustrators: null,
  ...o,
});
const field = (c: CalibreFacts, f: FileFacts, name: string) =>
  proposeStage2(c, f).find((p) => p.field === name);

describe('japaneseText and fileJapaneseIsbn', () => {
  it('tells a Japanese text from a Chinese one', () => {
    expect(japaneseText(file())).toBe(true);
    expect(japaneseText(file({ frontText: ZH, colophonText: ZH }))).toBe(false);
    // A kanji-heavy Japanese text (究極のお伊勢参り, 17 % kana of its letters) is Japanese.
    const ise =
      '目次 第二日目 平成十二年七月十六日 三十、加努弥神社 三十一、鏡宮神社 三十二、朝熊神社 三十三、朝熊御前神社 まえがき 本書は神宮の百二十五社を巡拝した記録である。';
    expect(japaneseText(file({ frontText: ise, colophonText: '' }))).toBe(true);
    // An English translation with a Japanese name or two is not.
    const en =
      'The Doctor’s Wife. Translated from the Japanese 華岡青洲の妻 by Wakako Hironaka and Ann Siller Kostant. Kodansha International, Tokyo and New York.';
    expect(japaneseText(file({ frontText: en, colophonText: '' }))).toBe(false);
    // The declared language is not read (converters write wrong ones).
    expect(japaneseText(file({ languages: ['zh'] }))).toBe(true);
    expect(japaneseText(file({ frontText: '', colophonText: '終物語' }))).toBe(false);
  });
  it("reads the file's own 978-4 ISBN in its forms", () => {
    expect(fileJapaneseIsbn(file({ identifiers: ['urn:isbn:978-4-06-283602-9'] }))).toBe(
      '9784062836029',
    );
    expect(fileJapaneseIsbn(file({ identifiers: ['4062836025'] }))).toBe('9784062836029');
    expect(fileJapaneseIsbn(file({ identifiers: ['urn:uuid:abc', '9781975383169'] }))).toBeNull();
  });
});

describe("another language's edition", () => {
  it('a language the user set is no sign of one: nothing else is taken from it (2026-12-23)', () => {
    const marked = (o: Partial<CalibreFacts> = {}) =>
      cal({
        languages: ['eng'],
        publisher: 'Kodansha',
        identifiers: { isbn: '9781975383169' },
        ...o,
      });
    const names = (c: CalibreFacts) => proposeStage2(c, file()).map((p) => p.field);
    for (const f of ['languages', 'publisher']) expect(names(marked())).toContain(f);
    for (const f of ['languages', 'publisher', 'identifiers'])
      expect(names(marked({ languageYours: true }))).not.toContain(f);
    // A Chinese edition's ISBN still is one, whoever set the language.
    expect(names(cal({ languages: ['eng'], languageYours: true }))).toContain('publisher');
  });

  it("a Chinese edition's ISBN and publisher on a Japanese book give way to the file's", () => {
    const f = file({ identifiers: ['urn:isbn:9784062836029'] });
    expect(field(cal(), f, 'identifiers')).toMatchObject({
      class: 'auto',
      new: { isbn: '9784062836029', bookwalker: 'x' },
    });
    expect(field(cal(), f, 'publisher')).toMatchObject({ class: 'auto', new: '講談社' });
    expect(field(cal(), f, 'languages')).toBeUndefined();
  });
  it("a Chinese edition's ISBN with no Japanese one in the file is taken off", () => {
    const p = field(cal(), file(), 'identifiers');
    expect(p).toMatchObject({ class: 'auto', new: { bookwalker: 'x' } });
  });
  it("an English edition's metadata: language, and the ISBN replaced or reviewed", () => {
    const c = cal({
      identifiers: { isbn: '9781975383169' },
      publisher: 'Yen Press',
      languages: ['eng'],
    });
    expect(field(c, file(), 'languages')).toMatchObject({ class: 'auto', new: ['jpn'] });
    expect(field(c, file(), 'identifiers')).toMatchObject({ class: 'review', new: {} });
    expect(field(c, file({ identifiers: ['9784040686769'] }), 'identifiers')).toMatchObject({
      class: 'auto',
      new: { isbn: '9784040686769' },
    });
    expect(field(c, file({ publishers: [] }), 'publisher')).toMatchObject({
      class: 'review',
      new: null,
    });
  });
  it("Pottermore's and KDP's own ISBNs on a book Calibre has as Japanese stay", () => {
    const c = cal({
      identifiers: { isbn: '9781781101575' },
      publisher: 'Pottermore Publishing',
      languages: ['jpn'],
    });
    expect(field(c, file({ publishers: [] }), 'identifiers')).toBeUndefined();
    expect(field(c, file({ publishers: [] }), 'publisher')).toBeUndefined();
  });
  it('a real translation (Chinese text) is left as Calibre has it', () => {
    const f = file({ frontText: ZH, colophonText: ZH, languages: ['zh'] });
    const c = cal({ languages: ['zho'] });
    expect(field(c, f, 'identifiers')).toBeUndefined();
    expect(field(c, f, 'publisher')).toBeUndefined();
    expect(field(c, f, 'languages')).toBeUndefined();
  });
  it('a Japanese ISBN and publisher are never touched', () => {
    const c = cal({ identifiers: { isbn: '9784062836029' }, publisher: '講談社' });
    expect(field(c, file(), 'identifiers')).toBeUndefined();
    expect(field(c, file(), 'publisher')).toBeUndefined();
  });
  it("Calibre's publisher stays only when it is the file's", () => {
    const c = cal({ identifiers: {}, publisher: '株式会社ＫＡＤＯＫＡＷＡ', languages: ['zho'] });
    expect(field(c, file({ publishers: ['株式会社KADOKAWA'] }), 'publisher')).toBeUndefined();
    expect(field(c, file({ publishers: ['株式会社KADOKAWA'] }), 'languages')).toMatchObject({
      new: ['jpn'],
    });
    // The text naming Calibre's publisher (a list of the author's other books) doesn't keep it.
    const k = cal({ identifiers: {}, publisher: '講談社', languages: ['rus'] });
    expect(field(k, file({ publishers: ['新潮社'] }), 'publisher')).toMatchObject({
      class: 'auto',
      new: '新潮社',
    });
  });
  it('with no publisher in the file, a publisher named in kana is left', () => {
    const c = cal({ identifiers: {}, publisher: 'アイビーシーパブリッシング', languages: ['eng'] });
    expect(field(c, file({ publishers: [] }), 'publisher')).toBeUndefined();
    expect(field(c, file({ publishers: ['PHP研究所'] }), 'publisher')).toMatchObject({
      class: 'auto',
      new: 'PHP研究所',
    });
  });
  it('a bilingual text keeps its other language after Japanese', () => {
    const c = cal({ identifiers: {}, publisher: null, languages: ['eng'] });
    const bi =
      'ShINC.ARCHIVES/01 Kiyoshi NIIYAMA with Start 35 ca.1950 photographs 写真集 この写真集は新山清の作品をまとめたものです。';
    expect(field(c, file({ frontText: bi, colophonText: '' }), 'languages')).toMatchObject({
      class: 'auto',
      new: ['jpn', 'eng'],
    });
  });
});

describe("R5 over a value stage 2 wrote itself (2026-12-04: 45 books in japanese-library's Preview)", () => {
  it('marks its corrections, and only those', () => {
    expect(field(cal(), file(), 'identifiers')?.corrects).toBe(true);
    expect(field(cal(), file(), 'publisher')?.corrects).toBe(true);
    expect(field(cal({ languages: ['zho'] }), file(), 'languages')?.corrects).toBe(true);
    // A plain identifiers change (the file's Amazon id) is no correction.
    const c = cal({ identifiers: { isbn: '9784062836029' }, publisher: '講談社' });
    expect(field(c, file({ asin: 'B00XYZ1234' }), 'identifiers')?.corrects).toBeUndefined();
    expect(
      field(cal({ languages: [] }), file({ frontText: ZH, colophonText: ZH }), 'languages')
        ?.corrects,
    ).toBeUndefined();
  });
  it('passes only while Calibre still holds what stage 2 wrote', () => {
    const lang = field(cal({ languages: ['zho'] }), file(), 'languages')!;
    expect(mayCorrect(lang, '["zho"]')).toBe(true);
    expect(mayCorrect(lang, '["eng"]')).toBe(false);
    expect(mayCorrect(lang, undefined)).toBe(false);
    const ids = field(cal(), file(), 'identifiers')!;
    // Other ids added since stage 2's write don't matter; the ISBN must be the one written.
    expect(mayCorrect(ids, '{"isbn":"9789571064673"}')).toBe(true);
    expect(mayCorrect(ids, '{"isbn":"9789570000000","bookwalker":"x"}')).toBe(false);
    const pub = field(cal(), file(), 'publisher')!;
    expect(mayCorrect(pub, '"尖端出版"')).toBe(true);
    expect(mayCorrect(pub, '"角川"')).toBe(false);
    const plain = field(
      cal({ identifiers: { isbn: '9784062836029' } }),
      file({ asin: 'B00XYZ1234' }),
      'identifiers',
    )!;
    expect(mayCorrect(plain, '{"isbn":"9784062836029"}')).toBe(false);
  });
});
