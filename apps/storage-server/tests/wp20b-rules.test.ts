/**
 * WP20b: stage 2's title and name rules (the TS port of rules_v3) and the per-book decisions
 * (apply classes, covers, identifiers, publisher/language, illustrators). Cases are written
 * here; the 800 labeled books are measured by the opt-in wp20b-reference test.
 */
import { describe, expect, it } from 'vitest';
import {
  N,
  NA,
  cleanTitle,
  cleanTitleV3,
  lightNormalize,
  looksLikeImprint,
  looksLikeMojibake,
  normalizeName,
  repeatsItself,
  titleSort,
} from '../src/cleanup/title-rules';
import {
  type CalibreFacts,
  type FileFacts,
  asinFromIdentifiers,
  authorGroup,
  calibreNameBytes,
  NAME_MAX_BYTES,
  proposeStage2,
  titleGroup,
} from '../src/cleanup/stage2-rules';
import { spellingLookup } from '../src/cleanup/stage2-snapshot';
import { calibreSplitsName } from '../src/cleanup/calibre-names';

const FW_SPACE = String.fromCharCode(0x3000);

function cal(over: Partial<CalibreFacts> = {}): CalibreFacts {
  return {
    title: 'Calibreの題名',
    titleSort: 'Calibreの題名',
    authors: ['Unknown'],
    authorSort: 'Unknown',
    tags: [],
    hasCover: false,
    cover: null,
    identifiers: {},
    publisher: null,
    languages: [],
    illustrators: [],
    ...over,
  };
}

function file(over: Partial<FileFacts> = {}): FileFacts {
  return {
    title: 'ファイルの題名',
    creators: [{ name: '著者一', role: 'aut' }],
    publishers: [],
    languages: [],
    identifiers: [],
    asin: null,
    cover: null,
    ...over,
  };
}

const byField = (props: ReturnType<typeof proposeStage2>, field: string) =>
  props.filter((p) => p.field === field);

describe('title cleaning', () => {
  it('removes store/bonus markers, labels, the [author] prefix; keeps volumes and subtitles', () => {
    expect(cleanTitle('【電子版限定特典付き】毒の王 3' + FW_SPACE + '最強の力に覚醒した俺は')).toBe(
      '毒の王 3 最強の力に覚醒した俺は',
    );
    expect(cleanTitle('妄想少女の観測する世壊【電子特典付き】 (MF文庫J)')).toBe(
      '妄想少女の観測する世壊',
    );
    expect(cleanTitle('[喬林知] まるマシリーズ11')).toBe('まるマシリーズ11');
    expect(cleanTitle('お前は俺のモノだろ？～俺様社長の独占溺愛～【3】 (チュールキス)')).toBe(
      'お前は俺のモノだろ？～俺様社長の独占溺愛～ 3',
    );
    // 【…】 that are part of the title stay.
    expect(cleanTitle('【急募】猜疑王の契約王妃（※短期のお仕事です）')).toBe(
      '【急募】猜疑王の契約王妃（※短期のお仕事です）',
    );
    expect(cleanTitle('ワイの本当の職業が【性騎士】とか言えない 2')).toBe(
      'ワイの本当の職業が【性騎士】とか言えない 2',
    );
  });

  it('keeps edition and omnibus markers (decided), unlike rules_v3', () => {
    expect(cleanTitle('天才クズ教師の悪堕ち令嬢育成論【電子特別版】')).toBe(
      '天才クズ教師の悪堕ち令嬢育成論【電子特別版】',
    );
    expect(cleanTitle('北の砦にて ： 1 【新装版】')).toBe('北の砦にて ： 1 【新装版】');
    expect(cleanTitle('魔法少女【合本版1-5巻】')).toBe('魔法少女【合本版1-5巻】');
    expect(cleanTitle('モテる男の条件（横書き版）')).toBe('モテる男の条件（横書き版）');
    expect(cleanTitleV3('天才クズ教師の悪堕ち令嬢育成論【電子特別版】')).toBe(
      '天才クズ教師の悪堕ち令嬢育成論',
    );
  });

  it('light normalization: full-width Latin, digits and spaces become half-width; Japanese punctuation stays', () => {
    expect(lightNormalize('ＮＯ推理')).toBe('NO推理');
    expect(lightNormalize('魔女の旅々２０')).toBe('魔女の旅々20');
    expect(lightNormalize(`題名${FW_SPACE}${FW_SPACE}副題`)).toBe('題名 副題');
    expect(lightNormalize('～ ― 〈〉 「」 ！ ？ ： （） 、')).toBe(
      '～ ― 〈〉 「」 ！ ？ ： （） 、',
    );
    // rules_v3's clean() turns the punctuation into ASCII (NFKC); stage 2 doesn't.
    expect(cleanTitleV3('くらしの！')).toBe('くらしの!');
    expect(cleanTitle('くらしの！')).toBe('くらしの！');
  });

  it('removes a trailing " - author" only when it names one of the authors', () => {
    expect(cleanTitle('魔法の本 - 山田太郎', ['山田太郎'])).toBe('魔法の本');
    expect(cleanTitle('魔法の本 - 第二部', ['山田太郎'])).toBe('魔法の本 - 第二部');
  });

  it('N and NA compare like rules_v3', () => {
    expect(N('魔女の旅々（２０）')).toBe(N('魔女の旅々 20'));
    expect(N('第06巻')).toBe(N('第6'));
    expect(NA('榊 一郎')).toBe(NA('榊一郎'));
  });

  it('calibre title sort: English leading articles only', () => {
    expect(titleSort('The 新しい題名 第1巻')).toBe('新しい題名 第1巻, The');
    expect(titleSort('新しい題名')).toBe('新しい題名');
  });
});

