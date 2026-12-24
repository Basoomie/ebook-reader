/**
 * Whether a 読書メーター listing is the book's own publisher's edition (listing-publisher.ts), on
 * the listings Bookmeter links offered on 2026-12-24 with the publishers their pages name.
 */
import { describe, expect, it } from 'vitest';
import {
  listingPagePublisher,
  ownPublisher,
  samePublisher,
} from '../src/cleanup/stage4/listing-publisher';

const none = { text: '', storeTitles: [] as string[], publisher: null };
const l = (title: string, publisher: string) => ({ title, publisher });

describe('the book’s own publisher', () => {
  it('reads the publisher from a listing’s own page', () => {
    const page = '<div class="current-book-detail__publisher">出版社：KADOKAWA/角川書店</div>';
    expect(listingPagePublisher(page)).toBe('KADOKAWA/角川書店');
    expect(listingPagePublisher('<html></html>')).toBe('');
    expect(listingPagePublisher(page.replace('KADOKAWA/角川書店', '情報なし'))).toBe('');
  });

  it('takes the print listing of the same publisher, its imprints and former companies as one', () => {
    for (const [saved, pick] of [
      [
        l('武蔵坊弁慶（一）玉虫の巻 (講談社文庫)', '講談社'),
        l('武蔵坊弁慶 1 (講談社文庫 と 20-1)', '講談社'),
      ],
      [
        l('風塵の剣（七） (角川文庫)', 'KADOKAWA'),
        l('風塵の剣 (7) (角川文庫)', 'KADOKAWA/角川書店'),
      ],
      [
        l('真夜中ハートチューン（８） (週刊少年マガジンコミックス)', '講談社'),
        l('真夜中ハートチューン(8) (少年マガジンKC)', '講談社'),
      ],
      // The Kindle listing's page names no publisher; the two titles name one imprint.
      [
        l('からくり隠密影成敗(二)　弧兵衛、策謀む (新時代小説文庫)', ''),
        l('からくり隠密影成敗 (2) 弧兵衛、策謀む (新時代小説文庫)', 'KADOKAWA/富士見書房'),
      ],
      [
        l('魔王ですが起床したら城が消えていました。 (アース・スターノベル)', ''),
        l('魔王ですが起床したら城が消えていました。 (アース・スターノベル)', '泰文堂'),
      ],
    ])
      expect(ownPublisher(none, saved, pick), pick.title).toBe(true);
    expect(samePublisher('株式会社ポプラ社', 'ポプラ社')).toBe(true);
    expect(samePublisher('株式会社 一二三書房', '一二三書房')).toBe(true);
  });

  it('refuses another publisher’s edition, and one whose publisher nobody names', () => {
    const saved = l('青春の源流　（一）　源流篇 (角川文庫)', 'KADOKAWA');
    expect(ownPublisher(none, saved, l('青春の源流〈1〉源流篇', '講談社'))).toBe(false);
    expect(ownPublisher(none, saved, l('青春の源流〈1〉源流篇', ''))).toBe(false);
    expect(ownPublisher(none, l('青春の源流', ''), l('青春の源流〈1〉源流篇', ''))).toBe(false);
    expect(samePublisher('', '')).toBe(false);
    // A bare 「(文庫)」 on both names no imprint.
    expect(ownPublisher(none, l('本 (文庫)', ''), l('本 (文庫)', '竹書房'))).toBe(false);
    // Two small publishers' names that differ prove nothing.
    expect(ownPublisher(none, l('本', '宝島社'), l('本', '竹書房'))).toBe(false);
  });

  it('hears the file and its store title over the listings', () => {
    const file = { ...none, text: '発行所　株式会社新潮社' };
    const shincho = l('仮面の告白', '新潮社');
    const kawade = l('仮面の告白', '河出書房新社');
    // The link sits on another publisher's listing: only to the file's own.
    expect(ownPublisher(file, kawade, shincho)).toBe(true);
    expect(ownPublisher(file, kawade, l('仮面の告白 (河出文庫)', '河出書房新社'))).toBe(false);
    const store = { ...none, storeTitles: ['青春の源流（一）　源流篇 (角川文庫)'] };
    expect(ownPublisher(store, null, l('青春の源流', 'KADOKAWA'))).toBe(true);
    expect(ownPublisher(store, null, l('青春の源流', '講談社'))).toBe(false);
  });

  it('hears Calibre’s publisher only for a saved listing that is not the book’s at all', () => {
    const book = { ...none, publisher: 'TOブックス' };
    const pick = l('【小説2巻】本好きの下剋上', 'TOブックス');
    expect(ownPublisher(book, null, pick)).toBe(true);
    expect(ownPublisher(book, l('本好きの下剋上', '別の社'), pick)).toBe(false);
    expect(ownPublisher(none, null, pick)).toBe(false);
  });
});
