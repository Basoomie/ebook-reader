/**
 * Rules 17 (docs/design/manga-ndl-roles.md, plan approved 2026-11-30): a manga whose stores credit
 * everyone 「著」 takes its credits from its own NDL Search record. The answers are real ones from
 * the measurement (.tmp-e2e/manga-roles), cut to the book's volume (tests/fixtures/manga-ndl-roles).
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { combineE } from '../src/cleanup/ai-decide/combine';
import { stage4RulesValues } from '../src/cleanup/stage4/ai-decide';
import {
  bookVolume,
  ndlRoles,
  ndlStatement,
  parseNdlItems,
  pickNdlRecord,
  sameNdlBook,
  type NdlItem,
  type NdlVia,
} from '../src/cleanup/stage4/ndl-credits';
import { evidenceStoreIds, proposeStage4 } from '../src/cleanup/stage4/proposals';
import type { RefRecord } from '../src/cleanup/stage4/rules-v3';
import {
  decideStage4,
  mangaCreditRole,
  ndlCandidate,
  type Stage4Decision,
} from '../src/cleanup/stage4/stage4-rules';
import type { Stage2Book } from '../src/cleanup/stage2-snapshot';

const FX = path.join(__dirname, 'fixtures', 'manga-ndl-roles');
const items = (name: string): NdlItem[] =>
  parseNdlItems(fs.readFileSync(path.join(FX, `${name}.xml`)))!;
const keys = (...names: string[]) =>
  new Set(
    names.map((n) =>
      n
        .normalize('NFKC')
        .replace(/[\s・]/gu, '')
        .toLowerCase(),
    ),
  );

/** A manga's record as stage 4 builds it: Amazon's manga menu path, every credit 「著」. */
const manga = (o: {
  title: string;
  amazon: string[];
  file: string[];
  bw?: { role: string; name: string }[];
  ndl?: { file: string; via: NdlVia };
}): RefRecord => {
  let ndl: RefRecord['ndl'] = null;
  if (o.ndl) {
    const pick = pickNdlRecord(o.title, o.ndl.via, items(o.ndl.file));
    ndl = {
      asked: [o.ndl.via],
      record: pick.record ? { ...pick.record, via: o.ndl.via } : null,
      ...(pick.why ? { why: pick.why } : {}),
    };
  }
  return {
    calibre: { cal_title: o.title, cal_authors: o.amazon.join('&'), cal_tags: '', has_cover: 1 },
    file: {
      opf_title: o.title,
      creators: o.file.map((name) => ({ name, role: 'aut' })),
      chars: 0,
      images: 180,
      front_text: '',
      colophon_text: '',
    },
    amazon: {
      product: {
        title: `${o.title} (アクションコミックス)`,
        asin: 'B07AAAAAAA',
        authors: o.amazon.map((name) => ({ name, role: '著' })),
        series: '',
        breadcrumbs: ['Kindleストア', 'Kindle本', 'マンガ', '青年マンガ'],
        rank_categories: ['青年マンガ'],
      },
      picked_from_search: false,
    },
    ranobedb: {},
    bookwalker: o.bw
      ? { detail: { title: o.title, keywords: '', credits: o.bw } }
      : { detail: null },
    ndl,
  } as unknown as RefRecord;
};

