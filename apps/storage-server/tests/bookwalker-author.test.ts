/**
 * BOOK☆WALKER pages that are another author's book (wrong-volume/author.ts): the rule on the 519
 * books whose page names differed from Calibre's on the snapshot of 2026-12-14, each read and
 * labeled (tests/fixtures/bookwalker-author-labeled.json: 133 another book, 380 the book under
 * another spelling or credit, 6 undecided: the same author's work in what may be another
 * translation or picture-book edition). `others`: the names the book's own openBD record and
 * Amazon product credit, as the pass reads them.
 *
 * The bars, set before measuring (the user's zero regressions): no right page and no undecided
 * one is ever judged another book's; the wrong ones the rule cannot see are named here.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { pageAuthor, sameAuthor } from '../src/cleanup/wrong-volume/author';

interface Row {
  k: string;
  title: string;
  authors: string[];
  page: { title: string; keywords: string; credits: { role: string; name: string }[] };
  others: string[];
  label: 'wrong' | 'right' | 'undecided';
}
const rows = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures', 'bookwalker-author-labeled.json'), 'utf8'),
) as Row[];

/**
 * Wrong pages the names cannot prove (kept, never taken off): 箱男 (the page credits only a 原作),
 * 歯車 (only an editorial office), and six pages of the same work in another form, whose author
 * the book or its own records credit too: two novels holding their manga's page, three manga
 * holding their novel's, 平家物語 under another annotator (Amazon credits both).
 */
const UNSEEN = new Set<string>([
  'j11616',
  'j56172',
  'j17409',
  'j70108',
  'j6870',
  'd5485',
  'd5486',
  'd5487',
]);
const judge = (r: Row) => pageAuthor(r.authors, r.page, r.others).verdict;

describe('a BOOK☆WALKER page of another author', () => {
  it('the labeled books: no right or undecided page is judged another book’s', () => {
    expect(rows.length).toBe(519);
    const taken = rows.filter((r) => judge(r) === 'wrong');
    const harmed = taken.filter((r) => r.label !== 'wrong').map((r) => `${r.k} ${r.title}`);
    expect(harmed).toEqual([]);
    const missed = rows.filter((r) => r.label === 'wrong' && judge(r) !== 'wrong').map((r) => r.k);
    expect(new Set(missed)).toEqual(UNSEEN);
    expect(taken.length).toBe(133 - UNSEEN.size);
  });

  it('the two books the measuring began with', () => {
    expect(
      pageAuthor(['石沢英太郎'], {
        title: '視線',
        keywords: '視線,シセン,永嶋恵美,光文社文庫,文芸・小説,電子書籍',
        credits: [{ role: '著', name: '永嶋恵美' }],
      }),
    ).toEqual({ verdict: 'wrong', names: ['永嶋恵美'] });
    // A page without a credits block: its keywords name the author.
    expect(
      pageAuthor(['二一'], {
        title: '砂の魚',
        keywords: '砂の魚,スナノサカナ,銀色夏生,幻冬舎単行本,文芸・小説,電子書籍',
      }).verdict,
    ).toBe('wrong');
  });

  it('the same person written another way keeps the page', () => {
    for (const [a, b] of [
      ['宮﨑柊羽', '宮崎柊羽'],
      ['芥川竜之介', '芥川龍之介'],
      ['真彩-mahya-', '真彩‐ｍａｈｙａ‐'],
      ['ペリ一', 'ぺり一'],
      ['かすみ,朝倉', '朝倉かすみ'],
      ['レオ・トルストイ', 'レフ・トルストイ'],
      ['フランセス・ホッヂソン・バァネット', 'バーネット'],
      ['ウィリアム・シェークスピア', 'シェイクスピア'],
      ['蘇我捨恥', '蘇我 捨恥（ヒーロー文庫／イマジカインフォス）'],
    ])
      expect(sameAuthor(a, b), `${a} / ${b}`).toBe(true);
    expect(sameAuthor('石沢英太郎', '永嶋恵美')).toBe(false);
    expect(sameAuthor('赤川次郎', '福永武彦')).toBe(false);
  });

  it('a page that says nothing of the author is unproven, never another book’s', () => {
    const p = (credits: { role: string; name: string }[], keywords = '') => ({ credits, keywords });
    // An editor, a translator, the 原作 beside an illustrator, a company, nobody.
    expect(pageAuthor(['高橋某'], p([{ role: '編', name: '電撃文庫編集部' }])).verdict).toBe(
      'unproven',
    );
    expect(pageAuthor(['ランボー'], p([{ role: '訳', name: '中原中也' }])).verdict).toBe(
      'unproven',
    );
    expect(
      pageAuthor(
        ['加山竜司'],
        p([
          { role: '原作', name: '衣笠彰梧' },
          { role: 'イラスト', name: 'トモセシュンサク' },
        ]),
      ).verdict,
    ).toBe('unproven');
    expect(
      pageAuthor(['七野りく'], p([], '題,ダイ,,富士見ファンタジア文庫,ライトノベル,電子書籍'))
        .verdict,
    ).toBe('unproven');
    // No author in Calibre, an unknown one, an anonymous work.
    expect(pageAuthor([], p([{ role: '著', name: '誰か' }])).verdict).toBe('unproven');
    expect(pageAuthor(['Unknown'], p([{ role: '著', name: '誰か' }])).verdict).toBe('unproven');
    expect(pageAuthor(['作者未詳'], p([{ role: '著', name: '作者不詳' }])).verdict).toBe(
      'unproven',
    );
    // Another script.
    expect(
      pageAuthor(['チャールズ・ペゾルド'], p([{ role: '著', name: 'Charles Petzold' }])).verdict,
    ).toBe('unproven');
  });

  it('a name the book’s own other records credit keeps the page', () => {
    const page = { credits: [{ role: '著', name: '五代ゆう' }], keywords: '' };
    expect(pageAuthor(['栗本薫'], page).verdict).toBe('wrong');
    expect(pageAuthor(['栗本薫'], page, ['五代ゆう']).verdict).toBe('kept');
  });

  it('one person under two names, a group or a placeholder is never proof (stage 4’s stored pages)', () => {
    const page = (name: string) => ({ title: 'X', keywords: '', credits: [{ role: '著', name }] });
    // 新免武蔵 is 宮本武蔵; a given name in kana or in kanji; a name NDL writes another way.
    expect(pageAuthor(['新免武蔵'], page('宮本武蔵')).verdict).toBe('unproven');
    expect(pageAuthor(['畠山けんじ'], page('畠山憲司')).verdict).toBe('unproven');
    expect(pageAuthor(['金子文子'], page('金子ふみ子')).verdict).toBe('unproven');
    // A group on either side, and Calibre's placeholder author.
    expect(pageAuthor(['韓国文化交流会'], page('Ｓａｍ Ｔａｎａｋａ')).verdict).toBe('unproven');
    expect(pageAuthor(['椎名佑希'], page('ねりさま文庫')).verdict).toBe('unproven');
    expect(pageAuthor(['author'], page('ｔａｍａｇｏ')).verdict).toBe('unproven');
    // Two people who share nothing stay another author's book.
    expect(pageAuthor(['朝井リョウ'], page('江戸川乱歩')).verdict).toBe('wrong');
  });
});
