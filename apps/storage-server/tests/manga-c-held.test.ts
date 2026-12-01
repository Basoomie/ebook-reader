/**
 * Manga part C's held books (docs/design/manga-c-held-plan.md, approved 2026-12-01): the pure rules
 * of plan C (two layouts of one volume), F (another scan of a library volume) and G, J, K, L (the
 * store pick and the names). Plans A, B and E run in manga-c-convert.test.ts (a run end to end)
 * and manga-c-identify.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { sameInTwoLayouts } from '../src/cleanup/arrivals/layouts';
import { nameKey, parseBwKinds, pickRecord } from '../src/cleanup/arrivals/identify-pictures';
import { bookNames } from '../src/cleanup/arrivals/identify-names';
import { otherScanVerdict } from '../src/cleanup/arrivals/other-scan';
import type { PageHashes } from '../src/cleanup/arrivals/extras';
import { DEFAULT_PICTURE_RULES } from '../src/cleanup/stage3-pictures';
import type { ImageFact } from '../src/cleanup/stage3-rules';

/** A page hash of its own (well apart from every other one), and one moved by `bits` bits. */
const hash = (n: number): string => {
  let x = BigInt(n + 1) * 0x9e3779b97f4a7c15n;
  x &= (1n << 64n) - 1n;
  x ^= x >> 29n;
  x = (x * 0xbf58476d1ce4e5b9n) & ((1n << 64n) - 1n);
  x ^= x >> 32n;
  return x.toString(16).padStart(16, '0');
};
const moved = (h: string, bits: number): string => {
  let x = BigInt(`0x${h}`);
  for (let i = 0; i < bits; i++) x ^= 1n << BigInt(i * 7);
  return x.toString(16).padStart(16, '0');
};
const page = (h: string, halves: string[] = []): PageHashes => ({ whole: h, halves, chroma: 0 });

describe('manga C held books, plan C: the same pages in two layouts', () => {
  const single = Array.from({ length: 12 }, (_, i) => page(hash(i)));
  // The joined copy: pages 1-10, then one wide picture whose halves are pages 11 and 12.
  const joined = [...single.slice(0, 10), page(hash(500), [hash(10), hash(11)])];

  it('single pages and joined spreads are one volume in two layouts', () => {
    expect(sameInTwoLayouts(single, joined, 4)).toBe(true);
    expect(sameInTwoLayouts(joined, single, 4)).toBe(true);
  });

  it('a page either copy lacks keeps them apart (never shown to be there)', () => {
    expect(sameInTwoLayouts(single.slice(0, 11), joined, 4)).toBe(false);
    expect(sameInTwoLayouts([...single, page(hash(900))], joined, 4)).toBe(false);
  });

  it('two copies without a joined spread are for D1’s own rules, not this one', () => {
    expect(sameInTwoLayouts(single, single, 4)).toBe(false);
  });
});

describe('manga C held books, plan F: another scan of a library volume', () => {
  const lib: ImageFact[] = Array.from({ length: 40 }, (_, i) => ({
    phash: hash(i),
    side: 1200,
    quant: 4,
    chroma: 0,
  }));
  // Another print's scan: every page 6 bits away (D1's 4-bit identity misses it).
  const scan = (side: number, from = lib): ImageFact[] =>
    from.map((p) => ({ ...p, phash: moved(p.phash, 6), side }));

  it('a sharper scan with every page of the library copy replaces it', () => {
    expect(otherScanVerdict(scan(3040), lib, DEFAULT_PICTURE_RULES).verdict).toBe('better');
  });

  it('a scan no sharper, with nothing the library copy lacks, is not added', () => {
    expect(otherScanVerdict(scan(1000), lib, DEFAULT_PICTURE_RULES).verdict).toBe('copy');
  });

  it('a sharper scan missing a page of the library copy is for you to look at', () => {
    const v = otherScanVerdict(scan(3040, lib.slice(0, 39)), lib, DEFAULT_PICTURE_RULES);
    expect(v.verdict).toBe('look');
    expect(v.measure!.unmatchedB).toHaveLength(1);
  });

  it('another volume (other pages), or too few pages in common, is not the same book', () => {
    const other: ImageFact[] = lib.map((p, i) => ({ ...p, phash: hash(1000 + i) }));
    expect(otherScanVerdict(other, lib, DEFAULT_PICTURE_RULES).verdict).toBe('different');
    expect(otherScanVerdict(scan(3040, lib.slice(0, 36)), lib, DEFAULT_PICTURE_RULES).verdict).toBe(
      'different',
    );
  });

  it('a colour edition of the volume is another edition, both stay', () => {
    const colour = scan(3040).map((p) => ({ ...p, chroma: 40 }));
    expect(otherScanVerdict(colour, lib, DEFAULT_PICTURE_RULES).verdict).toBe('different');
  });
});