describe("NDL Search's answers", () => {
  it("reads an item's statement of responsibility after the dated creators", () => {
    const [it] = items('nohara-4-isbn');
    expect(it.vol).toBe('4');
    expect(ndlStatement(it)).toEqual([
      { name: '臼井儀人', role: 'キャラクター原作' },
      { name: '塚原洋一', role: '漫画' },
    ]);
  });

  it('names before one role share it, and a name left without one is unreadable', () => {
    const base = { title: 'x', vol: '5', creators: ['清水, 栄一, 1978-', '下口, 智裕'] };
    expect(
      ndlStatement({ ...base, author: '清水, 栄一, 1978-,下口, 智裕,清水栄一, 下口智裕 著' }),
    ).toEqual([
      { name: '清水栄一', role: '著' },
      { name: '下口智裕', role: '著' },
    ]);
    // 修羅雪姫 1: names only, no role (the real answer).
    const [s] = items('shurayuki-1-title').filter((x) => x.vol === '1');
    expect(ndlStatement(s)).toBeNull();
  });

  it('is no answer when the body is not NDL Search RSS', () => {
    expect(parseNdlItems('<html>busy</html>')).toBeNull();
    expect(parseNdlItems(fs.readFileSync(path.join(FX, 'utena-isbn.xml')))).toHaveLength(1);
  });
});

describe("the book's own record", () => {
  it("refuses an ISBN whose record is another volume (夜光雲のサリッサ (4) holds vol 15's)", () => {
    const r = pickNdlRecord('夜光雲のサリッサ(4)', 'isbn', items('sarissa-4-isbn'));
    expect(r).toEqual({ record: null, why: 'the ISBN record is another volume or book' });
  });

  it('takes an ISBN record of the same volume, Roman numerals read as numbers', () => {
    expect(bookVolume('おかしな転生Ⅹ 最強パティシエ異世界降臨')).toBe(10);
    expect(
      sameNdlBook('おかしな転生Ⅹ 最強パティシエ異世界降臨', {
        title: 'おかしな転生 : 最強パティシエ異世界降臨',
        vol: '10',
        author: '',
        creators: [],
      }),
    ).toBe(true);
    expect(
      pickNdlRecord('悪霊 (まんがで読破)', 'isbn', items('akuryo-isbn')).record,
    ).not.toBeNull();
  });

  it("picks the title search's item of the book's volume", () => {
    const r = pickNdlRecord('終わりのセラフ 16', 'title', items('seraph-16-title'));
    expect(r.why).toBeNull();
    expect(r.record?.vol).toBe('16');
  });

  it('no record when two records of the volume disagree (俺物語!! 4)', () => {
    expect(pickNdlRecord('俺物語!! 4', 'title', items('oremonogatari-4-title')).why).toBe(
      'records disagree',
    );
  });
});

describe('the roles applied to the people the sources name', () => {
  it('キャラクター原作 is no author (野原ひろし 昼メシの流儀 4)', () => {
    const [it] = items('nohara-4-isbn');
    const r = ndlRoles(it, keys('臼井儀人', '塚原洋一'), mangaCreditRole);
    expect(r).toMatchObject({ authors: ['塚原洋一'], illustrators: [], why: null });
  });

  it('コンテ構成 is no author; 漫画 is (終わりのセラフ 16)', () => {
    const it = pickNdlRecord('終わりのセラフ 16', 'title', items('seraph-16-title')).record!;
    const r = ndlRoles(it, keys('鏡貴也', '山本ヤマト', '降矢大輔'), mangaCreditRole);
    expect(r.authors).toEqual(['鏡貴也', '山本ヤマト']);
  });

  it('作 and 画 are both authors (夜王 18)', () => {
    const it = pickNdlRecord('夜王 18', 'title', items('yaoh-18-title')).record!;
    expect(ndlRoles(it, keys('倉科遼', '井上紀良'), mangaCreditRole).authors).toEqual([
      '倉科遼',
      '井上紀良',
    ]);
  });

  it('a studio credited 企画・漫画 is an author, as the labels have it (decision 1)', () => {
    const [it] = items('akuryo-isbn');
    const r = ndlRoles(it, keys('ドストエフスキー', 'バラエティ・アートワークス'), mangaCreditRole);
    expect(r.authors).toEqual(['ドストエフスキー', 'バラエティアートワークス']);
  });

  it('never fires when NDL names someone the sources do not (銀河英雄伝説 4: another artist)', () => {
    const it = pickNdlRecord('銀河英雄伝説 4', 'title', items('ginei-4-title')).record!;
    expect(ndlRoles(it, keys('田中芳樹', '藤崎竜'), mangaCreditRole).why).toBe(
      'NDL names someone the sources do not',
    );
  });

  it('never fires when the sources name someone NDL does not', () => {
    const [it] = items('nohara-4-isbn');
    expect(ndlRoles(it, keys('臼井儀人', '塚原洋一', '誰か'), mangaCreditRole).why).toBe(
      'the sources name someone NDL does not',
    );
  });

  it('no manga role, or a role the map does not know, decides nothing', () => {
    const base = { title: 'x', vol: '1', creators: [] as string[] };
    expect(ndlRoles({ ...base, author: 'A 著,B 著' }, keys('A', 'B'), mangaCreditRole).why).toBe(
      'no manga role',
    );
    expect(
      ndlRoles({ ...base, author: 'A 作,B 漫画,C 絵' }, keys('A', 'B', 'C'), mangaCreditRole).why,
    ).toBe('a role the rule does not know');
  });
});

