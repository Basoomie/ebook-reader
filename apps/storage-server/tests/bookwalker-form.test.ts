/**
 * The same work's other form (author.ts pageOtherForm), on real pages: every book of both
 * libraries whose form differs from its saved BOOK☆WALKER page's (163, snapshot of 2026-12-15,
 * each read), and one in 115 of the books whose forms agree.
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { pageForm, pageOtherForm, type PagePeople } from '../src/cleanup/wrong-volume/author';

interface Row {
  k: string;
  title: string;
  authors: string[];
  kind: 'text' | 'manga' | null;
  page: PagePeople;
  label: 'other' | 'same' | 'undecided';
}
const rows = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'bookwalker-form-labeled.json'), 'utf8'),
) as Row[];
const proven = (r: Row) => pageOtherForm(r.kind, r.authors, r.page) !== null;

describe('a BOOK☆WALKER page of the same work’s other form', () => {
  it('holds the labeled books', () => {
    const n = (l: Row['label']) => rows.filter((r) => r.label === l).length;
    expect([n('other'), n('same'), n('undecided')]).toEqual([152, 305, 6]);
  });

  it('never takes the page of a book whose page is its own (right out of filled: all)', () => {
    expect(rows.filter((r) => r.label !== 'other' && proven(r)).map((r) => r.k)).toEqual([]);
  });

  it('proves every page read as the other form (filled: 152 of 152)', () => {
    expect(rows.filter((r) => r.label === 'other' && !proven(r)).map((r) => r.k)).toEqual([]);
  });

  it('the store’s category alone is not proof', () => {
    // 彼女たちが綴じる世界: a novel the store files under マンガ; it credits the novelist and an illustrator.
    const novel: PagePeople = {
      keywords:
        '彼女たちが綴じる世界,カノジョタチガトジルセカイ,久弥　直樹,渡辺 明夫,一迅社ブックス,マンガ,電子書籍',
      credits: [
        { role: '著者', name: '久弥 直樹' },
        { role: 'イラスト', name: '渡辺 明夫' },
      ],
    };
    expect(pageForm(novel)).toBe('comic');
    expect(pageOtherForm('text', ['久弥直樹'], novel)).toBeNull();
    // ものがたり ゆんぼくん: a manga the store files under 文芸・小説, by its own author alone.
    const manga: PagePeople = {
      keywords:
        'ものがたり ゆんぼくん 1,モノガタリユンボクン001,西原理恵子,角川文庫,文芸・小説,電子書籍',
      credits: [{ role: '著者', name: '西原理恵子' }],
    };
    expect(pageOtherForm('manga', ['西原理恵子'], manga)).toBeNull();
  });

  it('needs the book’s form: a book of unknown form is never judged', () => {
    const comic: PagePeople = {
      keywords: '雪国,ユキグニ,川端康成,空木朔子,マンガ,電子書籍',
      credits: [
        { role: '原作', name: '川端康成' },
        { role: '漫画', name: '空木朔子' },
      ],
    };
    expect(pageOtherForm(null, ['川端康成'], comic)).toBeNull();
    expect(pageOtherForm('manga', ['川端康成'], comic)).toBeNull();
    expect(pageOtherForm('text', ['川端康成'], comic)).toEqual({
      form: 'comic',
      names: ['空木朔子'],
    });
  });
});
