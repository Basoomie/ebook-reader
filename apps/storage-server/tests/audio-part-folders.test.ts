import { describe, expect, it } from 'vitest';
import { joinPartFolders, linkNumbers } from '../src/cleanup/audio/story-order';

// WP22b follow-up: part folders Audiobookshelf 2.37.1 reads as items of their own.
describe('joinPartFolders', () => {
  const mistborn = [
    ['Mistborn 1 - The Final Empire (1 of 3)', 'MISTBORN0101P01.mp3'],
    ['Mistborn 1 - The Final Empire (1 of 3)', 'MISTBORN0101P02.mp3'],
    ['Mistborn 1 - The Final Empire (2 of 3)', 'MISTBORN0102P01.mp3'],
    ['Mistborn 1 - The Final Empire (3 of 3)', 'MISTBORN0103P01.mp3'],
  ];

  it('joins part folders into the book, numbered in story order', () => {
    expect(joinPartFolders(mistborn)).toEqual({
      numbered: true,
      names: [
        '01 MISTBORN0101P01.mp3',
        '02 MISTBORN0101P02.mp3',
        '03 MISTBORN0102P01.mp3',
        '04 MISTBORN0103P01.mp3',
      ],
    });
  });

  it('numbers wide enough for the book', () => {
    const many = Array.from({ length: 120 }, (_, i) => [`Part ${(i % 3) + 1}`, `t${i}.mp3`]);
    const r = joinPartFolders(many)!;
    expect(r.names[0]).toBe('001 t0.mp3');
    expect(r.names[119]).toBe('120 t119.mp3');
  });

  it('a book in one subfolder goes up unnumbered (the existing story-order rule still applies)', () => {
    expect(
      joinPartFolders([
        ['CD-less', 'a.mp3'],
        ['CD-less', 'b.mp3'],
      ]),
    ).toEqual({
      numbered: false,
      names: ['a.mp3', 'b.mp3'],
    });
  });

  it('leaves every other book as it is', () => {
    // Every file already in the book folder.
    expect(joinPartFolders([['a.mp3'], ['b.mp3']])).toBeNull();
    // ABS disc folders one level down: ABS joins them itself.
    expect(
      joinPartFolders([
        ['Disc 1', 'a.mp3'],
        ['CD2', 'b.mp3'],
        ['disk 03', 'c.mp3'],
      ]),
    ).toBeNull();
    // A file at the top beside folders.
    expect(joinPartFolders([['a.mp3'], ['Part 2', 'b.mp3']])).toBeNull();
    // Folders whose names differ by more than their numbers may be different books.
    expect(
      joinPartFolders([
        ['Book One', 'a.mp3'],
        ['Bonus Stories', 'b.mp3'],
      ]),
    ).toBeNull();
    expect(
      joinPartFolders([
        ['Vol 1 - A', 'a.mp3'],
        ['Vol 2 - B', 'b.mp3'],
      ]),
    ).toBeNull();
  });

  it('the joined names sort and number as ABS reads them (first number = track)', () => {
    const r = joinPartFolders(mistborn)!;
    const tracks = r.names.map((n) => parseInt(n.match(/\d{1,4}/)![0], 10));
    expect(tracks).toEqual([1, 2, 3, 4]);
    // Already in name order: no further numbering.
    expect(linkNumbers(r.names)).toBeNull();
  });
});