describe('stage 4 decides with the record (rules 17)', () => {
  const nohara = () =>
    manga({
      title: '野原ひろし 昼メシの流儀 ： 4',
      amazon: ['臼井儀人', '塚原洋一'],
      file: ['臼井儀人', '塚原洋一'],
      bw: [
        { role: '著者', name: '臼井儀人' },
        { role: '著者', name: '塚原洋一' },
      ],
      ndl: { file: 'nohara-4-isbn', via: 'isbn' },
    });

  it('asks NDL only for a manga whose stores say 「著」 for two or more people', () => {
    expect(ndlCandidate(nohara(), 'manga')).toBe(true);
    expect(ndlCandidate(nohara(), 'novel')).toBe(false);
    const one = manga({ title: 'x 1', amazon: ['A'], file: ['A'] });
    expect(ndlCandidate(one, 'manga')).toBe(false);
    const telling = manga({
      title: 'x 1',
      amazon: ['A', 'B'],
      file: ['A'],
      bw: [
        { role: '原作', name: 'A' },
        { role: '漫画', name: 'B' },
      ],
    });
    expect(ndlCandidate(telling, 'manga')).toBe(false);
  });

  it("takes the credits from the record, final: the models' blanket 著 doesn't override them", () => {
    const d = decideStage4(nohara());
    expect(d.values.fmt).toBe('manga');
    expect(d.values.au).toEqual(['塚原洋一']);
    expect(d.values.il).toEqual([]);
    expect(d.auto.au).toBe(true);
    expect(d.trace.mangaCredits).toBe('ndl');
    const r = stage4RulesValues(d);
    expect(r.au.final).toBe(true);
    // Both models answered both names (the live AI check): the record stands.
    const field = { name: 'authors', same: (a: string[], b: string[]) => a.join() === b.join() };
    const both = ['臼井儀人', '塚原洋一'];
    expect(combineE(field as never, r.au, both, both)).toMatchObject({
      value: ['塚原洋一'],
      source: 'rules',
      flagged: false,
    });
  });

  it("splits the file's 「A┴B┴C」 creator and keeps the store's spelling (終わりのセラフ 16)", () => {
    const d = decideStage4(
      manga({
        title: '終わりのセラフ 16',
        amazon: ['鏡貴也', '山本ヤマト', '降矢大輔'],
        file: ['鏡貴也┴山本ヤマト┴降矢大輔'],
        ndl: { file: 'seraph-16-title', via: 'title' },
      }),
    );
    expect(d.values.au).toEqual(['鏡貴也', '山本ヤマト']);
    expect(d.trace.mangaCredits).toBe('ndl');
  });

  it("an added name is spelled the store's way through fixName (バラエティ・アートワークス)", () => {
    const d = decideStage4(
      manga({
        title: '悪霊 (まんがで読破)',
        amazon: ['ドストエフスキー', 'バラエティ・アートワークス'],
        file: ['ドストエフスキー', 'バラエティアートワークス'],
        ndl: { file: 'akuryo-isbn', via: 'isbn' },
      }),
    );
    expect(d.values.au).toEqual(['ドストエフスキー', 'バラエティ・アートワークス']);
  });

  it("leaves the book as before when its record is another volume's", () => {
    const d = decideStage4(
      manga({
        title: '夜光雲のサリッサ(4)',
        amazon: ['松田未来', '※Kome'],
        file: ['松田未来', '※Kome'],
        ndl: { file: 'sarissa-4-isbn', via: 'isbn' },
      }),
    );
    expect(d.trace.mangaCredits).not.toBe('ndl');
  });

  it('leaves the store ids it would add exactly as without the record (rehearsal: 26 books)', () => {
    const withNdl = nohara();
    const without = nohara();
    without.ndl = null;
    const dn = decideStage4(withNdl);
    const dw = decideStage4(without);
    expect(dn.trace.mangaCredits).toBe('ndl');
    const ids = (d: Stage4Decision, r: RefRecord) =>
      evidenceStoreIds(d, r, { t: d.values.t, se: d.values.se }, null, null);
    expect(ids(dn, withNdl)).toEqual(ids(dw, without));
  });

  it("BookWalker's telling roles still decide where they exist (D2's rule, unchanged)", () => {
    const rec = nohara();
    (rec.bookwalker!.detail as { credits: unknown }).credits = [
      { role: 'キャラクター原作', name: '臼井儀人' },
      { role: '漫画', name: '塚原洋一' },
    ];
    expect(decideStage4(rec).trace.mangaCredits).toBe('bookwalker');
  });
});