describe('names', () => {
  it('Japanese names lose the space; katakana names with a space get ・; Latin names keep it', () => {
    expect(normalizeName('榊 一郎')).toBe('榊一郎');
    expect(normalizeName(`榊${FW_SPACE}一郎`)).toBe('榊一郎');
    expect(normalizeName('ウィリアム シェークスピア')).toBe('ウィリアム・シェークスピア');
    expect(normalizeName('John  Smith')).toBe('John Smith');
    expect(normalizeName('ＡＢＣ')).toBe('ABC');
  });

  it('spots mojibake, labels and Unknown', () => {
    expect(looksLikeMojibake('縺ゅ≠繧後↑繝ｻ縺ｮ')).toBe(true);
    expect(looksLikeMojibake('魔法少女の本')).toBe(false);
    expect(looksLikeImprint('KADOKAWA 文庫')).toBe(true);
    expect(looksLikeImprint('株式会社 ディスカヴァー')).toBe(true);
    expect(looksLikeImprint('週刊少年サンデー編集部')).toBe(false);
  });

  it('reads the ASIN from the identifier forms files use', () => {
    expect(asinFromIdentifiers(['urn:uuid:1234', 'B00BB7DKVW'])).toBe('B00BB7DKVW');
    expect(asinFromIdentifiers(['urn:asin:B0ABCDEFGH'])).toBe('B0ABCDEFGH');
    expect(asinFromIdentifiers(['MOBI-ASIN:b0abcdefgh'])).toBe('B0ABCDEFGH');
    expect(asinFromIdentifiers(['9784040000000', 'isbn:4040000000'])).toBe(null);
  });
});

