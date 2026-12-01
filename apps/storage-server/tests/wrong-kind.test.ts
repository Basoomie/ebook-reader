/**
 * The kind of edition of an id's own record (wrong-volume/kind.ts), on the cases measured
 * 2026-11-30 (`.tmp-e2e/sdc/nk-report.md`): every value below is a real record from openBD,
 * Amazon or Natively and the Calibre book that held it.
 */
import { describe, expect, it } from 'vitest';
import {
  amazonKind,
  creditsDiffer,
  kindVerdict,
  labelKind,
  mixedLabel,
  nativelyKind,
  parseNativelyKind,
  parseNativelySeriesKinds,
  personKey,
  tailLabel,
} from '../src/cleanup/wrong-volume/kind';
import { isbnMisfit } from '../src/cleanup/wrong-volume/rules';

describe('the kind of edition: labels', () => {
  it('reads the comic labels the first rule missed, after NFKC', () => {
    expect(labelKind('異世界薬局. 4', 'MFC')).toBe('comic');
    expect(
      labelKind(
        '転生したら第七王子だったので、気ままに魔術を極めます. 4',
        'KCDX. 週刊少年マガジン',
      ),
    ).toBe('comic');
    expect(labelKind('死に戻りの幸薄令嬢. 1', 'KCx')).toBe('comic');
    expect(labelKind('ひきこまり吸血姫の悶々（3）', 'ﾋﾞｯｸﾞｶﾞﾝｶﾞﾝｺﾐｯｸｽ')).toBe('comic');
    expect(labelKind('魔女と猟犬（4）', 'ｶﾞﾝｶﾞﾝｺﾐｯｸｽUP！')).toBe('comic');
    expect(labelKind('X', 'MFCキューンシリーズ')).toBe('comic');
  });

  it('keeps KCG文庫 a novel label and a 小説 title never a comic', () => {
    expect(labelKind('カゲロウデイズVIII', 'KCG文庫')).toBe('text');
    expect(labelKind('小説ブルーロック : 戦いの前、僕らは。. [2]', 'KCDX')).toBeNull();
    expect(amazonKind('小説　金田一少年の事件簿(8)　邪宗館殺人事件 (講談社漫画文庫)')).toBeNull();
    expect(amazonKind('小説　ブルーピリオド　あの日の僕ら (ＫＣデラックス)')).toBeNull();
  });

  it('reads a store title’s last bracket, and comic words in a title', () => {
    expect(tailLabel('八男って、それはないでしょう！　１ (MFC)')).toBe('MFC');
    expect(amazonKind('八男って、それはないでしょう！　１ (MFC)')).toBe('comic');
    expect(amazonKind('悪役令嬢の怠惰な溜め息 ２【電子限定特典付き】 (ＦＬＯＳ ＣＯＭＩＣ)')).toBe(
      'comic',
    );
    expect(amazonKind('寝取り魔法使いの冒険(1) (オシリス文庫)')).toBe('text');
    expect(amazonKind('【1巻】殺人ピエロの質問: 【縦読み版】フルカラー (peep Books)')).toBe(
      'comic',
    );
    expect(amazonKind('ゴブリンスレイヤー')).toBeNull();
  });

  it('knows the comic labels that print novels too', () => {
    expect(mixedLabel('KCDX')).toBe(true);
    expect(mixedLabel('KCDX. 週刊少年マガジン')).toBe(true);
    expect(mixedLabel('ＫＣデラックス')).toBe(true);
    expect(mixedLabel('講談社漫画文庫')).toBe(true);
    expect(mixedLabel('MFC')).toBe(false);
    // Under a mixed label a novel's comic needs someone the book credits nowhere.
    const book = { kind: 'text' as const, authors: ['あさのハジメ'], illustrators: ['春場ねぎ'] };
    const rec = { source: 'openbd' as const, kind: 'comic' as const, mixed: true };
    expect(kindVerdict(book, { ...rec, credits: ['春場, ねぎ', 'あさの, ハジメ'] })).toBe('kept');
    // 第七王子 (KCDX): 石沢庸介 draws the manga.
    expect(
      kindVerdict(
        { kind: 'text', authors: ['謙虚なサークル'], illustrators: ['メル。'] },
        { ...rec, credits: ['石沢, 庸介', 'メル。', '謙虚なサークル'] },
      ),
    ).toBe('wrong');
  });

  it('reads Natively’s types', () => {
    expect(nativelyKind('Manga')).toBe('comic');
    expect(nativelyKind('Light novel')).toBe('text');
    expect(nativelyKind('Short Story')).toBe('text');
    expect(nativelyKind("Children's book")).toBeNull();
  });
});

