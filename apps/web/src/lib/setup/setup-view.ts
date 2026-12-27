/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { Readiness, SetupFeature, SetupKeyStatus, SetupMissing } from './setup-api';

/**
 * Settings › Setup as the user agreed it from the mock (2026-12-12: "the mock looks good"):
 * a To do list of only what stops a feature in use, the features and the keys (2026-12-13: one
 * card per thing to set up, the mock's wording, no "Every setting" view). This file turns
 * GET /readiness into those views; the page (components/settings/setup-panel.svelte) only draws
 * them.
 */

/** Setup's three views, as tabs. */
export type SetupView = 'todo' | 'features' | 'keys';

/**
 * The view of Setup itself that a link or address opens (`#keys`, `#s-setup-features`), or null
 * when it goes somewhere else: to another Settings tab, another page or no exact place.
 */
export function setupViewOf(href: string): SetupView | null {
  const at = href.indexOf('#');
  if (at < 0) return null;
  const query = href.slice(0, at).split('?')[1];
  if (query && new URLSearchParams(query).get('tab') !== 'setup') return null;
  const match = /^(?:s-setup-(todo|features|keys)|(keys))$/.exec(href.slice(at + 1));
  return ((match?.[1] ?? match?.[2]) as SetupView | undefined) ?? null;
}

/** One thing to do: a missing item of one or more features in use, listed once. */
export interface SetupStep {
  item: SetupMissing;
  /** The features it unlocks, in the server's order. */
  unlocks: string[];
}

/**
 * One card of the To do list: one thing to set up (AI, the Calibre folder, a helper…), with
 * every missing item of it as a checklist and every feature in use it unlocks.
 */
export interface SetupCard {
  key: string;
  title: string;
  why: string;
  /** Steps on the NAS, for a card with nothing to open in the app. */
  how?: string;
  /** A line to copy for those steps. */
  copy?: string;
  items: SetupMissing[];
  unlocks: string[];
}

interface CardKind {
  key: string;
  ids: RegExp;
  title: string;
  why: string;
  how?: string;
  copy?: string;
}

/**
 * The things to set up, by the server's item ids. The Calibre card's words are the mock's,
 * agreed with the user (2026-12-12), with the folder the repository's docker-compose.yml uses.
 */
const CARD_KINDS: CardKind[] = [
  {
    key: 'calibre',
    ids: /^(calibre-dir|library-enable)$/,
    title: 'Tell the server where your Calibre libraries are',
    why: 'Until then the Library, search and every book page are empty. This is set on the NAS, not in the app.',
    how: 'In the NAS’s Docker settings for the ttsu-storage container, set CALIBRE_DIR to the folder that holds your Calibre libraries, then restart the container. This page updates by itself.',
    copy: 'CALIBRE_DIR=/calibre'
  },
  {
    key: 'ai',
    ids: /^ai-/,
    title: 'Set up AI',
    why: 'Summaries, What readers say and translations ask AI models. Nothing runs until there is a monthly spending limit, so a bill can’t surprise you. An API key is a password-like code from the AI company that lets the reader use its models.'
  },
  {
    key: 'fetch',
    ids: /^fetch-/,
    title: 'Start the online lookups helper',
    why: 'Stores, 読書メーター and review sites are asked through this helper, behind your VPN.'
  },
  {
    key: 'notifications',
    ids: /^notify-/,
    title: 'Finish setting up notifications',
    why: 'Alerts and the daily digest go to Discord or your email once a channel works.'
  },
  {
    key: 'discord-status',
    ids: /^discord-status-/,
    title: 'Finish setting up the Discord status',
    why: 'The PC worker hands the book you are reading to Discord’s app on the PC, under your own Discord application.'
  },
  {
    key: 'hardcover',
    ids: /^hardcover-/,
    title: 'Finish setting up Hardcover shelf sync',
    why: 'Your Hardcover shelves show in the reader once it can sign in and there is an English library to match.'
  },
  {
    key: 'cleanup',
    ids: /^cleanup-/,
    title: 'Finish setting up the library cleanup',
    why: 'The cleanup changes Calibre only through its content server and the apply helper.'
  },
  {
    key: 'audiobook-cleanup',
    ids: /^(abs-|audio-cleanup)/,
    title: 'Finish setting up the audiobook cleanup',
    why: 'It builds the Audiobookshelf library, so it needs to reach Audiobookshelf.'
  },
  {
    key: 'audiobooks',
    ids: /^audio-/,
    title: 'Give the server your audiobooks folder',
    why: 'Audiobooks from the NAS play on any device once the server can see the folder. This is set on the NAS, not in the app.'
  },
  {
    key: 'pc',
    ids: /^pc-/,
    title: 'Connect the PC helper',
    why: 'The PC makes subtitles and audiobooks and reads picture books’ text.'
  },
  {
    key: 'voices',
    ids: /^voices-/,
    title: 'Finish setting up the voices',
    why: 'The PC reads books aloud with them.'
  }
];