describe('apply classes (D6)', () => {
  it('Calibre "Unknown": the cleaned file title and the first file author, auto and unconfirmed', () => {
    const p = proposeStage2(
      cal(),
      file({
        title: '本の題名【電子特典付き】',
        creators: [
          { name: '山田 太郎', role: 'aut' },
          { name: '画家', role: 'aut' },
        ],
      }),
    );
    expect(byField(p, 'title')).toMatchObject([
      { new: '本の題名', class: 'auto', source: 'file-unconfirmed', group: 'unknown' },
    ]);
    expect(byField(p, 'title')[0].extra?.sort).toEqual({ old: 'Calibreの題名', new: '本の題名' });
    // Only the first file author (the second is often the illustrator).
    expect(byField(p, 'authors')).toMatchObject([
      { new: ['山田太郎'], class: 'auto', source: 'file-unconfirmed' },
    ]);
    // author_sort is sent empty so Calibre computes it from the new names (D5).
    expect(byField(p, 'authors')[0].extra?.author_sort).toEqual({ old: 'Unknown', new: '' });
  });

  it('metadata-processed: the file wins, even over a real-looking Calibre value', () => {
    const p = proposeStage2(
      cal({ authors: ['Google著者'], tags: ['metadata-processed'], title: 'Googleの題名' }),
      file({ title: '本当の題名' }),
    );
    expect(titleGroup(cal({ authors: ['Google著者'], tags: ['metadata-processed'] }), file())).toBe(
      'processed',
    );
    expect(byField(p, 'title')).toMatchObject([
      { new: '本当の題名', class: 'auto', source: 'file-unconfirmed' },
    ]);
    expect(byField(p, 'authors')).toMatchObject([{ new: ['著者一'], class: 'auto' }]);
  });

  it('agree: normalization only, of Calibre’s own text (cleaned, light-normalized)', () => {
    const c = cal({ authors: ['榊 一郎'], title: '魔女の旅々２０【電子特典付き】' });
    const f = file({ title: '魔女の旅々 20', creators: [{ name: '榊一郎', role: 'aut' }] });
    expect(titleGroup(c, f)).toBe('agree');
    expect(authorGroup(c, f)).toBe('agree');
    const p = proposeStage2(c, f);
    expect(byField(p, 'title')).toMatchObject([
      { new: '魔女の旅々20', class: 'auto', source: 'normalize' },
    ]);
    expect(byField(p, 'authors')).toMatchObject([
      { new: ['榊一郎'], class: 'auto', source: 'normalize' },
    ]);
  });

  it('nothing to do when Calibre already has the normalized values', () => {
    const p = proposeStage2(
      cal({ authors: ['榊一郎'], title: '題名' }),
      file({ title: '題名', creators: [{ name: '榊 一郎', role: 'aut' }] }),
    );
    expect(byField(p, 'title')).toEqual([]);
    expect(byField(p, 'authors')).toEqual([]);
  });

  it('conflict: the file value goes to review; Calibre’s own value is still normalized', () => {
    const c = cal({ authors: ['別人 太郎'], title: 'まったく別の本' });
    const p = proposeStage2(c, file({ title: '本の題名' }));
    expect(titleGroup(c, file({ title: '本の題名' }))).toBe('conflict');
    expect(byField(p, 'title')).toMatchObject([{ new: '本の題名', class: 'review' }]);
    expect(byField(p, 'authors')).toMatchObject([
      { new: ['別人太郎'], class: 'auto', source: 'normalize' },
      { new: ['著者一'], class: 'review' },
    ]);
  });

  it('an illustrator listed as Calibre’s second author is a conflict (names must be the same)', () => {
    const c = cal({ authors: ['著者一', '画家'], title: '題名' });
    expect(authorGroup(c, file({ title: '題名' }))).toBe('conflict');
  });

  it('mojibake or empty file titles, label creators and "Unknown" creators go to review', () => {
    const moji = proposeStage2(cal(), file({ title: '縺ゅ≠繧後↑繝ｻ縺ｮ' }));
    expect(byField(moji, 'title')[0]).toMatchObject({
      class: 'review',
      reason: expect.stringContaining('garbled'),
    });
    expect(byField(proposeStage2(cal(), file({ title: '' })), 'title')).toEqual([]);
    const label = proposeStage2(cal(), file({ creators: [{ name: '電撃文庫', role: 'aut' }] }));
    expect(byField(label, 'authors')[0]).toMatchObject({
      class: 'review',
      reason: expect.stringContaining('publisher or label'),
    });
    expect(
      byField(
        proposeStage2(cal(), file({ creators: [{ name: 'Unknown', role: 'aut' }] })),
        'authors',
      ),
    ).toEqual([]);
  });

  it('a file author holding two names ("A/B") goes to review', () => {
    for (const name of [
      'あずみ圭/マツモトミツアキ',
      '原作:志倉千代丸/MAGES./Nitroplus',
      '甲、乙',
    ]) {
      const p = proposeStage2(
        cal({ tags: ['metadata-processed'], authors: ['あずみ圭'] }),
        file({ creators: [{ name, role: 'aut' }] }),
      );
      expect(
        byField(p, 'authors').filter((x) => x.class === 'auto' && x.source === 'file-unconfirmed'),
      ).toEqual([]);
      expect(byField(p, 'authors').find((x) => x.class === 'review')?.reason).toContain(
        'more than one name',
      );
    }
  });

  it('translators and editors are never authors; role "none" counts as an author', () => {
    const p = proposeStage2(
      cal(),
      file({
        creators: [
          { name: '訳者', role: 'trl' },
          { name: '著者二', role: null },
        ],
      }),
    );
    expect(byField(p, 'authors')[0].new).toEqual(['著者二']);
  });

  it('keeps Calibre’s spelling of a name that differs only in case (D4)', () => {
    const names = {
      author: new Map([['abc def', 'Abc Def']]),
      publisher: new Map(),
      illustrator: new Map(),
    };
    const p = proposeStage2(cal(), file({ creators: [{ name: 'abc def', role: 'aut' }] }), {
      spelling: spellingLookup(names),
    });
    expect(byField(p, 'authors')[0].new).toEqual(['Abc Def']);
  });
});

