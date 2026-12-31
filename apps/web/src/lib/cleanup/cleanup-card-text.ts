/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The Cleanup tab's short lines (user, 2026-11-19: "the page is starting to get too long and I
 * don't need to look at all that info 24/7"), as the Audiobooks tab's audio-card-text.ts: one
 * line per check shown on the card; the tables and the rest wait in the card's folded details.
 * Pure, tested.
 */
import type { CleanupCheck, Stage3Gate, Stage4Gate, Stage4Status } from './cleanup-api';
import type { GateRow } from './stage2-text';
import { n } from './cleanup-text';
import { gateRows as stage4GateRows, mangaGateRows as stage4MangaRows } from './stage4-text';

const plural = (k: number, one: string, many: string) => `${n(k)} ${k === 1 ? one : many}`;

/** "96.6 %" as the sentence says it: "96.6", and "100" for "100.0 %". */
const bare = (right: string) => right.replace(/\s*%$/, '').replace(/\.0$/, '');

/** "96.6 to 100 %" over the rows given ('' when none has a share). */
function rightRange(rows: GateRow[]): string {
  const shares = rows
    .map((r) => ({ text: bare(r.right), value: Number.parseFloat(r.right) }))
    .filter((x) => Number.isFinite(x.value))
    .sort((x, y) => x.value - y.value);
  if (!shares.length) return '';
  const low = shares[0].text;
  const high = shares[shares.length - 1].text;
  return low === high ? `${low} %` : `${low} to ${high} %`;
}

/**
 * Stage 2's check on the labeled books in one sentence (null before it ran), as the approved
 * prototype words it: "On the labeled books every check passes: titles 96.6 to 100 % right,
 * authors 99.6 %."
 */
export function stage2GateSummary(rows: GateRow[]): string | null {
  const judged = rows.filter((r) => r.ok !== null);
  if (!judged.length) return null;
  const failed = judged.filter((r) => r.ok === false);
  if (failed.length)
    return `On the labeled books ${plural(failed.length, 'check fails', 'checks fail')}: ${failed
      .map((r) => r.label.replace(/ \(.*\)$/, ''))
      .join('; ')}.`;
  const titles = rightRange(judged.filter((r) => r.label.startsWith('Titles')));
  const authors = rightRange(judged.filter((r) => r.label.startsWith('Authors')));
  const shares = [
    titles ? `titles ${titles} right` : '',
    authors ? `authors ${authors}${titles ? '' : ' right'}` : ''
  ]
    .filter(Boolean)
    .join(', ');
  return `On the labeled books every check passes${shares ? `: ${shares}` : ''}.`;
}

/**
 * Stage 3's check on the measured pairs and the labeled books in one sentence (the prototype's
 * "84 of 84 measured pairs and 10 of 10 labeled books come out right.").
 */
export function stage3GateSummary(gate: Stage3Gate | null | undefined): string | null {
  if (!gate) return null;
  if (!gate.passed)
    return `The step’s own check did not pass${gate.problems.length ? `: ${gate.problems[0]}` : ''}. Nothing is removed until it does.`;
  const parts = [
    gate.pairs?.checked
      ? `${n(gate.pairs.asMeasured)} of ${n(gate.pairs.checked)} measured pairs`
      : '',
    gate.kinds?.guards
      ? `${n(gate.kinds.recognized)} of ${n(gate.kinds.guards)} labeled books`
      : '',
    gate.kinds?.imageOnly
      ? `${n(gate.kinds.imageOnlyRecognized)} of ${n(gate.kinds.imageOnly)} labeled picture books`
      : ''
  ].filter(Boolean);
  // Nothing was compared with known answers: nothing to claim.
  if (!parts.length) return null;
  const list =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `${list} come out right.`;
}

/** Stage 4's check on the labeled books in one line: every field at its bar, or which aren't. */
export function stage4GateSummary(gate: Stage4Gate | null | undefined): string | null {
  if (!gate || (!gate.books && !gate.mangaBooks)) return null;
  const below = [
    ...stage4GateRows(gate)
      .filter((r) => r.below)
      .map((r) => r.field),
    ...stage4MangaRows(gate)
      .filter((r) => r.below)
      .map((r) => `${r.field} (manga)`)
  ];
  return below.length
    ? `Labeled books: ✗ ${below.join(', ')} below the bar (${n(gate.books)} checked).`
    : `Labeled books: ✓ every field at or above its bar (${n(gate.books)} checked).`;
}

/**
 * The safety checks in one line when every required one passes; null when one fails. A failing
 * check that nothing waits for is counted in the line, never under "all pass".
 */
export function checksSummary(checks: CleanupCheck[], sidecarOnline: boolean): string | null {
  if (!checks.filter((c) => c.required).every((c) => c.ok)) return null;
  const sidecar = `the helper that writes to Calibre is ${sidecarOnline ? 'running' : 'not running'}`;
  const failing = checks.filter((c) => !c.ok).length;
  if (failing === 0) return `✓ All ${n(checks.length)} checks pass · ${sidecar}.`;
  return `✓ ${n(checks.length - failing)} of ${n(checks.length)} checks pass · ${n(failing)} ${failing === 1 ? 'does' : 'do'} not, and nothing waits for ${failing === 1 ? 'it' : 'them'} · ${sidecar}.`;
}

/** The sites that need you on stage 4's card (paused, or requests given up). */
export function stage4SitesNeedingYou(status: Stage4Status | null): Stage4Status['sites'] {
  return (status?.sites ?? []).filter((s) => s.enabled && (s.pausedReason || s.failed > 0));
}
