/**
 * Bookmeter asked again for books without a link (src/cleanup/stage4/bookmeter-reask.ts): when a
 * book is due. The pass itself runs in tests/wp20d-stage4.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  bookmeterReaskKey,
  DAY_MS,
  emptyReask,
  reaskDue,
  reaskNotTheBook,
  type BookmeterReask,
} from '../src/cleanup/stage4/bookmeter-reask';
import { bookmeterStores } from './helpers/stage4-fixture';

const now = Date.UTC(2026, 11, 23, 12);
const done = (at: number, extra: Partial<BookmeterReask> = {}): BookmeterReask => ({
  at,
  oneOff: false,
  phase: 'done',
  ...extra,
});

describe('Bookmeter asked again', () => {
  it('asks every answer stored more than a day before the first look once', () => {
    const r = emptyReask(now, true);
    expect(r.oneOffBefore).toBe(now - DAY_MS);
    expect(reaskDue(now - 30 * DAY_MS, undefined, r.oneOffBefore, 60, now)).toEqual({
      due: true,
      oneOff: true,
    });
    // Answered within the last day: the age rule only.
    expect(reaskDue(now - 3_600_000, undefined, r.oneOffBefore, 60, now).due).toBe(false);
  });

  it('asks again by age after that, and never with 0 days', () => {
    const before = now - DAY_MS;
    expect(reaskDue(now - 61 * DAY_MS, done(now - 59 * DAY_MS), before, 60, now).due).toBe(false);
    expect(reaskDue(now - 90 * DAY_MS, done(now - 60 * DAY_MS), before, 60, now)).toEqual({
      due: true,
      oneOff: false,
    });
    // An answer stored after the first look, 60 days old.
    expect(reaskDue(now - 60 * DAY_MS, undefined, now - 70 * DAY_MS, 60, now).due).toBe(true);
    expect(reaskDue(now - 400 * DAY_MS, undefined, before, 0, now).due).toBe(false);
  });

  it('never asks a book still waiting for its answers, nor one whose match is held', () => {
    const before = now - DAY_MS;
    const old = now - 400 * DAY_MS;
    expect(reaskDue(old, { at: old, oneOff: true, phase: 'search' }, before, 60, now).due).toBe(
      false,
    );
    expect(reaskDue(old, done(old, { held: true }), before, 60, now).due).toBe(false);
  });

  it('keys each ask by title and day, apart from the stored search', () => {
    expect(bookmeterReaskKey('魔法使いの旅 1', now)).toBe('search-jp:魔法使いの旅 1\n@2026-12-23');
  });

  it('never takes a match whose store list is another edition’s, nor a comic across editions cut into other volumes', () => {
    const list = bookmeterStores('9784797363371', '27693446');
    // The store list names another ISBN than the book holds (the copy check's Cat Shit One JP 愛蔵版).
    expect(reaskNotTheBook({ isbn: '9784797300000' }, list, true, 'x', 'x')).toMatch(/isbn/);
    // The same ISBN, or none held: the book's own.
    expect(reaskNotTheBook({ isbn: '9784797363371' }, list, false, 'x', 'x')).toBeNull();
    expect(reaskNotTheBook({}, list, false, 'x', 'x')).toBeNull();
    // A comic's 愛蔵版 and the plain listing.
    expect(reaskNotTheBook({}, list, true, 'Cat Shit One JP 愛蔵版', 'Cat Shit One JP')).toMatch(
      /cut into other volumes/,
    );
    // A text book: the edition words decide nothing here.
    expect(reaskNotTheBook({}, list, false, '銀河 新装版', '銀河')).toBeNull();
  });
});