describe('covers, identifiers, publisher, language, illustrators', () => {
  const cover = (w: number, h: number, dhash = 'ffffffffffffffff') => ({
    entry: 'OEBPS/cover.jpg',
    mediaType: 'image/jpeg',
    bytes: 1000,
    sha256: 'a'.repeat(64),
    width: w,
    height: h,
    dhash,
  });

  it('a cover when Calibre has none, or the file’s is larger, or (processed) a different picture (D2)', () => {
    expect(
      byField(proposeStage2(cal(), file({ cover: cover(800, 1200) })), 'cover')[0],
    ).toMatchObject({ class: 'auto', reason: 'Calibre has no cover' });
    const has = { hasCover: true, cover: { width: 500, height: 750, dhash: 'ffffffffffffffff' } };
    expect(
      byField(proposeStage2(cal(has), file({ cover: cover(800, 1200) })), 'cover')[0].reason,
    ).toContain('larger');
    expect(
      byField(
        proposeStage2(
          cal({ ...has, cover: { width: 800, height: 1200, dhash: 'ffffffffffffffff' } }),
          file({ cover: cover(800, 1200) }),
        ),
        'cover',
      ),
    ).toEqual([]);
    const processed = {
      ...has,
      tags: ['metadata-processed'],
      cover: { width: 800, height: 1200, dhash: '0000000000000000' },
    };
    expect(
      byField(proposeStage2(cal(processed), file({ cover: cover(800, 1200) })), 'cover')[0].reason,
    ).toContain('different picture');
    // Re-encoded (distance ≤ 5): left alone.
    const near = { ...processed, cover: { width: 800, height: 1200, dhash: 'fffffffffffffff0' } };
    expect(byField(proposeStage2(cal(near), file({ cover: cover(800, 1200) })), 'cover')).toEqual(
      [],
    );
  });

  it('ASIN as amazon_jp next to the other identifiers; another amazon_jp goes to review', () => {
    const p = proposeStage2(cal({ identifiers: { isbn: '978' } }), file({ asin: 'B0ABCDEFGH' }));
    expect(byField(p, 'identifiers')[0]).toMatchObject({
      class: 'auto',
      new: { isbn: '978', amazon_jp: 'B0ABCDEFGH' },
    });
    expect(
      byField(
        proposeStage2(
          cal({ identifiers: { amazon_jp: 'B0ZZZZZZZZ' } }),
          file({ asin: 'B0ABCDEFGH' }),
        ),
        'identifiers',
      )[0].class,
    ).toBe('review');
    expect(
      byField(
        proposeStage2(
          cal({ identifiers: { amazon_jp: 'b0abcdefgh' } }),
          file({ asin: 'B0ABCDEFGH' }),
        ),
        'identifiers',
      ),
    ).toEqual([]);
  });

  it('publisher and languages only when Calibre has none; illustrators from role ill', () => {
    const f = file({
      publishers: ['ＫＡＤＯＫＡＷＡ'],
      languages: ['ja'],
      creators: [
        { name: '著者一', role: 'aut' },
        { name: '画家 一', role: 'ill' },
      ],
    });
    const p = proposeStage2(cal(), f);
    expect(byField(p, 'publisher')[0].new).toBe('KADOKAWA');
    expect(byField(p, 'languages')[0].new).toEqual(['jpn']);
    expect(byField(p, 'illustrator')[0].new).toEqual(['画家一']);
    const full = proposeStage2(cal({ publisher: 'X', languages: ['jpn'], illustrators: ['Y'] }), f);
    expect(byField(full, 'publisher')).toEqual([]);
    expect(byField(full, 'languages')).toEqual([]);
    expect(byField(full, 'illustrator')).toEqual([]);
    // No #illustrator column in the library: nothing proposed.
    expect(byField(proposeStage2(cal({ illustrators: null }), f), 'illustrator')).toEqual([]);
  });
});

