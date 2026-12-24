/**
 * Rules 28 (2026-12-04): the audit of every change stage 4 On would write
 * (`.tmp-e2e/s4rules/report.md`). The cases are the live books the audit found.
 */
import { describe, expect, it } from 'vitest';
import {
  crossBookHolds,
  identityless,
  inFileText,
  otherKindRecord,
  recordVolumeBeyondTitle,
  sameNameSet,
  shortWorkTitle,
  titleCredits,
  tooShortForNovel,
  type OpenProposal,
} from '../src/cleanup/stage4/rules28';
import { workBookwalkerCredits } from '../src/cleanup/stage4/illustrator-credits';
import type { RefRecord } from '../src/cleanup/stage4/rules-v3';

describe('rules 28: what names a book', () => {
  it('a title of only a number names nothing', () => {
    expect(identityless(['8 | mokuro', 'in'])).toBe(true);
    expect(identityless(['9 | mokuro'])).toBe(true);
    expect(identityless(['vol.3'])).toBe(true);
    expect(identityless(['GOTH 夜の章', 'in'])).toBe(false);
    expect(identityless(['1984', 'Nineteen Eighty-Four'])).toBe(false);
    expect(identityless(['in'])).toBe(false);
    // An HTML-escaped title has words (あの頃の青い星1).
    expect(identityless(['&#12354;&#12398;&#38915;&#12398;&#38738;&#12356;&#26143;1'])).toBe(false);
    expect(identityless(['&#56;'])).toBe(true);
  });

  it("reads a title's own credit", () => {
    expect(titleCredits('[平庫ワカ] マイ・ブロークン・マリコ 2')).toEqual(['平庫ワカ']);
    expect(titleCredits('(一般小説) [橋本紡] 半分の月がのぼる空 第04巻')).toEqual(['橋本紡']);
    expect(
      titleCredits(
        'うみねこのなく頃に Episode3_Banquet of the golden witch2巻 - 竜騎士07_夏海ケイ',
      ),
    ).toEqual(['竜騎士07', '夏海ケイ']);
    expect(titleCredits('[5pb.×ニトロプラス×たきもとまさし] STEINS;GATE 第03巻')).toEqual([
      '5pb.',
      'ニトロプラス',
      'たきもとまさし',
    ]);
    expect(titleCredits('葬送のフリーレン 11')).toBeNull();
    expect(sameNameSet(['竜騎士07'], ['竜騎士07', '夏海ケイ'])).toBe(false);
    expect(sameNameSet(['山口 謠司'], ['山口謠司'])).toBe(true);
  });

  it("finds a name in the file's own words", () => {
    expect(inFileText('幸田露伴', 'book\n努力論\n幸田露伴\n+目次')).toBe(true);
    expect(inFileText('中野信子', 'book\n努力論\n幸田露伴')).toBe(false);
    // The whole name only: the models cut 山本ケイジ to 「山本」.
    expect(inFileText('山本', 'イラスト　山本ケイジ\n')).toBe(false);
    expect(inFileText('山本', 'イラストの山本《やまもと》さん、毎度')).toBe(false);
    expect(inFileText('福島敦子', '◆絵◆\n福島敦子ふくしまあつこ\n大阪府生まれ。')).toBe(true);
    expect(inFileText('徒花スクモ', '書籍カバーイラスト徒花スクモ\n幻冬舎')).toBe(true);
    expect(inFileText('岸田メル', 'イラストをつけてくださった岸田メル様に')).toBe(true);
    expect(inFileText('幸田露伴', 'book\n努力論\n幸田露伴\n+目次')).toBe(true);
    expect(inFileText('山本ケイジ', 'イラスト　山本 ケイジ\n')).toBe(true);
    expect(inFileText('丹地陽子', '装画　丹地陽子\n装丁　x')).toBe(true);
    expect(inFileText('丹地陽子', 'カバー 丹地陽子画')).toBe(true);
    expect(inFileText('篠原 悠希', '篠原悠希著')).toBe(true);
  });
});

describe('rules 28: another volume, another kind, too short', () => {
  it("a record printing a later volume than the book's numberless title", () => {
    expect(
      recordVolumeBeyondTitle(
        '年年百暗殺恋歌',
        '年年百暗殺恋歌【電子限定おまけ付き】 7 (花とゆめコミックススペシャル)',
      ),
    ).toBe(7);
    expect(
      recordVolumeBeyondTitle(
        '夢でフラれてはじまる百合',
        '夢でフラれてはじまる百合【特典コラボペーパー付】 (1) (バンブーコミックス)',
      ),
    ).toBeNull();
    expect(
      recordVolumeBeyondTitle(
        '後宮に日輪は蝕す 金椛国春秋',
        '後宮に日輪は蝕す　金椛国春秋 (角川文庫)',
      ),
    ).toBeNull();
    expect(recordVolumeBeyondTitle('桜Trick 8巻', '桜Ｔｒｉｃｋ　8巻')).toBeNull();
  });

  it("a novel's record on a manga is the other kind", () => {
    expect(otherKindRecord('今日から俺はロリのヒモ！ (MF文庫J)', true)).toBe(true);
    expect(otherKindRecord('今日から俺はロリのヒモ！ (MF文庫J)', false)).toBe(false);
    expect(
      otherKindRecord('少年ブラヰド －男装令嬢と黒書生－（１） (フラワーコミックス)', true),
    ).toBe(false);
  });

  it('a few pictures are no novel volume; a booklet or SS may be', () => {
    expect(tooShortForNovel({ chars: 2, images: 10 })).toBe(true);
    expect(tooShortForNovel({ chars: 2, images: 186 })).toBe(false);
    expect(tooShortForNovel({ chars: 99984, images: 14 })).toBe(false);
    // A store fair's bonus short story: text of its own and 2 pictures.
    expect(tooShortForNovel({ chars: 1500, images: 2 })).toBe(false);
    expect(shortWorkTitle('本好きの下剋上 ふぁんぶっく7書き下ろしSS 次期領主と礎の魔術')).toBe(
      true,
    );
    expect(
      shortWorkTitle('「踊り場に風が吹く」 踊り場にスカートが鳴る 初回限定版小冊子電子版'),
    ).toBe(true);
    expect(
      shortWorkTitle(
        '本好きの下剋上 〜司書になるためには手段を選んでいられません〜 第五部 女神の化身XII',
      ),
    ).toBe(false);
  });
});