describe('a value the cleanup wrote is corrected by the record (decision 2)', () => {
  const book: Stage2Book = {
    calibreId: 1,
    uuid: 'u1',
    title: '野原ひろし 昼メシの流儀 ： 4',
    titleSort: null,
    authors: ['臼井儀人', '塚原洋一'],
    authorSort: null,
    tags: [],
    hasCover: true,
    path: 'a/b (1)',
    filePath: 'a/b (1)/b.epub',
    lastModified: null,
    identifiers: {},
    publisher: null,
    languages: [],
    illustrators: [],
  };
  const input = (d: Stage4Decision, written: boolean) => ({
    book,
    extras: { series: null, seriesIndex: null, comments: null } as never,
    record: {} as RefRecord,
    decision: d,
    bookmeter: null,
    natively: null,
    readings: new Map(),
    cover: null,
    applied: new Map<string, unknown>(written ? [['authors', ['臼井儀人', '塚原洋一']]] : []),
    sameDistance: 5,
    smallCoverPx: 800,
    ai: { asked: false },
  });
  const record = () =>
    manga({
      title: book.title,
      amazon: ['臼井儀人', '塚原洋一'],
      file: ['臼井儀人', '塚原洋一'],
      ndl: { file: 'nohara-4-isbn', via: 'isbn' },
    });

  it('proposes the correction automatically, also over a value the cleanup wrote', () => {
    const d = decideStage4(record());
    for (const written of [false, true]) {
      const au = proposeStage4({ ...input(d, written), record: record() }).find(
        (p) => p.field === 'authors',
      );
      expect(au).toMatchObject({ class: 'auto', new: ['塚原洋一'] });
    }
  });

  it('other rules keep a written value as before (rules 8 unchanged for them)', () => {
    const rec = record();
    rec.ndl = null;
    const d = decideStage4(rec);
    d.values.au = ['塚原洋一'];
    d.auto.au = true;
    const au = proposeStage4({ ...input(d, true), record: rec }).find((p) => p.field === 'authors');
    expect(au).toMatchObject({
      class: 'review',
      reason: 'Would replace a value the cleanup wrote',
    });
  });
});
