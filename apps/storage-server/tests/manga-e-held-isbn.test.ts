/**
 * Manga part E, 12b: a held picture book identified by the ISBN its pages print.
 * The replay runs the 94 held picture folders of 2026-12-02 (their names as recorded, the text
 * lines with digits NDLOCR-Lite read off their first 3 and last 6 pages, openBD's real answers;
 * fixtures/held-isbn) through the step the import runs.
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { isbnValid, openbdAuthors, pageIsbns } from '../src/cleanup/arrivals/identify-isbn';
import { pagesIsbnStep, type IdentifyState } from '../src/cleanup/arrivals/identify-pictures';
import type { MokuroDoc } from '../src/ocr/ocr-text';

const FX = path.join(__dirname, 'fixtures', 'held-isbn');
const doc = (lines: string[]): MokuroDoc => ({
  pages: [{ img_path: '0001.jpg', blocks: [{ box: [0, 0, 1, 1], lines }] }],
});

describe('ISBNs on the pages', () => {
  it('reads valid ISBN-13s, written with hyphens, spaces or full-width digits', () => {
    expect(isbnValid('9784088742786')).toBe(true);
    expect(isbnValid('9784088742787')).toBe(false);
    expect(isbnValid('9799799999999')).toBe(false);
    expect(
      pageIsbns(
        doc([
          'ISBN978-4-08-874278-6 C9979 ¥390E',
          'ＩＳＢＮ９７８－４－８４０２－２４６６－６',
          '9790064889784',
        ]),
      ),
    ).toEqual(['9784088742786', '9784840224666']);
  });
  it("reads openBD's author field as names", () => {
    expect(openbdAuthors('竹宮,ゆゆこ,1978- 絶叫')).toEqual(['竹宮ゆゆこ', '絶叫']);
    expect(openbdAuthors('武内,直子')).toEqual(['武内直子']);
    expect(openbdAuthors('ばったん')).toEqual(['ばったん']);
  });
});

interface HeldBook {
  unit: number;
  names: IdentifyState['names'];
  native: string | null;
  alt: boolean;
  ndlPrints: NonNullable<IdentifyState['ndlPrints']>;
  held: string;
  lines: string[];
}

describe('the 94 held picture folders, replayed', () => {
  it('identifies each book its pages and openBD agree on, and holds the rest with what they showed', async () => {
    const books = JSON.parse(
      fs.readFileSync(path.join(FX, 'held-books.json'), 'utf8'),
    ) as HeldBook[];
    const openbd = fs.readFileSync(path.join(FX, 'openbd.json'));
    const queue = {
      enqueue: () => ({ id: 1 }),
      requestState: () => 'done',
      readAnswer: () => openbd,
    };
    const deps = {
      db: null,
      queue,
      manga: () => new Map(),
      coverMaxBits: 12,
      anilist: () => true,
      libraryId: 'm',
    } as never;
    const out: { unit: number; title: string; isbn: string | null; held: string | null }[] = [];
    for (const b of books) {
      let st: IdentifyState = {
        names: b.names,
        native: b.native,
        alt: b.alt,
        ndlPrints: b.ndlPrints,
        step: 'pagesCheck',
        held: b.held,
        pages: { why: b.held, jobId: 1, done: true },
      };
      st = await pagesIsbnStep(deps, b.unit, st, () => doc(b.lines), false);
      if (st.step === 'pagesOpenbd')
        st = await pagesIsbnStep(deps, b.unit, st, () => doc(b.lines), false);
      expect(st.step).toBe('decided');
      out.push({
        unit: b.unit,
        title: `${b.names.title} ${b.names.volume ?? ''}`.trim(),
        isbn: st.identity?.identifiers?.isbn ?? null,
        held: st.identity ? null : (st.held ?? null),
      });
    }
    const ok = out.filter((o) => o.isbn);
    // Every identification: the record names the folder's own work and volume (checked by eye,
    // 2026-12-02: Sailor Moon 6-18, よつばと! 1-7 and 14, To LOVEる 1-17, とらドラ! 2-3, 姉の友人,
    // 夏目友人帳 公式ファンブック).
    const byTitle = Object.fromEntries(ok.map((o) => [o.title, o.isbn]));
    expect(byTitle['美少女戦士セーラームーン 14']).toBe('9784061788268');
    expect(byTitle['よつばと 14'] ?? byTitle['よつばと! 14']).toBe('9784048937054');
    expect(Object.values(byTitle)).toContain('9784088745435'); // To LOVEる 10
    expect(byTitle['姉の友人']).toBe('9784845860593');
    // Never identified: the anthology under another name, しろくまカフェ (flavours, no numbers),
    // and the two ISBNs openBD doesn't list.
    for (const o of out.filter((x) => /しろくまカフェ|アンソロジー|Netsuzou/.test(x.title))) {
      expect(o.isbn).toBeNull();
      expect(o.held).toMatch(/its pages print/);
    }
    // A book whose pages print no ISBN keeps its reason, with that said.
    expect(out.filter((o) => !o.isbn).every((o) => /\(its pages print/.test(o.held ?? ''))).toBe(
      true,
    );
    console.log(
      `identified ${ok.length} of ${out.length}\n` +
        out
          .map(
            (o) => `${o.isbn ? 'ID  ' : 'HELD'} ${o.title} ${o.isbn ?? ''} ${o.isbn ? '' : o.held}`,
          )
          .join('\n'),
    );
    expect(ok.length).toBeGreaterThanOrEqual(40);
  });
});
