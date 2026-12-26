/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The cleanup page's "Stopped until you act" rows and each step's "held by a check" mark
 * (redesign, 2026-12-26), read from the same pauses the cards show. Words only: what can be
 * resumed, and how, is the cards' own rule.
 */
import type { ArrivalsStatus } from './arrivals-text';
import type { CleanupStatus, FieldPause } from './cleanup-api';
import { pauseNeedsAnalysis, pauseTitle } from './cleanup-text';
import { fieldLabel, fieldPauseResumable, fieldPauseTitle } from './stage2-text';
import { SITE_NAMES } from './stage4-text';

export type ResumeAction =
  | { kind: 'run' }
  | { kind: 'stage'; stage: number }
  | { kind: 'field'; stage: number; field: string }
  | { kind: 'sites'; sites: string[] };

export interface StopNote {
  /** Stable key for the list. */
  key: string;
  /** The step whose panel explains it (a key of STEP), or 'run' for the daily run itself. */
  step: string;
  title: string;
  detail: string;
  /** What "Resume" does; null when resuming alone would stop again (the step says what to do). */
  resume: ResumeAction | null;
  resumeLabel: string;
}

/** "A, B and C". */
function listOf(names: string[]): string {
  return names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

const STAGE_STEP: Record<number, string> = { 1: 's1', 2: 's2', 3: 's3', 4: 's4', 5: 's5' };

function pausesOf(status: CleanupStatus, stage: number): FieldPause[] {
  const s = (status as unknown as Record<string, { fieldPauses?: FieldPause[] } | undefined>)[
    `stage${stage}`
  ];
  return s?.fieldPauses ?? [];
}

/** Everything that stays stopped until the user acts, the daily run first. */
export function stopsOf(status: CleanupStatus | null, arrivals: ArrivalsStatus | null): StopNote[] {
  const out: StopNote[] = [];
  if (arrivals?.pause)
    out.push({
      key: 'run',
      step: 'run',
      title: 'The daily run is paused',
      detail: arrivals.pause.detail ?? arrivals.pause.reason,
      resume: { kind: 'run' },
      resumeLabel: 'Resume the run'
    });
  if (!status) return out;
  for (const s of status.stages) {
    const step = STAGE_STEP[s.stage];
    if (!step || !s.built || !s.pauseReason) continue;
    const again = pauseNeedsAnalysis(s.pauseReason);
    out.push({
      key: `stage${s.stage}`,
      step,
      title: `${s.name} is paused: ${pauseTitle(s.pauseReason)}`,
      detail:
        `${s.pauseDetail ?? ''}${again ? ' Resuming alone would pause again: open the step and run it again over every book.' : ''}`.trim(),
      resume: again ? null : { kind: 'stage', stage: s.stage },
      resumeLabel: 'Resume'
    });
  }
  for (const stage of [2, 4, 5])
    for (const p of pausesOf(status, stage)) {
      if (!fieldPauseResumable(p)) continue;
      out.push({
        key: `field${stage}:${p.field}`,
        step: STAGE_STEP[stage],
        title: fieldPauseTitle(p),
        detail: p.detail ?? '',
        resume: { kind: 'field', stage, field: p.field },
        resumeLabel: `Resume ${fieldLabel(p.field).toLowerCase()}`
      });
    }
  const sites = (status as unknown as { stage4?: { sites?: unknown } }).stage4?.sites;
  if (Array.isArray(sites)) {
    // Stores stopped for the same reason are one row (Amazon's pages, search and covers stop
    // together): its Resume resumes each of them.
    const groups = new Map<string, { names: string[]; ids: string[]; waits: number }>();
    for (const x of sites as {
      site: string;
      pausedReason: string | null;
      queued: number;
      leased: number;
    }[]) {
      if (!x.pausedReason) continue;
      const g = groups.get(x.pausedReason) ?? { names: [], ids: [], waits: 0 };
      g.names.push(SITE_NAMES[x.site] ?? x.site);
      g.ids.push(x.site);
      g.waits += (x.queued ?? 0) + (x.leased ?? 0);
      groups.set(x.pausedReason, g);
    }
    for (const [reason, g] of groups)
      out.push({
        key: `site:${g.ids.join(',')}`,
        step: 's4',
        title: `Not asking ${listOf(g.names)}`,
        detail: `${reason}. Until you resume, ${g.waits === 1 ? '1 lookup waits' : `${g.waits.toLocaleString('en-US')} lookups wait`}.`,
        resume: { kind: 'sites', sites: g.ids },
        resumeLabel: 'Resume'
      });
  }
  return out;
}

/** Per step: how many of its fields a check holds (they lift by themselves when the check passes). */
export function heldOf(status: CleanupStatus | null): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!status) return out;
  for (const stage of [2, 4, 5]) {
    const held = pausesOf(status, stage).filter((p) => !fieldPauseResumable(p));
    if (held.length) out[STAGE_STEP[stage]] = held.map((p) => fieldPauseTitle(p));
  }
  return out;
}
