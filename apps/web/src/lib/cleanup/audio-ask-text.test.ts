/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  absLink,
  arrivalCard,
  changeAsks,
  changeNotes,
  dupChoices,
  dupChosen,
  dupSide,
  folderBook,
  recordingLine,
  runDid,
  runReportView
} from './audio-ask-text';
import type { AudioDupCopy, AudioDupGroup, LibraryChangeItem } from './cleanup-api';

describe('the library’s book on an audiobook row', () => {
  it('links to its page in Audiobookshelf only when the server found it there', () => {
    expect(absLink({ absItemUrl: 'http://abs/item/1' })).toEqual({
      href: 'http://abs/item/1',
      linkLabel: 'Open in Audiobookshelf'
    });
    expect(absLink({ absItemUrl: null }).href).toBeNull();
    expect(absLink({}).href).toBeNull();
  });
});

describe('New audiobooks to look at', () => {
  it('a better copy carries both recordings, each with the same kind of line', () => {
    const copy = (o: object) =>
      ({ paths: [], chapters: 0, codec: null, ...o }) as unknown as AudioDupCopy;
    const card = arrivalCard({
      id: 7,
      kind: 'better_copy',
      title: 'x',
      recordings: {
        new: [copy({ paths: ['torrents/a/b.m4b'], seconds: 29_520, chapters: 18 })],
        have: [copy({ paths: ['torrents/a/c.MP3'], seconds: 29_640 })]
      }
    });
    expect(card.recordings.new.map(recordingLine)).toEqual(['m4b · 8 h 12 min · with chapters']);
    expect(card.recordings.have.map(recordingLine)).toEqual(['mp3 · 8 h 14 min · no chapters']);
    // A server that does not know them: the new recording alone.
    expect(arrivalCard({ id: 7, kind: 'better_copy', title: 'x' }).recordings).toEqual({
      new: [],
      have: []
    });
  });

  it('offers a better copy’s three choices, the new copy first, and says the one made', () => {
    const card = arrivalCard({
      id: 7,
      kind: 'better_copy',
      title: 'Author/Title',
      detail: { reason: 'higher bitrate' },
      decision: null
    });
    expect(card.choices.map((c) => c.label)).toEqual([
      'Use the new copy',
      'Keep the library’s copy',
      'Keep both'
    ]);
    expect(card.lead).toBe('A better copy');
    expect(card.why).toContain('higher bitrate');
    expect(card.chosen).toBeNull();
    expect(card.folder).toBeNull();
    expect(
      arrivalCard({ id: 7, kind: 'better_copy', title: 'x', decision: 'use_new' }).chosen
    ).toBe('Use the new copy');
  });

  it('gives a held file and an archive their one choice', () => {
    expect(arrivalCard({ id: 1, kind: 'held', title: 'x' }).choices.map((c) => c.id)).toEqual([
      'add_anyway'
    ]);
    const archive = arrivalCard({ id: 2, kind: 'archive', title: 'a/b.zip', detail: {} });
    expect(archive.choices.map((c) => c.label)).toEqual(['Dismiss']);
    expect(archive.path).toBe(true);
    // A book Audiobookshelf does not show is a book of the library: its folder finds its cover.
    expect(
      arrivalCard({
        id: 3,
        kind: 'abs_missing',
        title: 'japanese/A/B',
        detail: { folder: 'japanese/A/B' }
      }).folder
    ).toBe('japanese/A/B');
  });
});