/**
 * The To do list as cards: the missing items of every feature in use that isn't ready, each
 * item once, gathered into one card per thing to set up (the spending limit and both AI keys
 * are one "Set up AI" card that unlocks every feature that needs them).
 */
export function setupCards(r: Readiness): SetupCard[] {
  const cards = new Map<string, SetupCard>();
  for (const step of setupSteps(r)) {
    const kind = CARD_KINDS.find((k) => k.ids.test(step.item.id));
    const key = kind?.key ?? `item-${step.item.id}`;
    let card = cards.get(key);
    if (!card) {
      card = kind
        ? {
            key,
            title: kind.title,
            why: kind.why,
            how: kind.how,
            copy: kind.copy,
            items: [],
            unlocks: []
          }
        : { key, title: step.item.text, why: '', items: [], unlocks: [] };
      cards.set(key, card);
    }
    card.items.push(step.item);
    for (const name of step.unlocks) if (!card.unlocks.includes(name)) card.unlocks.push(name);
  }
  // "Add an AI provider's key" is met by either key: when the card already asks for a
  // provider's own key (summaries use both), the general one would only repeat it.
  for (const card of cards.values()) {
    if (card.items.some((m) => m.id.startsWith('ai-key-')))
      card.items = card.items.filter((m) => m.id !== 'ai-key');
  }
  return [...cards.values()];
}

export type FeatureState = 'needs' | 'ready' | 'off';

export function featureState(f: SetupFeature): FeatureState {
  if (!f.inUse) return 'off';
  return f.ready ? 'ready' : 'needs';
}

/**
 * The To do list: every missing item of every feature in use that isn't ready, once each
 * (the AI spending limit stops AI models, summaries and reviews: one step, three unlocks).
 */
export function setupSteps(r: Readiness): SetupStep[] {
  const byId = new Map<string, SetupStep>();
  for (const f of r.features) {
    if (featureState(f) !== 'needs') continue;
    for (const item of f.needed) {
      const step = byId.get(item.id);
      if (step) {
        if (!step.unlocks.includes(f.name)) step.unlocks.push(f.name);
        // A feature may name another's item with its own prefix ("読書メーター’s reviews: Start
        // the fetch container…"): the step keeps the plainest wording.
        if (item.text.length < step.item.text.length) step.item = { ...step.item, text: item.text };
      } else {
        byId.set(item.id, { item, unlocks: [f.name] });
      }
    }
  }
  return [...byId.values()];
}

export interface SetupCounts {
  needs: number;
  ready: number;
  off: number;
}

export function featureCounts(r: Readiness): SetupCounts {
  const counts: SetupCounts = { needs: 0, ready: 0, off: 0 };
  for (const f of r.features) counts[featureState(f)] += 1;
  return counts;
}

/** A key's state in one or two words, for its chip (the full sentence is keyStateText). */
export function keyChip(s: SetupKeyStatus | undefined): {
  text: string;
  tone: 'bad' | 'good' | 'plain';
} {
  if (!s || s.set === null) return { text: 'Not on this server', tone: 'plain' };
  if (s.unreadable) return { text: 'Can’t be read', tone: 'bad' };
  if (!s.set) return { text: 'Not saved', tone: 'plain' };
  if (!s.check) return { text: 'Not checked yet', tone: 'plain' };
  return s.check.passed ? { text: 'Works', tone: 'good' } : { text: 'Refused', tone: 'bad' };
}

/**
 * A command the server's items give as `node dist/cli.js …` (run inside the library server's
 * container), as the user types it on the NAS.
 */
export function nasCommand(command: string): string {
  return command.startsWith('node dist/cli.js') ? `docker exec ttsu-storage ${command}` : command;
}
