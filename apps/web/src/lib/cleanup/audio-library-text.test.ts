/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { libraryCopy, libraryText } from './audio-library-text';
import { STAGE6_HINTS } from './audio-build-text';
import { SWITCH_HINT } from './audio-switch-text';
import { CleanupApi } from './cleanup-api';
import { buildOnCopy, switchCopy } from '$lib/confirm/confirm-copy';

describe('the English library words (WP22b)', () => {
  it('leaves the Japanese words exactly as they are', () => {
    expect(libraryText(STAGE6_HINTS.on, 'japanese')).toBe(STAGE6_HINTS.on);
    expect(libraryText(SWITCH_HINT, null)).toBe(SWITCH_HINT);
    expect(libraryText(null, 'japanese')).toBe('');
  });

  it('names the English folders and drops the AI books', () => {
    const on = libraryText(STAGE6_HINTS.on, 'english');
    expect(on).toContain('media/audiobooks/english-new/');
    expect(on).not.toMatch(/japanese|AI books/);
    const sw = libraryText(SWITCH_HINT, 'english');
    expect(sw).toContain('english is renamed english-old and english-new english');
    expect(sw).not.toMatch(/japanese|generated|five/);
    expect(
      libraryText(
        'Plan: 143 books in japanese-new, 0 AI books in japanese-generated-new, 1,309 hard links',
        'english'
      )
    ).toBe('Plan: 143 books in english-new, 1,309 hard links');
    expect(libraryText('Waiting: the Japanese Audiobooks library', 'english')).toBe(
      'Waiting: the English Audiobooks library'
    );
  });

  it('words the switch’s confirmation for English (no "five", no Japanese folders)', () => {
    const c = libraryCopy(switchCopy(), 'english');
    const text = [c.title, ...c.message, c.confirmLabel].join(' ');
    expect(text).not.toMatch(/japanese|five|AI books/i);
    expect(c.message[0]).toBe(
      'english is renamed english-old and english-new becomes english. The library-only files (and your other files with no torrent twin) get their name under the torrents’ _from-library first; the reader’s links are rewritten to the new folders (a copy of ttsu.db is made first).'
    );
    expect(libraryText(SWITCH_HINT, 'english')).toContain(
      'the library-only files (and your other files with no torrent twin) get their name'
    );
  });

  it('words the build’s confirmation for English (no AI folder)', () => {
    const c = libraryCopy(buildOnCopy('Plan: 9 books'), 'english');
    const text = [c.title, ...c.message].join(' ');
    expect(text).toContain('metadata.json in media/audiobooks/english-new/.');
    expect(text).not.toMatch(/japanese|AI books/);
  });

  it('names the English tags', () => {
    expect(libraryText('ドラマCD: 143 rules. 複数ナレーター: 55 rules.', 'english')).toBe(
      'Dramatized: 143 rules. Multiple Narrators: 55 rules.'
    );
    expect(libraryText('ドラマCD', 'japanese')).toBe('ドラマCD');
  });

  it('changes a confirmation’s title, paragraphs and button', () => {
    const c = libraryCopy(
      {
        title: 'Delete japanese-old?',
        message: ['japanese-old goes.'],
        confirmLabel: 'Delete japanese-old'
      },
      'english'
    );
    expect(c).toEqual({
      title: 'Delete english-old?',
      message: ['english-old goes.'],
      confirmLabel: 'Delete english-old'
    });
  });
});

describe('the English view’s downloads (WP22b)', () => {
  it('name the audiobook library, like every other audiobook request', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const en = new CleanupApi('http://s', 'ttsu_x', 0, fetchImpl).withAudioLibrary('english');
    await en.audioBuildFile('moves.csv');
    await en.audioBuildFile('plan.csv');
    await en.audioArrivalsPlanFile();
    await en.audioSwitchLinksCsv();
    await en.audioBuild('sample');
    expect(urls).toEqual([
      'http://s/api/v1/cleanup/audio/build/moves.csv?library=english',
      'http://s/api/v1/cleanup/audio/build/plan.csv?library=english',
      'http://s/api/v1/cleanup/audio/arrivals/plan.csv?library=english',
      'http://s/api/v1/cleanup/audio/switch/links.csv?library=english',
      'http://s/api/v1/cleanup/audio/build?list=sample&offset=0&limit=50&library=english'
    ]);
    urls.length = 0;
    const ja = new CleanupApi('http://s', 'ttsu_x', 0, fetchImpl).withAudioLibrary('japanese');
    await ja.audioBuildFile('moves.csv');
    expect(urls).toEqual(['http://s/api/v1/cleanup/audio/build/moves.csv']);
  });

  it('the English deletion names no old copy script (WP22b follow-up)', () => {
    const t =
      'The old library is deleted, after stage 6’s check runs again, its PDFs and archives are read again against their torrent twins and the old copy script’s files are kept in _inventory/old-copy-script. Anything not as the build listed it stops the deletion.';
    expect(libraryText(t, 'english')).toBe(
      'The old library is deleted, after stage 6’s check runs again, its PDFs and archives are read again against their torrent twins. Anything not as the build listed it stops the deletion.'
    );
    expect(libraryText(t, 'japanese')).toBe(t);
  });
});