describe('titles Calibre would turn into bad folder names (NAS run 2026-11-14)', () => {
  const longVolume =
    '恋した人は、妹の代わりに死んでくれと言った。2―妹と結婚した片思い相手がなぜ今さら私のもとに？と思ったら―';
  const series =
    '恋した人は、妹の代わりに死んでくれと言った。―妹と結婚した片思い相手がなぜ今さら私のもとに？と思ったら―';

  it('a file title that says itself twice (series name added) and fits goes to review', () => {
    // (The long one, 288 bytes at 8260, is fitted instead: the next tests.)
    expect(
      repeatsItself(cleanTitle(`${longVolume}【電子書籍限定書き下ろしSS付き】 ${series}`)),
    ).toBe(true);
    // A store's series tag after the title goes with the title rules (stage 4 rules 25).
    expect(cleanTitle('怪盗探偵山猫 「怪盗探偵山猫」シリーズ')).toBe('怪盗探偵山猫');
    for (const t of [
      'Another エピソードS（角川文庫版） Another',
      'おしかけメイド隊2 おしかけメイド隊シリーズ',
    ]) {
      expect(repeatsItself(cleanTitle(t)), t).toBe(true);
      const p = proposeStage2(cal(), file({ title: t }));
      expect(byField(p, 'title'), t).toMatchObject([{ class: 'review' }]);
      expect(byField(p, 'title')[0].reason).toContain('says itself twice');
    }
    // Not a repeat: short parts, or different words.
    for (const t of [
      '魔女の旅々 20',
      'ソードアート・オンライン プログレッシブ',
      'Re:ゼロ Re:ゼロ',
      '本の題名 上',
    ]) {
      expect(repeatsItself(t), t).toBe(false);
    }
  });

  it('measures names the way calibre 9.18 builds them (95 characters + " (id)" for the folder)', () => {
    // The folder the NAS refused: 95 characters of the title + " (8260)" = 288 bytes.
    expect(calibreNameBytes(8260, `${longVolume} ${series}`, '永野水貴')).toBe(288);
    expect(calibreNameBytes(8262, series, '永野水貴')).toBeLessThanOrEqual(NAME_MAX_BYTES);
    expect(calibreNameBytes(1, 'A'.repeat(300), 'B')).toBe(100);
  });

  it('a title change too long for the disk is fitted, not sent to review (2026-11-22)', () => {
    // A genuinely long title (no repeat): too long once Japanese characters are kept, so it is
    // cut to fit, with "…"; the other fields go on.
    const long = 'あ'.repeat(90);
    const p = proposeStage2(
      cal(),
      file({ title: long, creators: [{ name: '著者', role: 'aut' }], publishers: ['出版社'] }),
      { calibreId: 12345 },
    );
    const [t] = byField(p, 'title');
    expect(t).toMatchObject({ class: 'auto', fit: { from: long, step: 'cut' } });
    expect((t.new as string).endsWith('…')).toBe(true);
    expect(calibreNameBytes(12345, t.new as string, '著者')).toBeLessThanOrEqual(NAME_MAX_BYTES);
    expect(byField(p, 'authors')).toMatchObject([{ class: 'auto', new: ['著者'] }]);
    expect(byField(p, 'publisher')).toMatchObject([{ class: 'auto' }]);
    // A title that fits is never touched.
    const [short] = byField(
      proposeStage2(cal(), file({ title: 'あ'.repeat(60) }), { calibreId: 12345 }),
      'title',
    );
    expect(short).toMatchObject({ class: 'auto', new: 'あ'.repeat(60) });
    expect(short.fit).toBeUndefined();
  });

  it("an author change with a too-long Calibre title: Calibre's own title is fitted, the author goes in", () => {
    const c = cal({ title: 'い'.repeat(95), authors: ['Unknown'] });
    const p = proposeStage2(
      c,
      file({ title: 'い'.repeat(95), creators: [{ name: '著者', role: 'aut' }] }),
      { calibreId: 7 },
    );
    const [t] = byField(p, 'title');
    expect(t).toMatchObject({ class: 'auto', source: 'normalize', fit: { step: 'cut' } });
    expect(calibreNameBytes(7, t.new as string, '著者')).toBeLessThanOrEqual(NAME_MAX_BYTES);
    expect(byField(p, 'authors')).toMatchObject([{ class: 'auto', new: ['著者'] }]);
  });

  it('a title said twice that is too long is fitted (the repeat removed); one that fits stays in review', () => {
    const vol =
      '恋した人は、妹の代わりに死んでくれと言った。2―妹と結婚した片思い相手がなぜ今さら私のもとに？と思ったら―';
    const ser =
      '恋した人は、妹の代わりに死んでくれと言った。―妹と結婚した片思い相手がなぜ今さら私のもとに？と思ったら―';
    const p = proposeStage2(
      cal(),
      file({ title: `${vol}【電子書籍限定書き下ろしSS付き】 ${ser}` }),
      {
        calibreId: 8260,
      },
    );
    expect(byField(p, 'title')).toMatchObject([{ class: 'auto', new: vol, reason: null }]);
    const q = proposeStage2(cal(), file({ title: 'HAPPINESS HAPPINESS 3' }), { calibreId: 8260 });
    expect(byField(q, 'title')).toMatchObject([{ class: 'review', new: 'HAPPINESS HAPPINESS 3' }]);
  });

  it('a first author too long on its own stays in review (bad data, 38199)', () => {
    const author = 'ハルヒと出会ってから俺はすっかり忘れた言葉だが'.repeat(6);
    const p = proposeStage2(
      cal({ authors: ['Unknown'] }),
      file({ title: '涼宮ハルヒの退屈', creators: [{ name: author, role: 'aut' }] }),
      { calibreId: 38199 },
    );
    expect(byField(p, 'authors')).toMatchObject([{ class: 'review' }]);
    expect(byField(p, 'title')).toMatchObject([{ class: 'auto', new: '涼宮ハルヒの退屈' }]);
  });
});