describe('rules 28: across books', () => {
  const ids = (id: number, uuid: string, add: Record<string, string>): OpenProposal => ({
    id,
    uuid,
    field: 'identifiers',
    auto: true,
    old: {},
    new: add,
    evidence: null,
  });
  it('one store record for several books holds every record value of those books', () => {
    const rows: OpenProposal[] = [
      ids(1, 'a', { amazon_jp: 'B01KSTEVAW', isbn: '9784040686356' }),
      ids(2, 'b', { amazon_jp: 'B01KSTEVAW' }),
      ids(3, 'c', { amazon_jp: 'B0OTHER' }),
      {
        id: 4,
        uuid: 'a',
        field: 'series',
        auto: true,
        old: null,
        new: { name: 'X', index: 1 },
        evidence: null,
      },
      { id: 5, uuid: 'b', field: 'author_sort', auto: true, old: 'x', new: 'y', evidence: null },
      { id: 6, uuid: 'c', field: 'description', auto: true, old: null, new: 'd', evidence: null },
    ];
    const h = crossBookHolds(rows);
    expect([...h.keys()].sort()).toEqual([1, 2, 4]);
    // The reading waits with its book's held authors change, never alone.
    const withAuthors = crossBookHolds([
      ...rows,
      { id: 7, uuid: 'b', field: 'authors', auto: true, old: ['x'], new: ['y'], evidence: null },
    ]);
    expect([...withAuthors.keys()].sort()).toEqual([1, 2, 4, 5, 7]);
  });

  it('copies of one book move off the listing they share together, only for the Bookmeter links card', () => {
    // 真夜中ハートチューン 4, twice in manga-library (439 and 2860, 2026-12-23).
    const move = (id: number, uuid: string, old: Record<string, string>): OpenProposal => ({
      ...ids(id, uuid, { ...old, bookmeter: '21950439' }),
      old,
    });
    const a = { bookmeter: '22033530', isbn: '9784065357774', amazon_jp: 'B0D6679RK9' };
    const held = (b: Record<string, string>) =>
      crossBookHolds([move(1, 'a', a), move(2, 'b', b)], { listingMoves: true }).size;
    expect(held({ ...a, jdcn: '06A0' })).toBe(0);
    expect(crossBookHolds([move(1, 'a', a), move(2, 'b', a)]).size).toBe(2);
    // Another listing before, another ISBN, or nothing else in common: still held.
    expect(held({ ...a, bookmeter: '1' })).toBe(2);
    expect(held({ ...a, isbn: '9784065387061' })).toBe(2);
    expect(held({ bookmeter: a.bookmeter })).toBe(2);
  });

  it("a person a page of the work credits only with design isn't added to other volumes", () => {
    const rows: OpenProposal[] = [
      {
        id: 1,
        uuid: 'a',
        field: 'illustrator',
        auto: true,
        old: [],
        new: ['みことあけみ'],
        evidence: { credits: { designOnly: ['汐山このむ', '貞松龍壱'] } },
      },
      {
        id: 2,
        uuid: 'b',
        field: 'illustrator',
        auto: true,
        old: [],
        new: ['みことあけみ', '汐山 このむ', '貞松龍壱'],
        evidence: null,
      },
      { id: 3, uuid: 'c', field: 'illustrator', auto: true, old: [], new: ['Riv'], evidence: null },
    ];
    expect([...crossBookHolds(rows).keys()]).toEqual([2]);
  });

  it("an omnibus page of the same work gives its credits' roles", () => {
    const rec = {
      bookwalker: {
        detail: {
          title: '【合本版】エイルン・ラストコード ～架空世界より戦場へ～　全１０巻',
          credits: [{ role: 'メカデザイン', name: '汐山 このむ' }],
        },
      },
    } as unknown as RefRecord;
    expect(
      workBookwalkerCredits(rec, 'エイルン・ラストコード ～架空世界より戦場へ～ 6'),
    ).toHaveLength(1);
    expect(workBookwalkerCredits(rec, 'ほかの本')).toBeNull();
  });
});