describe('manga C held books, plans G, J, K, L: the store pick and the names', () => {
  const item = (url: string, title: string, tagClass: string, tag: string) =>
    `<li class="m-tile"><div class="m-book-item "><div class="m-book-item__tag-box"><span class="${tagClass}">${tag}</span></div>` +
    `<p class="m-book-item__title"><a href="${url}" class="m-book-item__title" data-x="1" title="${title}">${title}</a></p></div></li>`;
  const page = (items: string[]) => `<ul>${items.join('')}</ul>`;
  const LN = 'https://bookwalker.jp/series/1282/list/';
  const COMIC = 'https://bookwalker.jp/series/4881/list/';

  it('G: a light novel’s series is never the manga’s (each result’s own tag)', () => {
    const body = page([
      item(LN, '狼と香辛料（電撃文庫）', 'a-tag-LN', 'ラノベ'),
      item(COMIC, '狼と香辛料（電撃コミックス）', 'a-tag-comic', 'マンガ'),
    ]);
    const kinds = parseBwKinds(body);
    expect(kinds.get(LN)).toBe('ラノベ');
    const list: [string, string][] = [
      [LN, '狼と香辛料（電撃文庫）'],
      [COMIC, '狼と香辛料（電撃コミックス）'],
    ];
    expect(pickRecord('狼と香辛料 10', list, false, '狼と香辛料', [], kinds)?.[0]).toBe(COMIC);
  });

  it('G: the work of the book’s own name, wherever it stands, before a looser one', () => {
    const list: [string, string][] = [
      ...Array.from(
        { length: 8 },
        (_, i) =>
          [`https://bookwalker.jp/series/${100 + i}/list/`, `大長編ドラえもん（${i}）`] as [
            string,
            string,
          ],
      ),
      ['https://bookwalker.jp/series/125139/list/', 'ドラえもん（てんとう虫コミックス）'],
    ];
    expect(pickRecord('ドラえもん 1', list, false, 'ドラえもん', [])?.[0]).toBe(
      'https://bookwalker.jp/series/125139/list/',
    );
  });

  it('L: a series list gives two-digit volumes by the work’s name and the number', () => {
    const vols: [string, string][] = [1, 10, 25, 45].map((v) => [
      `https://bookwalker.jp/de00000000-0000-4000-8000-${String(v).padStart(12, '0')}/`,
      `ドラえもん（${String(v).replace(/[0-9]/g, (d) => String.fromCharCode(0xff10 + Number(d)))}）`,
    ]);
    expect(pickRecord('ドラえもん 25', vols, true, 'ドラえもん', [])?.[1]).toBe(
      'ドラえもん（２５）',
    );
    expect(pickRecord('ドラえもん 46', vols, true, 'ドラえもん', [])).toBeNull();
  });

  it('J: the folder’s English name is the work’s too; × and x are one letter', () => {
    const list: [string, string][] = [['https://bookwalker.jp/series/2167/list/', 'PandoraHearts']];
    expect(pickRecord('パンドラハーツ 2', list, false, 'パンドラハーツ', [])).toBeNull();
    expect(
      pickRecord('パンドラハーツ 2', list, false, 'パンドラハーツ', [], undefined, [
        'Pandora Hearts',
      ])?.[0],
    ).toBe('https://bookwalker.jp/series/2167/list/');
    expect(nameKey('キスｘシス')).toBe(nameKey('キス×シス'));
  });

  it('K: 「v01-05」 is a range of volumes; emptied brackets leave the title', () => {
    expect(
      bookNames(['Angel Beats Heaven Door vol 01-10', 'Angel Beats Heaven Door v01-05', '01']),
    ).toMatchObject({ title: 'Angel Beats Heaven Door', volume: 1 });
    expect(bookNames(['Toradora', '特装版付録 SPECIAL BOOK(第02巻)'])).toMatchObject({
      title: '特装版付録 SPECIAL BOOK',
      volume: 2,
    });
  });
});
