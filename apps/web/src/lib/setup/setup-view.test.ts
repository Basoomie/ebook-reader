/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { Readiness, SetupFeature } from './setup-api';
import {
  featureCounts,
  nasCommand,
  filterGroups,
  groupSummary,
  keyChip,
  settingArea,
  settingGroups,
  setupSteps
} from './setup-view';

const feature = (f: Partial<SetupFeature> & { id: string }): SetupFeature => ({
  name: f.id,
  what: '',
  href: '/settings',
  ready: false,
  inUse: true,
  needed: [],
  optional: [],
  ...f
});

const limit = {
  id: 'ai-limit',
  text: 'Set a monthly AI spending limit.',
  href: '/settings?tab=ai#setting-ai-limit'
};

const readiness: Readiness = {
  features: [
    feature({ id: 'ai', name: 'AI models', needed: [limit, { id: 'ai-key', text: 'Add a key.' }] }),
    feature({ id: 'summaries', name: 'Book summaries', needed: [limit] }),
    feature({ id: 'ratings', name: 'Store ratings', ready: true }),
    feature({
      id: 'cleanup',
      name: 'Library cleanup',
      inUse: false,
      ready: true,
      needed: [{ id: 'cleanup-server', text: 'Fill in the address.' }]
    })
  ],
  notReady: 2,
  settings: [
    {
      key: 'ai.spendLimitUsd',
      label: 'Monthly spending limit',
      role: 'needed',
      startsAs: 'Not set',
      why: 'A bill never surprises you.',
      href: '/settings?tab=ai#setting-ai-limit',
      features: ['ai']
    },
    {
      key: 'notifications.digest',
      label: 'Daily digest',
      role: 'works',
      startsAs: '08:00',
      why: 'Once a day.',
      href: '/settings?tab=notifications#setting-notify-digest-time',
      features: []
    },
    {
      key: 'cleanup.contentServerUrl',
      label: 'Calibre content server address',
      role: 'needed',
      startsAs: 'Empty',
      why: 'Only you know it.',
      href: '/cleanup?tab=settings#cleanup-set-content-server',
      features: ['cleanup']
    },
    {
      key: 'server.port',
      label: 'Port',
      role: 'works',
      startsAs: '3080',
      why: 'The container’s.',
      href: null,
      features: []
    }
  ],
  keys: [],
  keyStatus: [],
  issued: []
};

describe('Settings › Setup views', () => {
  it('lists each missing item once, with every feature in use it unlocks', () => {
    const steps = setupSteps(readiness);
    expect(steps.map((s) => s.item.id)).toEqual(['ai-limit', 'ai-key']);
    expect(steps[0].unlocks).toEqual(['AI models', 'Book summaries']);
  });

  it('keeps the plainest wording of a step two features name', () => {
    const fetch = { id: 'fetch-offline', text: 'Start the fetch container.' };
    const r: Readiness = {
      ...readiness,
      features: [
        feature({
          id: 'reviews',
          name: 'Reviews',
          needed: [{ ...fetch, text: `Reviews: ${fetch.text}` }]
        }),
        feature({ id: 'fetch', name: 'Online lookups', needed: [fetch] })
      ]
    };
    expect(setupSteps(r)).toEqual([{ item: fetch, unlocks: ['Reviews', 'Online lookups'] }]);
  });

  it('never lists what a feature that is not turned on needs as a step', () => {
    expect(setupSteps(readiness).some((s) => s.item.id === 'cleanup-server')).toBe(false);
  });

  it('counts features that need you, are ready, or are not turned on', () => {
    expect(featureCounts(readiness)).toEqual({ needs: 2, ready: 1, off: 1 });
  });

  it('groups every setting by where it is set, in the order of the Settings tabs', () => {
    const groups = settingGroups(readiness, [
      {
        key: 'customThemes',
        label: 'Your own reader themes',
        startsAs: 'None',
        why: 'Built-in ones exist.',
        href: '/settings?tab=reader#setting-theme'
      }
    ]);
    expect(groups.map((g) => g.name)).toEqual([
      'Reader',
      'AI',
      'Notifications',
      'Library cleanup',
      'Set on the server (NAS)'
    ]);
    expect(groups.reduce((n, g) => n + g.rows.length, 0)).toBe(5);
    expect(groups.find((g) => g.name === 'AI')?.rows[0]).toMatchObject({
      kind: 'needed',
      neededBy: ['AI models']
    });
    expect(groups[0].rows[0].kind).toBe('off');
  });

  it('filters by kind and by every word searched, and counts what is shown', () => {
    const groups = settingGroups(readiness, []);
    expect(filterGroups(groups, 'needed', '').flatMap((g) => g.rows.map((r) => r.label))).toEqual([
      'Monthly spending limit',
      'Calibre content server address'
    ]);
    const found = filterGroups(groups, 'all', 'daily ONCE');
    expect(found.map((g) => g.name)).toEqual(['Notifications']);
    expect(groupSummary(found[0])).toBe('1 setting · all work as they start');
    expect(filterGroups(groups, 'all', 'nothing like this')).toEqual([]);
  });

  it('gives the server’s commands as typed on the NAS', () => {
    expect(nasCommand('node dist/cli.js token fetch "fetch"')).toBe(
      'docker exec ttsu-storage node dist/cli.js token fetch "fetch"'
    );
    expect(nasCommand('docker exec ttsu-storage node dist/cli.js token worker "PC"')).toBe(
      'docker exec ttsu-storage node dist/cli.js token worker "PC"'
    );
  });

  it('says where a link goes', () => {
    expect(settingArea('/settings?tab=anki#s-anki-fields')).toBe('Anki');
    expect(settingArea('/settings')).toBe('Reader');
    expect(settingArea('/cleanup')).toBe('Library cleanup');
    expect(settingArea(null)).toBe('Set on the server (NAS)');
  });

  it('names a key’s state in a word or two', () => {
    const base = { name: 'k', set: true, unreadable: false, updatedAt: 1 };
    expect(keyChip(undefined).text).toBe('Not on this server');
    expect(keyChip({ ...base, set: false, check: null }).text).toBe('Not saved');
    expect(keyChip({ ...base, check: null }).text).toBe('Not checked yet');
    expect(keyChip({ ...base, check: { passed: true, message: '', checkedAt: 1 } })).toEqual({
      text: 'Works',
      tone: 'good'
    });
    expect(keyChip({ ...base, check: { passed: false, message: 'no', checkedAt: 1 } }).tone).toBe(
      'bad'
    );
    expect(keyChip({ ...base, unreadable: true, check: null }).tone).toBe('bad');
  });
});