describe('names Calibre would split (NAS run 2026-11-15)', () => {
  it('keeps a full-width ＆ (NFKC would make "&", which Calibre splits into two authors)', () => {
    expect(normalizeName('蛇蔵＆海野凪子')).toBe('蛇蔵＆海野凪子');
    expect(normalizeName('島田フミカネ＆Ｐｒｏｊｅｋｔ Ｗｏｒｌｄ Ｗｉｔｃｈｅｓ')).toBe(
      '島田フミカネ＆ProjektWorldWitches',
    );
    // Calibre's own name is tidied without turning ＆ into &.
    const p = proposeStage2(
      cal({ authors: ['蛇蔵＆海野 凪子'], title: '題名' }),
      file({ title: '題名' }),
    );
    for (const x of byField(p, 'authors')) expect((x.new as string[]).join('')).not.toContain('&');
  });

  it('a file author holding ＆ goes to review like other names holding two names', () => {
    const p = proposeStage2(
      cal(),
      file({ creators: [{ name: '原作 島田フミカネ＆Projekt World Witches', role: 'aut' }] }),
    );
    expect(byField(p, 'authors')).toMatchObject([{ class: 'review' }]);
    expect(byField(p, 'authors')[0].reason).toContain('more than one name');
  });

  it('a file author Calibre splits at "and" / "with" goes to review (29728, calibre 9.18)', () => {
    // calibre's string_to_authors: "Tôwa and Huuka Kazabana" -> ["Tôwa", "Huuka Kazabana"].
    for (const name of [
      'Tôwa and Huuka Kazabana',
      'Usata Nonohara AND Ox',
      'A with B',
      'A, and B',
    ]) {
      const p = proposeStage2(cal(), file({ creators: [{ name, role: 'aut' }] }));
      expect(byField(p, 'authors'), name).toMatchObject([{ class: 'review' }]);
      expect(byField(p, 'authors')[0].reason).toContain('more than one name');
    }
    // One name to Calibre: written as before.
    for (const name of ['Rand Paul', 'Withers', 'Sandy Andersen']) {
      const p = proposeStage2(cal(), file({ creators: [{ name, role: 'aut' }] }));
      expect(byField(p, 'authors'), name).toMatchObject([{ class: 'auto' }]);
    }
  });

  it('calibreSplitsName follows calibre 9.18 (checked with string_to_authors)', () => {
    const split = ['A & B', 'A AND B', 'A And B', 'A　and　B', 'A  with  B', 'Smith, and Jones'];
    const whole = ['A, B', 'A and', 'and B', 'Rand Paul', 'A ＆ B', 'A et B', 'Withers', 'A,and B'];
    for (const n of split) expect(calibreSplitsName(n), n).toBe(true);
    for (const n of whole) expect(calibreSplitsName(n), n).toBe(false);
  });
});

