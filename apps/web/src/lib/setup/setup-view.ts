/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { SETTINGS_TABS } from '$lib/settings/settings-tab';
import type { GlobalSetupEntry } from './global-settings';
import type { Readiness, SetupFeature, SetupKeyStatus, SetupMissing } from './setup-api';

/**
 * Settings › Setup as the user agreed it from the mock (2026-12-12: "the mock looks good"):
 * a To do list of only what stops a feature in use, the features, the keys, and every setting
 * with search, filters and groups. This file turns GET /readiness into those views; the page
 * (components/settings/setup-panel.svelte) only draws them.
 */

/** One thing to do: a missing item of one or more features in use, listed once. */
export interface SetupStep {
  item: SetupMissing;
  /** The features it unlocks, in the server's order. */
  unlocks: string[];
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

export type SettingKind = 'needed' | 'off' | 'works';

export interface SettingRow {
  id: string;
  label: string;
  startsAs: string;
  why: string;
  href: string | null;
  kind: SettingKind;
  /** For a needed setting: the features that need it. */
  neededBy: string[];
}

export interface SettingGroup {
  name: string;
  rows: SettingRow[];
  counts: Record<SettingKind, number>;
}

const CLEANUP = 'Library cleanup';
const SERVER_ONLY = 'Set on the server (NAS)';

/** Where a setting is set, as its group's name: the Settings tab its link opens, else the page. */
export function settingArea(href: string | null | undefined): string {
  if (!href) return SERVER_ONLY;
  const [path, query = ''] = href.split('#')[0].split('?');
  if (path.startsWith('/cleanup')) return CLEANUP;
  const tab = new URLSearchParams(query).get('tab');
  if (path.startsWith('/settings')) {
    return SETTINGS_TABS.find((t) => t.toLowerCase() === (tab ?? '').toLowerCase()) ?? 'Reader';
  }
  return SERVER_ONLY;
}

/**
 * Every setting, the server's (r.settings) and the ones shared by every device (global), in
 * groups by where it is set, in the order of the Settings tabs, then the cleanup, then the server.
 */
export function settingGroups(r: Readiness, global: readonly GlobalSetupEntry[]): SettingGroup[] {
  const names = new Map(r.features.map((f) => [f.id, f.name]));
  const rows: SettingRow[] = [
    ...r.settings.map(
      (s): SettingRow => ({
        id: `server-${s.key}`,
        label: s.label,
        startsAs: s.startsAs,
        why: s.why,
        href: s.href,
        kind: s.role === 'needed' ? 'needed' : s.role === 'optional' ? 'off' : 'works',
        neededBy: s.role === 'needed' ? s.features.map((id) => names.get(id) ?? id) : []
      })
    ),
    ...global.map(
      (g): SettingRow => ({
        id: `device-${g.key}`,
        label: g.label,
        startsAs: g.startsAs,
        why: g.why,
        href: g.href ?? null,
        kind: 'off',
        neededBy: []
      })
    )
  ];
  const order = [...SETTINGS_TABS, CLEANUP, SERVER_ONLY] as string[];
  const groups = new Map<string, SettingGroup>();
  for (const row of rows) {
    const name = settingArea(row.href);
    let g = groups.get(name);
    if (!g) {
      g = { name, rows: [], counts: { needed: 0, off: 0, works: 0 } };
      groups.set(name, g);
    }
    g.rows.push(row);
    g.counts[row.kind] += 1;
  }
  const kindOrder: Record<SettingKind, number> = { needed: 0, off: 1, works: 2 };
  return [...groups.values()]
    .map((g) => ({ ...g, rows: g.rows.sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind]) }))
    .sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
}

/** The groups with only the rows that pass the filter and contain every word of the search. */
export function filterGroups(
  groups: SettingGroup[],
  kind: SettingKind | 'all',
  search: string
): SettingGroup[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return groups
    .map((g) => {
      const rows = g.rows.filter((row) => {
        if (kind !== 'all' && row.kind !== kind) return false;
        const text = `${row.label} ${row.why} ${row.startsAs} ${g.name}`.toLowerCase();
        return words.every((w) => text.includes(w));
      });
      const counts: Record<SettingKind, number> = { needed: 0, off: 0, works: 0 };
      for (const row of rows) counts[row.kind] += 1;
      return { name: g.name, rows, counts };
    })
    .filter((g) => g.rows.length);
}

/** A group's line under its name: "14 settings · 5 off by choice". */
export function groupSummary(g: SettingGroup): string {
  const parts = [`${g.rows.length} setting${g.rows.length === 1 ? '' : 's'}`];
  if (g.counts.needed)
    parts.push(`${g.counts.needed} need${g.counts.needed === 1 ? 's' : ''} a value`);
  if (g.counts.off) parts.push(`${g.counts.off} off or empty by choice`);
  if (!g.counts.needed && !g.counts.off) parts.push('all work as they start');
  return parts.join(' · ');
}

/**
 * A command the server's items give as `node dist/cli.js …` (run inside the library server's
 * container), as the user types it on the NAS.
 */
export function nasCommand(command: string): string {
  return command.startsWith('node dist/cli.js') ? `docker exec ttsu-storage ${command}` : command;
}
