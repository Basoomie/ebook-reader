/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  en5Bar,
  en5CheckText,
  en5CountLines,
  en5GateRows,
  en5GateTable,
  en5PauseLine,
  isEn5Status
} from './stage5-en-text';
import { turnOnGenresTagsEnCopy } from '$lib/confirm/confirm-copy';

const score = (right: number | null, found: number | null) => ({
  books: 10,
  applied: 20,
  right: 18,
  core: 12,
  found: 11,
  rightPercent: right,
  foundPercent: found
});

describe('English stage 5 card words', () => {
  it('tells an English status from a Japanese one', () => {
    expect(isEn5Status({ english: true })).toBe(true);
    expect(isEn5Status({ progress: { gate: { final: {} } } })).toBe(false);
    expect(isEn5Status(null)).toBe(false);
  });

  it('shows the models and decide phases as bars, nothing once done', () => {
    const base = {
      startedAt: 0,
      finishedAt: null,
      items: 437,
      labeledItems: 131,
      decided: 100,
      wait: null,
      costUsd: null,
      gate: null,
      counts: null,
      error: null
    };
    const models = en5Bar({ ...base, phase: 'models', answers: { answered: 437 } });
    expect(models?.label).toBe('Asking the two models: 437 of 874 answers');
    expect(models?.fraction).toBe(0.5);
    expect(en5Bar({ ...base, phase: 'decide', answers: null })?.label).toBe(
      'Deciding each book: 100 of 437 books'
    );
    expect(en5Bar({ ...base, phase: 'done', answers: null })).toBeNull();
  });

  it('says what the run would change, with the labeled books in Review', () => {
    const lines = en5CountLines({
      books: 434,
      added: 1335,
      removed: 77,
      imported: 77,
      noFormat: 12,
      noTerms: 6,
      held: 25
    });
    expect(lines[0]).toBe('434 books to change: 1,335 tags added, 77 taken off.');
    expect(lines.some((l) => l.startsWith('25 books have a term that waits'))).toBe(true);
    expect(en5CountLines(null)).toEqual([]);
  });

  it('reads the gate on the held-out half and marks paused fields', () => {
    const rows = en5GateRows({
      build: { genres: score(94.4, 94.9), subjects: score(95, 100), tags: score(89.7, 84.6) },
      held: { genres: score(96.1, 100), subjects: score(97, 100), tags: score(81.8, 86.4) },
      below: ['tags: 81.8 % right (bar 95 %)'],
      held_fields: { genres: false, tags: true }
    });
    expect(rows.map((r) => [r.field, r.right, r.paused])).toEqual([
      ['genres', '96.1 %', false],
      ['subjects', '97 %', false],
      ['tags', '81.8 %', true]
    ]);
    expect(
      en5PauseLine({ field: 'tags', reason: 'gate', detail: '81.8 % right', pausedAt: 0 })
    ).toBe(
      'Story tags: paused because these rules measured below its bar (81.8 % right). A change that adds one waits.'
    );
  });

  it('asks before On with the books it writes and the books it holds', () => {
    const c = turnOnGenresTagsEnCopy({ books: 409, review: 25, pausedTags: true });
    expect(c.title).toBe('Write genres and tags into 409 books in Calibre?');
    expect(c.message.join(' ')).toContain('25 labeled books');
    expect(c.message.join(' ')).toContain('Story tags are paused');
  });

  it('says the check in one sentence and lists it with its bars', () => {
    const g = {
      build: { genres: score(94.4, 94.9), subjects: score(95, 100), tags: score(89.7, 84.6) },
      held: { genres: score(96.1, 100), subjects: score(97, 100), tags: score(81.8, 86.4) },
      below: ['tags: 81.8 % right (bar 95 %)'],
      held_fields: { genres: false, tags: true }
    };
    expect(en5CheckText(g)).toBe(
      'Story tags were 81.8 % right when these rules were measured; the bar is 95 %.'
    );
    expect(en5CheckText({ ...g, below: [] })).toBe(
      'On the labeled books: genres 96.1 % right, story tags 81.8 % right.'
    );
    const rows = en5GateTable(g, { genresRight: 95, tagsRight: 95, genresFound: 0, tagsFound: 0 });
    expect(rows.map((r) => [r.label, r.bar, r.ok])).toEqual([
      ['Genres and subjects', '95 % right', true],
      ['Subjects', '', null],
      ['Story tags', '95 % right', false]
    ]);
  });
});