describe("values a later cleanup stage wrote are Calibre's own (tier 4, 2026-11-24)", () => {
  // A new analysis would have written 179 file values back over stage 4's (4407's 100 anthology
  // authors -> "tree編集部", 江口連 -> "Ren Eguchi"): the Google run's marks outlived its values.
  const processed = { tags: ['metadata-processed'] };

  it("a processed book: the file's title and authors go to review, never automatic, over a later stage's value", () => {
    const c = cal({
      ...processed,
      title: '新世界より（下）',
      authors: ['貴志祐介'],
      owned: ['title', 'authors'],
    });
    const p = proposeStage2(
      c,
      file({ title: '新世界より 03', creators: [{ name: 'Yusuke Kishi', role: 'aut' }] }),
    );
    expect(byField(p, 'title')).toMatchObject([{ class: 'review', new: '新世界より 03' }]);
    expect(byField(p, 'authors')).toMatchObject([{ class: 'review', new: ['Yusuke Kishi'] }]);
    // Without the later stage's write the same book is the Google run's and takes the file's.
    const before = proposeStage2(
      { ...c, owned: [] },
      file({ title: '新世界より 03', creators: [{ name: 'Yusuke Kishi', role: 'aut' }] }),
    );
    expect(byField(before, 'title')).toMatchObject([{ class: 'auto' }]);
    expect(byField(before, 'authors')).toMatchObject([{ class: 'auto' }]);
  });

  it("an Unknown-author book: a title a later stage wrote goes to review; its Unknown author still takes the file's", () => {
    const c = cal({ title: 'ストアの題名', authors: ['Unknown'], owned: ['title'] });
    const p = proposeStage2(
      c,
      file({ title: 'ファイルの題名', creators: [{ name: '著者一', role: 'aut' }] }),
    );
    expect(byField(p, 'title')).toMatchObject([{ class: 'review' }]);
    expect(byField(p, 'authors')).toMatchObject([{ class: 'auto', new: ['著者一'] }]);
  });

  it("a later stage's value is never normalized automatically", () => {
    const c = cal({
      ...processed,
      title: 'ＮＯＶＥＬ｜題名',
      authors: ['山田 太郎'],
      owned: ['title', 'authors'],
    });
    const p = proposeStage2(
      c,
      file({ title: 'ＮＯＶＥＬ｜題名', creators: [{ name: '山田 太郎', role: 'aut' }] }),
    );
    expect(
      p.filter((x) => (x.field === 'title' || x.field === 'authors') && x.class === 'auto'),
    ).toEqual([]);
  });

  it("a later stage's cover isn't replaced for being another picture; a larger file cover still is", () => {
    const cover = {
      width: 600,
      height: 900,
      dhash: 'ffffffffffffffff',
      bytes: 1,
      mediaType: 'image/jpeg',
    } as never;
    const fc = (w: number, h: number) =>
      ({
        entry: 'c.jpg',
        sha256: 'x',
        width: w,
        height: h,
        mediaType: 'image/jpeg',
        bytes: 1,
        dhash: '0000000000000000',
      }) as never;
    const c = cal({ ...processed, hasCover: true, cover, owned: ['cover'] });
    expect(byField(proposeStage2(c, file({ cover: fc(600, 900) })), 'cover')).toEqual([]);
    expect(
      byField(proposeStage2({ ...c, owned: [] }, file({ cover: fc(600, 900) })), 'cover'),
    ).toHaveLength(1);
    expect(byField(proposeStage2(c, file({ cover: fc(900, 1400) })), 'cover')).toMatchObject([
      { reason: "The file's cover is larger" },
    ]);
  });
});