describe('Your edit or the cleanup’s?', () => {
  const item = (over: Partial<LibraryChangeItem>): LibraryChangeItem => ({
    id: 1,
    bookId: 42,
    state: 'review',
    folderFrom: 'japanese/Author/Title',
    folderTo: null,
    fields: [],
    userFields: [],
    conflicts: [],
    renames: [],
    renamesHeld: false,
    reviews: [],
    skipped: null,
    ...over
  });

  it('asks exactly what the server takes, one question per value', () => {
    const asks = changeAsks(
      item({
        conflicts: [{ field: 'title', from: 'Old', to: 'New', mine: 'Mine' }],
        absKept: [{ field: 'series', from: 'S', to: 'S', mine: null }],
        renamesHeld: true,
        reviews: [
          { kind: 'ebook_series_listening', text: 'waits' },
          { kind: 'other', text: 'Something else.' }
        ]
      })
    );
    expect(asks.map((a) => [a.field, a.choices.map((c) => `${c.id}:${c.label}`)])).toEqual([
      ['title', ['mine:Keep yours', 'ours:Use the cleanup’s']],
      ['series', ['mine:Keep Audiobookshelf’s', 'ours:Use the cleanup’s']],
      ['rename', ['now:Rename now (the place moves)']],
      ['move', ['now:Move now (into its series folder)']]
    ]);
    expect(asks[0].why).toBe(
      'you edited it in Audiobookshelf to “Mine”, and the cleanup now decides “New”.'
    );
    expect(asks[1].why).toContain('kept its older value “(none)”');
    expect(asks.map((a) => a.changeable)).toEqual([true, true, false, false]);
    expect(new Set(asks.map((a) => a.key)).size).toBe(4);
  });

  it('asks nothing of a book with nothing to choose, and keeps the server’s other sentences', () => {
    expect(changeAsks(item({}))).toEqual([]);
    expect(changeNotes(item({ reviews: [{ kind: 'other', text: 'Something else.' }] }))).toEqual([
      'Something else.'
    ]);
  });

  it('names a book by its folder', () => {
    expect(folderBook('japanese/Author/Series/Title')).toEqual({
      title: 'Title',
      where: 'japanese / Author / Series'
    });
  });
});

describe('Same recording twice?', () => {
  const copy = (id: number, key: string, role?: 'keep' | 'drop') =>
    ({ id, key, name: `c${id}`, paths: [`p/${id}.m4b`], role }) as never;
  const group = (over: Partial<AudioDupGroup>): AudioDupGroup =>
    ({
      id: 1,
      outcome: 'review',
      bestCopyId: 2,
      decision: null,
      copies: [copy(1, 'a'), copy(2, 'b')],
      pairs: [],
      ...over
    }) as AudioDupGroup;

  it('offers each copy alone, or both', () => {
    const g = group({});
    expect(dupChoices(g)).toEqual([
      { id: 'keep:a', label: 'Keep only the first' },
      { id: 'keep:b', label: 'Keep only the second' },
      { id: 'keep_all', label: 'Keep both' }
    ]);
    expect(dupChosen(g)).toBeNull();
    expect(
      dupChosen(group({ decision: { decision: 'keep:b', decided_by: 'user', decided_at: 1 } }))
    ).toBe('Keep only the second');
    expect(dupSide(g, g.copies[1], 1)).toBe('The second · the best guess');
  });

  it('says which copy of a proven group stays', () => {
    const g = group({ outcome: 'auto', copies: [copy(1, 'a', 'keep'), copy(2, 'b', 'drop')] });
    expect(g.copies.map((c, i) => dupSide(g, c, i))).toEqual(['Stays', 'Not needed']);
  });
});

describe('Daily runs', () => {
  it('says what a run did from its own report', () => {
    const report = JSON.stringify({
      mode: 'on',
      added: 3,
      planned: 3,
      outcomes: { new: 3, identical: 10, duplicate: 2, better: 1 },
      newReview: 1,
      aiCostUsd: 0.0312,
      changes: { mode: 'analyse', counts: { changes: 4, kept: 2, reviews: 0 } }
    });
    expect(runDid({ state: 'done', report_json: report })).toBe(
      '3 added · 12 copies · 1 better copy · 4 changes listed'
    );
    expect(runDid({ state: 'running' })).toBe('running');
    expect(runDid({ state: 'failed', error: 'no disk' })).toBe('stopped: no disk');
    expect(runDid({ state: 'stopped', error: 'Stopped on the page' })).toBe('was stopped');
    expect(
      runDid({
        state: 'stopped',
        error: 'Switched Off',
        report_json: JSON.stringify({ mode: 'on', added: 2 })
      })
    ).toBe('2 added · was stopped');
    expect(runDid({ state: 'done', report_json: JSON.stringify({ mode: 'on', added: 0 }) })).toBe(
      'nothing new'
    );
    const view = runReportView(JSON.parse(report));
    expect(view.happened.map((x) => `${x.n} ${x.label}`)).toEqual([
      '3 added to the library',
      '12 copies of books you have, not added',
      '1 better copies, left for you',
      '1 new for you to look at'
    ]);
    expect(view.changed.map((x) => `${x.n} ${x.label}`)).toEqual([
      '4 changes listed (Preview)',
      '2 kept as built'
    ]);
    expect(view.aiCost).toBe('$0.03');
  });
});
