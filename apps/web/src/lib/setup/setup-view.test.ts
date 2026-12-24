/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { Readiness, SetupFeature } from './setup-api';
import { featureCounts, keyChip, nasCommand, setupCards, setupSteps } from './setup-view';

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
  settings: [],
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

  it('gathers everything AI needs into one card that unlocks every feature that needs it', () => {
    const cards = setupCards(readiness);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ key: 'ai', title: 'Set up AI' });
    expect(cards[0].items.map((i) => i.id)).toEqual(['ai-limit', 'ai-key']);
    expect(cards[0].unlocks).toEqual(['AI models', 'Book summaries']);
  });

  it('drops the general AI key when the card asks for each provider’s own key', () => {
    const r: Readiness = {
      ...readiness,
      features: [
        feature({ id: 'ai', name: 'AI models', needed: [{ id: 'ai-key', text: 'Add a key.' }] }),
        feature({
          id: 'summaries',
          name: 'Book summaries',
          needed: [
            { id: 'ai-key-anthropic', text: 'Add an Anthropic key.' },
            { id: 'ai-key-openai', text: 'Add an OpenAI key.' }
          ]
        })
      ]
    };
    const [card] = setupCards(r);
    expect(card.items.map((i) => i.id)).toEqual(['ai-key-anthropic', 'ai-key-openai']);
    expect(card.unlocks).toEqual(['AI models', 'Book summaries']);
  });

  it('uses the agreed words and the folder from docker-compose.yml for the Calibre card', () => {
    const r: Readiness = {
      ...readiness,
      features: [
        feature({
          id: 'libraries',
          name: 'Library',
          needed: [{ id: 'calibre-dir', text: 'CALIBRE_DIR is not set.' }]
        })
      ]
    };
    const [card] = setupCards(r);
    expect(card.title).toBe('Tell the server where your Calibre libraries are');
    expect(card.why).toMatch(/^Until then the Library, search and every book page are empty\./);
    expect(card.copy).toBe('CALIBRE_DIR=/calibre');
    expect(card.how).toContain('restart the container');
  });

  it('says how to let the server look at the books’ pages (picture books, Automatic)', () => {
    const r: Readiness = {
      ...readiness,
      features: [
        feature({
          id: 'pictures',
          name: 'Picture books in the picture reader',
          needed: [
            { id: 'pictures-pass', text: 'The server is not looking at the library’s books.' }
          ]
        })
      ]
    };
    const [card] = setupCards(r);
    expect(card.title).toBe('Let the server look at your books’ pages');
    expect(card.copy).toBe('PAGES_BACKGROUND=true');
    expect(card.how).toContain('restart the container');
    expect(card.unlocks).toEqual(['Picture books in the picture reader']);
  });

  it('gives an item it has no card for a card of its own', () => {
    const r: Readiness = {
      ...readiness,
      features: [
        feature({ id: 'x', name: 'Something', needed: [{ id: 'x-error', text: 'Can’t be read.' }] })
      ]
    };
    expect(setupCards(r)).toEqual([
      {
        key: 'item-x-error',
        title: 'Can’t be read.',
        why: '',
        items: [{ id: 'x-error', text: 'Can’t be read.' }],
        unlocks: ['Something']
      }
    ]);
  });

  it('gives the server’s commands as typed on the NAS', () => {
    expect(nasCommand('node dist/cli.js token fetch "fetch"')).toBe(
      'docker exec ttsu-storage node dist/cli.js token fetch "fetch"'
    );
    expect(nasCommand('docker exec ttsu-storage node dist/cli.js token worker "PC"')).toBe(
      'docker exec ttsu-storage node dist/cli.js token worker "PC"'
    );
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