describe('the kind of edition: credits', () => {
  it('compares names as openBD and Natively write them', () => {
    expect(personKey('西尾, 維新, 1981-')).toBe('西尾維新');
    expect(personKey('小林湖底（GA文庫／ＳＢクリエイティブ刊）')).toBe('小林湖底');
    expect(personKey('西 条陽')).toBe('西条陽');
    expect(personKey('岬, pub. 2018')).toBe('岬');
    // 穏やか貴族の休暇のすすめ。@comic: one-letter names count (岬 the author, 百地 the artist).
    expect(
      creditsDiffer('text', { authors: ['岬'], illustrators: ['さんど'] }, [
        '岬, pub. 2018',
        '百地',
      ]),
    ).toBe(true);
    // 悪役一家の奥方 III: 鏡 draws the manga.
    expect(
      creditsDiffer('text', { authors: ['丘野優'], illustrators: ['TEDDY'] }, ['鏡', '丘野, 優']),
    ).toBe(true);
  });

  it('a novel: the record credits someone who is not one of the book’s authors', () => {
    const p = (authors: string[], illustrators: string[] = []) => ({ authors, illustrators });
    // 異世界薬局 4 (高野聖; keepout) held MFC's record by 高野聖 and 高山理図.
    expect(creditsDiffer('text', p(['高野聖'], ['keepout']), ['高野, 聖', '高山, 理図'])).toBe(
      true,
    );
    // 乙女ゲームの破滅フラグ 4: the novel's illustrator ひだかなみ draws the manga (run 2 was right).
    expect(creditsDiffer('text', p(['山口悟'], ['ひだかなみ']), ['ひだか, なみ', '山口, 悟'])).toBe(
      true,
    );
    // 五等分の花嫁〈春夏秋冬〉 (KCDX) is the novel by あさのハジメ: its authors only.
    expect(
      creditsDiffer('text', p(['あさのハジメ', '春場ねぎ']), ['春場, ねぎ', 'あさの, ハジメ']),
    ).toBe(false);
    expect(creditsDiffer('text', p(['作者']), null)).toBeNull();
  });

  it('a manga: openBD’s label, Amazon’s category, Natively’s credits', () => {
    const manga = (authors: string[]) => ({ kind: 'manga' as const, authors, illustrators: [] });
    // ポーション、わが身を助ける 第10話: its Calibre credits came from the novel; the label decides.
    expect(
      kindVerdict(manga(['岩船晶', '戸部淑']), {
        source: 'openbd',
        kind: 'text',
        credits: ['岩船晶', '戸部淑'],
      }),
    ).toBe('wrong');
    // できるかな (西原理恵子) in 角川文庫: Amazon files it under 文学; the manga's own edition.
    expect(
      kindVerdict(manga(['西原理恵子']), {
        source: 'amazon',
        kind: 'text',
        credits: ['西原 理恵子'],
        category: 'Kindleストア › Kindle本 › 文学・評論',
      }),
    ).toBe('kept');
    // 寝取り魔法使いの冒険 1: Amazon files the novel (オシリス文庫) under ライトノベル.
    expect(
      kindVerdict(manga(['まじかり', 'まくわうに']), {
        source: 'amazon',
        kind: 'text',
        credits: ['まじかり', 'まくわうに'],
        category: 'Kindleストア › Kindle本 › ライトノベル',
      }),
    ).toBe('wrong');
    expect(kindVerdict(manga(['作者']), { source: 'amazon', kind: 'text', credits: null })).toBe(
      'unproven',
    );
    // 異世界のんびり農家 4 (剣康之, 内藤騎之介): Natively's light novel page credits the novelist alone.
    expect(
      kindVerdict(manga(['剣康之', '内藤騎之介']), {
        source: 'natively',
        kind: 'text',
        credits: ['内藤騎之介'],
      }),
    ).toBe('wrong');
  });

  it('gives each verdict', () => {
    const novel = { kind: 'text' as const, authors: ['謙虚なサークル'], illustrators: [] };
    const nat = (credits: string[] | null) => ({
      source: 'natively' as const,
      kind: 'comic' as const,
      credits,
    });
    expect(kindVerdict(novel, nat(['石沢 庸介', 'メル。', '謙虚なサークル']))).toBe('wrong');
    expect(kindVerdict(novel, nat(null))).toBe('unproven');
    // ランダム・ウォーカー: Natively types the light novel "Manga", crediting the novelist alone.
    expect(kindVerdict(novel, nat(['謙虚なサークル']))).toBe('kept');
    expect(kindVerdict(novel, { source: 'natively', kind: 'text', credits: null })).toBe('fits');
    expect(kindVerdict({ kind: null, authors: [], illustrators: [] }, nat(null))).toBeNull();
  });

  it('the ISBN rule takes the credits test too', () => {
    const book = {
      title: '異世界薬局 4',
      series: null,
      tags: ['ライトノベル'],
      chars: 110000,
      authors: ['高野聖'],
      illustrators: ['keepout'],
    };
    const rec = { title: '異世界薬局. 4', label: 'MFC' };
    expect(isbnMisfit(book, { ...rec, credits: ['高野, 聖', '高山, 理図'] })).toMatchObject({
      verdict: 'wrong',
      kind: true,
    });
    // Credits not read yet: never removed, but a pass never adds it.
    expect(isbnMisfit(book, { ...rec, credits: null })).toMatchObject({
      verdict: 'unknown',
      unproven: true,
    });
    // A novelization under a comic label crediting the book's own authors: kept.
    expect(
      isbnMisfit(
        {
          ...book,
          title: '五等分の花嫁【春夏秋冬】（1）',
          // As Calibre has it: 春場ねぎ the illustrator (KCデラックス ラノベ, the novel's own ISBN).
          authors: ['あさのハジメ'],
          illustrators: ['春場ねぎ'],
        },
        {
          title: '五等分の花嫁〈春夏秋冬〉. 1',
          label: 'KCDX',
          credits: ['春場, ねぎ', 'あさの, ハジメ'],
        },
      ),
    ).toMatchObject({ verdict: 'unknown', unproven: true });
    // 小説 機動戦士ガンダム 水星の魔女 (1): the novel under 角川コミックス・エース is the book's own.
    expect(
      isbnMisfit(
        {
          ...book,
          title: '小説 機動戦士ガンダム 水星の魔女（1）',
          authors: ['高島雄哉'],
          illustrators: [],
        },
        {
          title: '小説機動戦士ガンダム水星の魔女 = Mobile Suit Gundam THE WITCH FROM MERCURY 1',
          label: '角川コミックス・エース',
          credits: ['矢立, 肇', '富野, 由悠季, 1941-', '高島, 雄哉, 1977-'],
        },
      ).verdict,
    ).toBe('unknown');
  });
});

describe('the kind of edition: Natively’s pages', () => {
  it('reads a book page and a series page', () => {
    expect(
      parseNativelyKind(
        '<h1 class="obj-title">X 3</h1><div class="item-type-wrapper"><div class="item-type">Manga</div></div><div class="author-display" title="石沢 庸介, メル。, 謙虚なサークル"><span>…</span></div><div>ISBN13:</div><div class="x">9784065231517</div>',
      ),
    ).toEqual({
      type: 'Manga',
      credits: ['石沢 庸介', 'メル。', '謙虚なサークル'],
      isbn13: '9784065231517',
    });
    expect(parseNativelyKind('<p>nothing</p>')).toBeNull();
    expect(
      parseNativelySeriesKinds(
        '<div class="item-type-notice">(Book #1)</div><a class="title" title="X 1" target="" href="/book/46807595ac/">X 1</a><div class="author-display" title="石沢 庸介, 謙虚なサークル"><a>…</a></div><div class="media-type">Manga</div>',
      ),
    ).toEqual([{ id: '46807595ac', type: 'Manga', credits: ['石沢 庸介', '謙虚なサークル'] }]);
  });
});
