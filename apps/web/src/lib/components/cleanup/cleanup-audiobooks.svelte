<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * What an audiobook library's panels hold, one piece at a time. `only` names the piece: a step
   * of the daily run (a1, a_arch, a2, a3, a4, a5, a8, a_sort, a_add, a_chg, a_abs), the run's
   * switch (`switch`), or a record under "Safety and history" (a_safe, snapshot, aruns, built).
   * With `only` null every piece is shown, one under the other. A step is the prototype's
   * `stepPage`: what stops or holds it, where it stands while it works, its line of the run, the
   * whole library's numbers, what waits on you, its lists (the ones for checking the cleanup's
   * work folded), its check, its switch, "Run it again", its files, and every number folded.
   * Asks the server again every few seconds while open.
   */
  import { onDestroy, onMount } from 'svelte';
  import type {
    AbsSnapshot,
    AudioBuildBook,
    AudioStageMode,
    AudioStageRow,
    AudioStatus,
    CleanupApi
  } from '$lib/cleanup/cleanup-api';
  import {
    AUDIO_STAGE_HINTS,
    audioStage1Bar,
    audioStage1Lines,
    audioStage2Bar,
    audioStage2Lines,
    booksLines,
    diskWaitLine,
    identityLines,
    plainWords
  } from '$lib/cleanup/audio-text';
  import { FIELD_LABELS } from '$lib/cleanup/audio-meta-text';
  import {
    STAGE3_HINTS,
    audioStage3Bar,
    audioStage3Lines,
    dupLines,
    gateLines,
    missLine
  } from '$lib/cleanup/audio-dup-text';
  import {
    STAGE4_HINTS,
    STAGE4_HINTS_EN,
    audioStage4Bar,
    audioStage4Lines,
    onlineFoundLines,
    onlineGateLines,
    onlineMissLine,
    REASON_LABELS,
    SITE_LABELS,
    siteCounts,
    siteLine,
    siteState
  } from '$lib/cleanup/audio-online-text';
  import { bytesText, n, type ProgressBar } from '$lib/cleanup/cleanup-text';
  import { LibraryApiError } from '$lib/library/api';
  import { formatWhen } from '$lib/notes/notes-format';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { analyseAgainCopy, buildOnCopy } from '$lib/confirm/confirm-copy';
  import {
    STAGE6_HINTS,
    audioStage6Bar,
    audioStage6Lines,
    bookLine,
    checkLines,
    labelDiffLines,
    metadataLine,
    stage6Summary
  } from '$lib/cleanup/audio-build-text';
  import { pagePath } from '$lib/data/env';
  import {
    AUDIO_NEEDS,
    AUDIO_STEP,
    STAGE_STEP,
    audioHeld,
    audioHeldWhy,
    audioPosition,
    audioStagesOf,
    openArrivals,
    provenCopies,
    undecidedDups,
    countsOpenDups,
    openDups
  } from '$lib/cleanup/audio-run';
  import { absLine, changesLines, reportLines } from '$lib/cleanup/audio-arrivals-text';
  import CleanupAudioFiles from './cleanup-audio-files.svelte';
  import CleanupAudioRuns from './cleanup-audio-runs.svelte';
  import GateTable from './cleanup-gate-table.svelte';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepRun from './step/step-run.svelte';
  import StepBook from './step/step-book.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepMore from './step/step-more.svelte';
  import StepNote from './step/step-note.svelte';
  import StepTech from './step/step-tech.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepFile from './step/step-file.svelte';
  import StepTool from './step/step-tool.svelte';
  import CleanupAudioDups from './cleanup-audio-dups.svelte';
  import CleanupAudioOnline from './cleanup-audio-online.svelte';
  import CleanupAudioMeta from './cleanup-audio-meta.svelte';
  import { libraryCopy, libraryText } from '$lib/cleanup/audio-library-text';
  import CleanupAudioSwitch from './cleanup-audio-switch.svelte';
  import CleanupAudioArrivals from './cleanup-audio-arrivals.svelte';
  import CleanupAudioArrivalsLists from './cleanup-audio-arrivals-lists.svelte';
  import CleanupAudioEbooks from './cleanup-audio-ebooks.svelte';
  import {
    diskBusy,
    gateSummary,
    metaGateSummary,
    stageSummary
  } from '$lib/cleanup/audio-card-text';
  import {
    STAGE5_HINTS,
    audioStage5Bar,
    audioStage5Lines,
    metaCountLines,
    metaGateLines,
    metaMissLine,
    spendLine
  } from '$lib/cleanup/audio-meta-text';

  export let api: CleanupApi;
  /**
   * WP22a: the audiobook library shown ('japanese' or 'english'). WP22b: the English library has
   * stages 1-7 (its own build, switch, daily run and library changes); English part H2 adds stage 8
   * (its ebook pass against english-library).
   */
  export let library = 'japanese';
  $: english = library === 'english';
  /** WP22b: the build's, switch's and daily run's words with the library's folder names. */
  $: L = (s: string | null | undefined) => libraryText(s, library);

  const POLL_MS = 5000;
  /** The one piece to show (see the top of this file); null shows them all. */
  export let only: string | null = null;
  /** The step's line of the run, under "In this run" or "In the last run" (`runTitle`). */
  export let runTitle = 'In the last run';
  export let runLine = '';
  /** How far the run is, while it is on this step (null: no bar). */
  export let runFraction: number | null = null;

  const ALL = [
    'switch',
    'a1',
    'a_arch',
    'a2',
    'a3',
    'a4',
    'a5',
    'a8',
    'a_sort',
    'a_add',
    'a_chg',
    'a_abs',
    'a_safe',
    'snapshot',
    'aruns',
    'built'
  ];
  $: keys = only ? [only] : ALL;
  const TITLES: Record<string, string> = {
    switch: 'The daily run’s switch',
    a_safe: 'Your downloads are never changed',
    snapshot: 'Audiobookshelf snapshot',
    aruns: 'Daily runs',
    built: 'How the library was built'
  };
  const titleOf = (key: string) => TITLES[key] ?? AUDIO_STEP[key]?.n ?? key;
  const MODE_WORD: Record<string, string> = { off: 'Off', analyse: 'Preview', on: 'On' };
  interface ListDef {
    kind: 'files' | 'books' | 'dups' | 'online' | 'meta' | 'arrivals';
    id: string;
    name: string;
    /** Under "More lists, for checking the cleanup’s work". */
    more?: boolean;
    filters?: { id: string; label: string }[];
  }
  /** Each step's lists (the ones that wait on you are under "Waiting on you"). */
  $: STEP_LISTS = {
    a1: [
      { kind: 'files', id: 'torrent_only', name: 'Download audio not in the library' },
      // The server's list holds the copies none of which is in the library; the count of every
      // copy (in the numbers fold) is larger, so the name says which ones these are.
      {
        kind: 'files',
        id: 'torrent_copy',
        name: 'Download files that are copies of another, none in the library'
      },
      { kind: 'files', id: 'library_only', name: 'Library files with no download file' },
      { kind: 'files', id: 'ai', name: 'Library files from the AI folder', more: true },
      { kind: 'files', id: 'archive_torrents', name: 'Archives in the downloads', more: true },
      { kind: 'files', id: 'size_only', name: 'Same size, other contents', more: true },
      { kind: 'files', id: 'unhashed', name: 'Could not be compared', more: true },
      { kind: 'files', id: 'linked', name: 'Already links to a download file', more: true }
    ],
    a_arch: [{ kind: 'arrivals', id: 'archives', name: 'Archives' }],
    a2: [
      // These three lists hold a file under each of its names (in the downloads and in the
      // library), so their counts are larger than the figures above, which count downloads only.
      {
        kind: 'files',
        id: 'damaged',
        name: 'Files that fail to play at an end (downloads and library)'
      },
      { kind: 'books', id: 'parts', name: 'Books in parts' },
      { kind: 'books', id: 'likely_copies', name: 'Folders that look like full copies' },
      { kind: 'files', id: 'no_chapters', name: 'Files without chapters (downloads and library)' },
      { kind: 'files', id: 'no_cover', name: 'Files without a cover (downloads and library)' },
      { kind: 'files', id: 'mojibake', name: 'Garbled Japanese names, read back', more: true },
      { kind: 'files', id: 'unreadable', name: 'Files that can’t be read', more: true },
      { kind: 'files', id: 'ext_mismatch', name: 'Files named as another format', more: true },
      { kind: 'files', id: 'raw_names', name: 'Names that are not UTF-8', more: true },
      { kind: 'books', id: 'unclear', name: 'Folders that are unclear', more: true },
      { kind: 'books', id: 'decoded', name: 'Books with garbled names', more: true }
    ],
    a3: [
      { kind: 'dups', id: 'auto', name: 'Proven the same: one copy is enough' },
      { kind: 'dups', id: 'different', name: 'Same name, different recordings' },
      { kind: 'dups', id: 'excluded', name: 'Left out: files the reader wrote' },
      { kind: 'dups', id: 'gate', name: 'Checked on the labeled pairs' },
      { kind: 'dups', id: 'unsure', name: 'Not sure it is the same recording', more: true },
      { kind: 'dups', id: 'damaged', name: 'Groups with a damaged copy', more: true }
    ],
    a4: [
      {
        kind: 'online',
        id: 'auto',
        name: 'Matched',
        filters: english
          ? []
          : [
              { id: 'auto:audible', label: 'Audible' },
              { id: 'auto:kikubon', label: 'kikubon' },
              { id: 'auto:audiobookjp', label: 'audiobook.jp' }
            ]
      },
      {
        kind: 'online',
        id: 'review',
        name: english
          ? 'Matched with a difference: another edition, author or volume'
          : 'Matched with a difference: another edition, volume or title',
        filters: Object.entries(REASON_LABELS).map(([id, label]) => ({ id: `review:${id}`, label }))
      },
      { kind: 'online', id: 'unknown', name: 'Not found' },
      {
        kind: 'online',
        id: 'none_expected',
        name: 'No store record expected: AI books, radio clips'
      },
      { kind: 'online', id: 'gate', name: 'Checked on the labeled books' },
      { kind: 'online', id: 'error', name: 'Lookups that failed', more: true }
    ],
    a5: [
      { kind: 'meta', id: 'flagged', name: 'Fields not confirmed: the best guess is used' },
      { kind: 'meta', id: 'no_record', name: 'No store record' },
      { kind: 'meta', id: 'ai', name: 'AI audiobooks and radio clips' },
      {
        kind: 'meta',
        id: 'labeled',
        name: 'Labeled books',
        filters: [{ id: 'gate', label: 'Differ from the label' }]
      },
      {
        kind: 'meta',
        id: 'field:authors:both_models',
        name: 'Authors decided by both models',
        more: true
      },
      {
        kind: 'meta',
        id: 'field:series:both_models',
        name: 'Series decided by both models',
        more: true
      },
      {
        kind: 'meta',
        id: 'field:record:both_models',
        name: 'Store record decided by both models',
        more: true
      },
      { kind: 'meta', id: 'all', name: 'Every recording', more: true }
    ],
    a_sort: [
      { kind: 'arrivals', id: 'identical', name: 'Identical to a file in the library' },
      { kind: 'arrivals', id: 'duplicate', name: 'Proven copies of a book in the library' },
      { kind: 'arrivals', id: 'better', name: 'Better copies of a book in the library' },
      {
        kind: 'arrivals',
        id: 'removed',
        name: 'Removed from the library by hand, not added again'
      },
      { kind: 'arrivals', id: 'waiting', name: 'Waiting: still changing' },
      { kind: 'arrivals', id: 'held', name: 'Held: the start or end doesn’t play' },
      { kind: 'arrivals', id: 'reviewed', name: 'Your choices, not carried out yet' }
    ],
    a_add: [
      { kind: 'arrivals', id: 'new', name: 'New books of this run' },
      { kind: 'arrivals', id: 'plan', name: 'The plan: the folder each book gets' }
    ],
    a_chg: [
      { kind: 'arrivals', id: 'library_changes', name: 'Changes of this run' },
      { kind: 'arrivals', id: 'library_kept', name: 'Kept as built' },
      {
        kind: 'arrivals',
        id: 'library_reader',
        name: 'Files the reader wrote, given back their original name'
      },
      { kind: 'arrivals', id: 'library_links', name: 'Reader links that followed a move' }
    ]
  } as Record<string, ListDef[]>;
  /** The lists of recordings with known answers, only where a step compared some. */
  $: listsOf = (key: string) =>
    (STEP_LISTS[key] ?? []).filter(
      (l) => (l.id !== 'gate' && l.id !== 'labeled') || checkedIn(key) > 0
    );
  $: mainLists = (key: string) => listsOf(key).filter((l) => !l.more);
  $: moreLists = (key: string) => listsOf(key).filter((l) => l.more);

  /** How many rows each list holds (asked once per pass; null until it answers). */
  let totals: Record<string, number | null> = {};
  /** Pairs of "Same recording twice?" with no choice yet (null until the list is read). */
  let dupsOpen: number | null = null;
  let countsFor: string | null = null;
  $: countsKey = status
    ? [lastAnalyses, analysis3, analysis4, analysis5, analysis7, keys.join(',')].join('|')
    : null;
  $: if (countsKey !== null && countsKey !== countsFor) {
    countsFor = countsKey;
    void loadCounts();
  }

  async function loadCounts() {
    const wanted = keys.flatMap((key) => STEP_LISTS[key] ?? []);
    if (keys.includes('a_chg')) wanted.push({ kind: 'arrivals', id: 'library_review', name: '' });
    const total = (l: ListDef) =>
      l.kind === 'files'
        ? api.audioFiles(l.id, 0, 1)
        : l.kind === 'books'
          ? api.audioBooks(l.id, 0, 1)
          : l.kind === 'dups'
            ? api.audioDups(l.id, 0, 1)
            : l.kind === 'online'
              ? api.audioOnline(l.id, 0, 1)
              : l.kind === 'meta'
                ? api.audioMeta(l.id, 0, 1)
                : api.audioArrivals(l.id, 0, 1);
    for (const l of wanted) {
      if (destroyed) return;
      try {
        const got = (await total(l)).total;
        totals = { ...totals, [`${l.kind}:${l.id}`]: got };
      } catch {
        totals = { ...totals, [`${l.kind}:${l.id}`]: null };
      }
    }
    if (keys.includes('a3') && !destroyed && !countsOpenDups(status))
      dupsOpen = await undecidedDups(api);
  }

  // Reactive on purpose: as a plain const the panel kept showing a step's old switch and state
  // after a change (seen on the built page: Off stayed marked after Preview was saved).
  $: rowOf = (key: string): AudioStageRow | null => rows[key] ?? null;
  $: rows = Object.fromEntries(
    Object.entries(STAGE_STEP)
      .filter(([k]) => Number(k) <= 5)
      .map(([k, key]) => [key, status?.stages.find((s) => s.stage === Number(k)) ?? null])
  ) as Record<string, AudioStageRow | null>;
  $: viewOf = (key: string) => views[rows[key]?.stage ?? 0] ?? EMPTY_VIEW;
  $: held = status ? audioHeld(status) : {};
  $: heldWhy = status ? audioHeldWhy(status) : {};
  /** The step the daily run is on now ('' when none runs). */
  $: runRow = (() => {
    if (!status?.stage7?.available || !status.stage7.running || !run7) return '';
    const stages = audioStagesOf(!!status.stage8?.available);
    const at = audioPosition(stages, run7.phase, activeStage ?? 0);
    return stages[at.stage]?.steps[at.row] ?? '';
  })();

  const cnt = (k: Record<string, number> | null | undefined, key: string) => k?.[key] ?? 0;
  /** The step's numbers about the whole library. */
  $: statsOf = (key: string): { n: string; label: string }[] => {
    if (!status) return [];
    switch (key) {
      case 'a1': {
        const w = p1?.walk;
        return w
          ? [
              {
                n: n(w.audio.torrents),
                label: `files in your downloads (${bytesText(w.bytes.torrents)})`
              },
              {
                n: n(w.audio.library),
                label:
                  w.audio.library > 0 &&
                  cnt(status.stage1.counts, 'library.linked') === w.audio.library
                    ? 'files in the library, all links to a download'
                    : 'files in the library'
              }
            ]
          : [];
      }
      case 'a2': {
        const k = status.stage2.counts;
        return k
          ? [
              {
                n: n(
                  cnt(k, 'torrents.single') +
                    cnt(k, 'torrents.parts') +
                    cnt(k, 'torrents.likely_copies') +
                    cnt(k, 'torrents.unclear')
                ),
                label: 'books'
              },
              {
                n: n(cnt(k, 'torrents.health.damaged')),
                label: 'files in your downloads fail to play at the start or the end'
              },
              { n: n(cnt(k, 'torrents.parts')), label: 'books in parts' }
            ]
          : [];
      }
      case 'a3': {
        const k = status.stage3?.counts;
        return k
          ? [
              { n: n(provenCopies(k)), label: 'recordings with a copy not needed' },
              { n: n(cnt(k, 'dropped')), label: 'copies not needed' },
              {
                n: n(
                  Object.keys(k)
                    .filter((x) => x.startsWith('pairs.') && x.endsWith('.different'))
                    .reduce((a, x) => a + k[x], 0)
                ),
                label: 'same name, different recordings'
              }
            ]
          : [];
      }
      case 'a4': {
        const k = s4?.counts;
        return k
          ? [
              { n: n(cnt(k, 'auto')), label: 'matched' },
              { n: n(cnt(k, 'review')), label: 'matched with a difference' },
              { n: n(cnt(k, 'unknown')), label: 'not found' },
              { n: n(cnt(k, 'none_expected')), label: 'no store record expected' }
            ]
          : [];
      }
      case 'a5':
        return p5
          ? [
              { n: n(p5.units), label: 'recordings decided' },
              { n: n(p5.counts?.title?.flagged ?? 0), label: 'titles not confirmed' },
              ...(p5.inUse
                ? [
                    {
                      n: `$${p5.inUse.costUsd.toFixed(2)}`,
                      label: 'AI cost of the answers in use'
                    }
                  ]
                : [])
            ]
          : [];
      case 'a_chg': {
        const ch = status.stage7?.available ? status.stage7.report?.changes : null;
        return ch
          ? [
              { n: n(ch.ledger), label: 'books in the library' },
              { n: n(ch.candidates), label: 'differ from what the cleanup decides now' }
            ]
          : [];
      }
      default:
        return [];
    }
  };
  /** A run step's figures of the last run, as lines of "Every number of this step". */
  $: runFigures = (key: string): string[] => {
    if (!status) return [];
    const r = status.stage7?.available ? (status.stage7.report ?? null) : null;
    const o = r?.outcomes ?? run7?.classify ?? null;
    const a = run7?.abs;
    switch (key) {
      case 'a_arch':
        return run7?.archives
          ? [
              `${n(run7.archives.total)} archives known, ${n(run7.archives.thisRun)} files unpacked in the last run.`
            ]
          : [];
      case 'a_sort':
        return o
          ? [
              `The last run: ${n(cnt(o, 'new'))} new, ${n(cnt(o, 'identical') + cnt(o, 'duplicate'))} already in the library, ${n(cnt(o, 'better'))} better copies, ${n(cnt(o, 'held'))} held.`
            ]
          : [];
      case 'a_add':
        return r
          ? [
              r.mode === 'on'
                ? `${n(r.added)} added in the last run.`
                : `${n(r.planned)} would be added (Preview).`
            ]
          : [];
      case 'a_abs':
        return a && run7?.mode === 'on' && a.before !== null && a.after !== null
          ? [
              `Audiobookshelf: ${n(a.before)} items before the run, ${n(a.after)} after it; it shows ${n(a.found)} of the new books and does not show ${n(a.missing)}.`
            ]
          : [];
      case 'a_chg': {
        const ch = r?.changes;
        return [
          ...(ch
            ? [
                `${n(ch.counts.changes)} ${ch.mode === 'on' ? 'changes made' : 'changes listed (Preview)'} in the last run.`
              ]
            : []),
          'A rename or move waits while someone is listening to the book. A waiting one shows “Rename now” or “Move now” in the list of changes.'
        ];
      }
      default:
        return [];
    }
  };

  /** How many recordings with known answers a step's check compared. */
  $: checkedIn = (key: string): number =>
    key === 'a3'
      ? (p3?.gate?.checked ?? 0)
      : key === 'a4'
        ? (p4?.gate?.checked ?? 0)
        : key === 'a5'
          ? Object.values(p5?.gate?.fields ?? {}).reduce((a, f) => a + f.auto, 0)
          : 0;

  /** The step's check on the labeled books, in the card's own words. */
  $: checkOf = (key: string): { ok: boolean; text: string } | null => {
    const gate = key === 'a3' ? p3?.gate : key === 'a4' ? p4?.gate : key === 'a5' ? p5?.gate : null;
    const text = views[rows[key]?.stage ?? 0]?.gate;
    if (!gate || !text || !(gate.error || checkedIn(key))) return null;
    const ok = !gate.error && gate.passed;
    if (ok && key === 'a3' && p3?.gate)
      return {
        ok,
        text: `${n(p3.gate.correct)} of ${n(p3.gate.checked)} labeled pairs came out as labeled.`
      };
    if (ok && key === 'a4' && p4?.gate)
      return { ok, text: `On the labeled books: passes (${n(p4.gate.checked)} checked).` };
    if (ok && key === 'a5' && p5?.gate)
      return {
        ok,
        text: `On the labeled books every field passes (${n(
          Object.values(p5.gate.fields).reduce((a, f) => a + f.auto, 0)
        )} values checked).`
      };
    return { ok, text: text.replace(/ [✓✗] /, ' ') };
  };

  /** Every line the step's card showed, for "Every number of this step". */
  $: numbersOf = (key: string): string[] => {
    if (!status) return [];
    const s7 = status.stage7?.available ? status.stage7 : null;
    const report = reportLines(s7).map(L);
    const starting = (...heads: string[]) =>
      report.filter((line) => heads.some((h) => line.startsWith(h)));
    const row = rows[key];
    if (row) {
      const v = views[row.stage];
      return [
        v.summary ?? '',
        ...v.lines,
        ...v.found,
        ...(key === 'a3' && p3?.gate
          ? [...gateLines(p3.gate), ...p3.gate.misses.slice(0, 10).map(missLine)]
          : []),
        ...(key === 'a4' && p4?.gate
          ? [...onlineGateLines(p4.gate), ...p4.gate.misses.slice(0, 10).map(onlineMissLine)]
          : []),
        ...(key === 'a5' && p5?.gate
          ? [...metaGateLines(p5.gate).map(L), ...p5.gate.misses.slice(0, 10).map(metaMissLine)]
          : []),
        ...(key === 'a5' && s5 && row.mode !== 'off' ? [spendLine(s5) ?? ''] : []),
        hint(row)
      ].filter(Boolean);
    }
    switch (key) {
      case 'a_arch':
        return [...runFigures(key), ...starting('Archives:')];
      case 'a_sort':
        return [...runFigures(key), ...starting('Recordings:', 'To look at')];
      case 'a_add':
        return [...runFigures(key), ...starting('Plan:')];
      case 'a_abs':
        return [
          ...runFigures(key),
          ...(run7 && run7.mode === 'on' ? [absLine(run7.abs)] : []),
          ...starting('Audiobookshelf reads')
        ];
      case 'a_chg':
        return [
          ...runFigures(key),
          ...changesLines(s7?.report?.changes).map(L),
          ...starting('Existing books whose')
        ];
      case 'built':
        return stage6
          ? [
              ...views[6].lines,
              ...(p6?.check ? [...checkLines(p6).map(L), ...labelDiffLines(p6).slice(0, 20)] : []),
              hint(stage6)
            ].filter(Boolean)
          : [];
      default:
        return [];
    }
  };

  /** The same lines in the page's own words (no internal word reaches the page). */
  $: plainNumbers = (key: string): string[] => numbersOf(key).map(plainWords);

  /** The rows of "Title, authors, narrators, series"'s check: one per field, against its bar. */
  $: metaGateRows = Object.entries(p5?.gate?.fields ?? {}).map(([f, g]) => ({
    label: FIELD_LABELS[f] ?? f,
    right: g.percent === null ? 'not measured' : `${g.percent.toFixed(1)} % of ${n(g.auto)}`,
    bar: metaBar === null ? '' : `${metaBar} %`,
    ok: g.percent === null ? null : g.passed
  }));
  /** The bar a field must reach on the labeled books (a setting); null until it is read. */
  let metaBar: number | null = null;
  let barAsked = false;
  $: if (keys.includes('a5') && !barAsked) {
    barAsked = true;
    void api
      .settings()
      .then((got) => (metaBar = got.settings.gate.audiobookMetaPercent ?? null))
      .catch(() => (metaBar = null));
  }

  /** The library is built and switched to: its record is shown, without the build's controls. */
  $: finished = status?.switch?.state === 'switched' || status?.switch?.state === 'deleted';
  /** Nothing that the page would tell is wrong right now. */
  $: allWell =
    !!status &&
    status.roots.ok &&
    !(
      (status.stage6?.sidecar && !status.stage6.sidecar.online) ||
      status.stage7?.sidecarReady === false
    ) &&
    !diskBusy(status.lock);

  const PROGRESS_PAGE = 20;
  let progressAt = 0;
  $: progressRows = snapshot?.progress.slice(progressAt, progressAt + PROGRESS_PAGE) ?? [];
  $: snapshotStats = latest
    ? [
        { n: n(latest.summary.libraries), label: 'Audiobookshelf libraries' },
        ...(latest.summary.perLibrary ?? []).map((l) => ({
          n: l.items === null ? '–' : n(l.items),
          label: l.name ?? 'a library without a name'
        })),
        { n: n(latest.summary.progress), label: 'books with listening progress' },
        {
          n: `${n(latest.summary.finished)} · ${n(latest.summary.inProgress)}`,
          label: 'finished · started'
        }
      ]
    : [];

  function pickMode(key: string, value: string) {
    const stage = key === 'built' ? stage6 : rows[key];
    if (stage) void setMode(stage, value as AudioStageMode | 'on');
  }
  function againOf(key: string) {
    const stage = rows[key];
    if (stage) void analyseAgain(stage);
  }

  let status: AudioStatus | null = null;
  let error = '';
  let actionError = '';
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let snapshot: AbsSnapshot | null = null;
  let snapshotId: number | null = null;
  /** The stages' analyses and phases last seen (the lists reload when they change). */
  let lastAnalyses: string | null = null;

  $: p3 = status?.stage3?.progress ?? null;
  $: bars3 = [audioStage3Bar(p3, Date.now())].filter((b): b is ProgressBar => b !== null);
  /** Stage 3's analysis and phase: the duplicate lists reload when it changes. */
  $: analysis3 = p3 ? `${p3.analysisId}:${p3.phase}:${p3.finishedAt ?? ''}` : '';
  $: s4 = status?.stage4 ?? null;
  $: p4 = s4?.progress ?? null;
  $: bars4 = [audioStage4Bar(s4)].filter((b): b is ProgressBar => b !== null);
  /** Stage 4's analysis and phase (the online lists reload when it changes, or every 50 decided). */
  $: analysis4 = p4
    ? `${p4.analysisId}:${p4.phase}:${p4.finishedAt ?? ''}:${Math.floor(p4.decided / 50)}`
    : '';
  $: s5 = status?.stage5 ?? null;
  $: p5 = s5?.progress ?? null;
  $: bars5 = [audioStage5Bar(s5)].filter((b): b is ProgressBar => b !== null);
  /** Stage 5's analysis and phase (the metadata list reloads when it changes). */
  $: analysis5 = p5
    ? `${p5.analysisId}:${p5.phase}:${p5.finishedAt ?? ''}:${Math.floor(p5.decided / 200)}`
    : '';
  $: stage6 = status?.stages.find((s) => s.stage === 6) ?? null;
  $: s6 = status?.stage6?.available ? status.stage6 : null;
  $: p6 = s6?.progress ?? null;
  $: bars6 = [audioStage6Bar(s6)].filter((b): b is ProgressBar => b !== null);
  /** Stage 6's analysis and phase: the sample reloads when it changes. */
  $: analysis6 = p6 ? `${p6.analysisId}:${p6.phase}` : '';
  /** Stage 7 (WP21f-1): the daily new arrivals. */
  $: stage7 = status?.stages.find((s) => s.stage === 7) ?? null;
  $: run7 = status?.stage7?.available ? (status.stage7.run ?? null) : null;
  $: analysis7 = run7 ? `${run7.runId}:${run7.phase}` : '';
  $: stage8 = status?.stages.find((s) => s.stage === 8) ?? null;
  $: p8 = status?.stage8?.available ? status.stage8.progress : null;
  $: pass8 = p8 ? `${p8.runId ?? ''}:${p8.phase}:${p8.finishedAt ?? ''}` : '';
  /** While a run waits for stages 1-5, the bar of the one that is working. */
  $: activeStage = [1, 2, 3, 4, 5].find(
    (k) => status?.stages.find((s) => s.stage === k)?.state === 'analysing'
  );
  $: stage7Bars = activeStage ? (views[activeStage]?.bars ?? []) : [];
  $: if (analysis6 !== sampleFor) void loadSample(analysis6);
  let sample: AudioBuildBook[] = [];
  let sampleFor = '';
  async function loadSample(key: string) {
    sampleFor = key;
    if (!key) {
      sample = [];
      return;
    }
    try {
      sample = (await api.audioBuild('sample', 0, 30)).items as unknown as AudioBuildBook[];
    } catch {
      sample = [];
    }
  }
  const EMPTY_VIEW: StageView = {
    bars: [],
    lines: [],
    waiting: null,
    found: [],
    done: false,
    summary: null,
    gate: null
  };
  interface StageView {
    bars: ProgressBar[];
    lines: string[];
    waiting: string | null;
    found: string[];
    /** The stage's analysis has finished (the bar and the waiting line give way to the summary). */
    done: boolean;
    summary: string | null;
    gate: string | null;
  }
  /** Per stage: its bars, lines, waiting text and what it found. */
  $: views = {
    1: {
      bars: bars1,
      lines: audioStage1Lines(p1, Date.now()),
      waiting: status?.stage1.waiting ?? null,
      found: identityLines(status?.stage1.counts ?? null),
      done: p1?.phase === 'done',
      summary: status ? stageSummary(1, status) : null,
      gate: null
    },
    2: {
      bars: bars2,
      lines: audioStage2Lines(p2),
      waiting: status?.stage2.waiting ?? null,
      found: booksLines(status?.stage2.counts ?? null),
      done: p2?.phase === 'done',
      summary: status ? stageSummary(2, status) : null,
      gate: null
    },
    3: {
      bars: bars3,
      lines: audioStage3Lines(p3),
      waiting: status?.stage3?.waiting ?? null,
      found: dupLines(status?.stage3?.counts ?? null),
      done: p3?.phase === 'done',
      summary: status ? stageSummary(3, status) : null,
      gate: gateSummary(3, p3?.gate)
    },
    4: {
      bars: bars4,
      lines: audioStage4Lines(s4),
      waiting: s4?.waiting ?? null,
      found: onlineFoundLines(s4?.counts ?? null),
      done: p4?.phase === 'done',
      summary: status ? stageSummary(4, status) : null,
      gate: gateSummary(4, p4?.gate)
    },
    5: {
      bars: bars5,
      lines: audioStage5Lines(s5),
      waiting: s5?.waiting ?? null,
      found: metaCountLines(p5?.counts),
      done: p5?.phase === 'done',
      summary: status ? stageSummary(5, status) : null,
      gate: metaGateSummary(p5?.gate)
    },
    6: {
      bars: bars6.map((b) => ({ ...b, label: L(b.label) })),
      lines: audioStage6Lines(s6).map(L),
      waiting: L(s6?.waiting ?? status?.stage6?.waiting ?? '') || null,
      found: [],
      done: p6?.phase === 'done' || p6?.phase === 'planned',
      summary: L(stage6Summary(s6)),
      gate: null
    }
  } as Record<number, StageView>;
  function hint(stage: AudioStageRow): string {
    if (stage.stage === 6) return L(STAGE6_HINTS[stage.mode]);
    const mode = stage.mode === 'on' ? 'analyse' : stage.mode;
    if (stage.stage === 5) return STAGE5_HINTS[mode];
    if (stage.stage === 4) return english ? STAGE4_HINTS_EN[mode] : STAGE4_HINTS[mode];
    return stage.stage === 3 ? STAGE3_HINTS[mode] : (AUDIO_STAGE_HINTS[stage.stage]?.[mode] ?? '');
  }
  $: p1 = status?.stage1.progress ?? null;
  $: p2 = status?.stage2.progress ?? null;
  $: bars1 = [audioStage1Bar(p1, Date.now())].filter((b): b is ProgressBar => b !== null);
  $: bars2 = [audioStage2Bar(p2, Date.now())].filter((b): b is ProgressBar => b !== null);
  $: latest = status?.stage0.latest ?? null;
  $: snapshotError =
    (status?.stages.find((s) => s.stage === 0)?.progress as { error?: string | null } | undefined)
      ?.error ?? null;

  onMount(() => void refresh());

  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  function describe(err: unknown): string {
    if (err instanceof LibraryApiError && (err.kind === 'unreachable' || err.kind === 'timeout')) {
      return 'The library server cannot be reached (offline, or the server is down).';
    }
    return (err as Error).message;
  }

  async function refresh() {
    if (destroyed) return;
    clearTimeout(timer);
    try {
      status = await api.audioStatus();
      error = status.available
        ? ''
        : `The audiobook cleanup is off on the server: ${status.error ?? ''}`;
      const id = status.stage0?.latest?.id ?? null;
      if (id !== null && id !== snapshotId) {
        snapshotId = id;
        snapshot = await api.absSnapshot(id).catch(() => null);
      }
      // A stage finished or started again: the lists show what it found now.
      const analyses = [status.stage1?.progress, status.stage2?.progress]
        .map((p) => (p ? `${p.analysisId}:${p.phase}` : '-'))
        .join('|');
      if (analyses !== lastAnalyses) {
        lastAnalyses = analyses;
      }
    } catch (err) {
      if (!destroyed) error = describe(err);
    }
    if (!destroyed) {
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState !== 'hidden' ? POLL_MS : POLL_MS * 6
      );
    }
  }

  async function setMode(stage: AudioStageRow, mode: AudioStageMode | 'on') {
    if (stage.mode === mode) return;
    const step = AUDIO_STEP[STAGE_STEP[stage.stage] ?? ''];
    if (stage.stage === 6 && mode === 'on') {
      // On builds the new library on the NAS: it asks first, with what would be built.
      if (!(await confirmDestructive(libraryCopy(buildOnCopy(L(stage6Summary(s6))), library))))
        return;
    } else {
      // Every switch asks first (the prototype's "Switch to Preview": the step and what it then does).
      const word = MODE_WORD[mode] ?? mode;
      const what =
        stage.stage === 6
          ? mode === 'off'
            ? 'Builds nothing.'
            : 'Plans the library’s folders and checks every download file it would link. Writes nothing.'
          : (step?.m?.[mode === 'off' ? 0 : 1] ?? '');
      const ok = await confirmDestructive({
        title: `Switch to ${word}?`,
        message: [
          `${stage.stage === 6 ? 'Building the library' : (step?.n ?? stage.name)}: ${what}`
        ],
        confirmLabel: `Switch to ${word}`,
        irreversible: false,
        danger: false
      });
      if (!ok) return;
    }
    actionError = '';
    try {
      status = await api.setAudioStageMode(stage.stage, mode);
    } catch (err) {
      actionError = describe(err);
    }
  }

  /** Stages whose "Run the analysis again" was sent and has not come back yet. */
  let analysing: Record<number, boolean> = {};

  /**
   * "Run the analysis again" starts the stage over, so it asks first (a second press on a slow
   * page started stage 5 over again on 2026-11-20) and can't be pressed while it is sent.
   */
  async function analyseAgain(stage: AudioStageRow) {
    const again = AUDIO_STEP[STAGE_STEP[stage.stage] ?? '']?.again;
    const ok = await confirmDestructive(
      again
        ? {
            // The prototype's question: the button's own words, then what it does.
            title: `${again[0]}?`,
            message: [again[1]],
            confirmLabel: again[0],
            irreversible: false,
            danger: false
          }
        : analyseAgainCopy('Plan again', 'The library is planned again from the steps before it.')
    );
    if (!ok) return;
    actionError = '';
    analysing = { ...analysing, [stage.stage]: true };
    try {
      status = await api.audioAnalyseAgain(stage.stage);
    } catch (err) {
      actionError = describe(err);
    } finally {
      analysing = { ...analysing, [stage.stage]: false };
    }
  }

  /** Stage 6: the move list or the plan as CSV. */
  async function downloadBuild(file: 'moves.csv' | 'plan.csv') {
    actionError = '';
    try {
      const blob = await api.audioBuildFile(file);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file === 'moves.csv' ? 'audiobooks-move-list.csv' : 'audiobooks-build-plan.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      actionError = describe(err);
    }
  }

  async function checkAgain() {
    actionError = '';
    try {
      status = await api.audioBuildCheckAgain();
    } catch (err) {
      actionError = describe(err);
    }
  }

  async function takeSnapshot() {
    const ok = await confirmDestructive({
      title: 'Take a snapshot?',
      message: [
        'Reads Audiobookshelf’s libraries and everyone’s listening progress now. Nothing in Audiobookshelf changes.'
      ],
      confirmLabel: 'Take a snapshot',
      irreversible: false,
      danger: false
    });
    if (!ok) return;
    actionError = '';
    try {
      status = await api.takeAbsSnapshot();
      setTimeout(() => void refresh(), 1500);
    } catch (err) {
      actionError = describe(err);
    }
  }

  async function download(format: 'json' | 'csv') {
    if (snapshotId === null) return;
    actionError = '';
    try {
      const blob = await api.absSnapshotFile(snapshotId, format);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download =
        format === 'csv'
          ? `audiobookshelf-progress-${snapshotId}.csv`
          : `audiobookshelf-snapshot-${snapshotId}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      actionError = describe(err);
    }
  }

  function position(seconds: number | null): string {
    if (seconds === null) return '–';
    const t = Math.round(seconds);
    return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  }

  async function resumeSite(site: string) {
    const name = SITE_LABELS[site] ?? site;
    const ok = await confirmDestructive({
      title: `Resume ${name}?`,
      message: [`The cleanup asks ${name} again, at its usual pace.`],
      confirmLabel: 'Resume',
      irreversible: false,
      danger: false
    });
    if (!ok) return;
    actionError = '';
    try {
      await api.resumeSite(site);
      await refresh();
    } catch (err) {
      actionError = describe(err);
    }
  }

  async function retrySite(site: string) {
    const name = SITE_LABELS[site] ?? site;
    const ok = await confirmDestructive({
      title: 'Ask the given-up ones again?',
      message: [
        `The questions ${name} never answered are asked once more. An answer already stored is not asked again.`
      ],
      confirmLabel: 'Ask them again',
      irreversible: false,
      danger: false
    });
    if (!ok) return;
    actionError = '';
    try {
      await api.retryAudioSite(site);
      await refresh();
    } catch (err) {
      actionError = describe(err);
    }
  }
</script>

{#if error && !status}
  <p class="c-notice" role="alert">{error}</p>
{:else if !status}
  <StepHint>Loading…</StepHint>
{:else}
  <div data-testid="audio-status">
    {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
    {#if actionError}<p class="c-notice" role="alert">{actionError}</p>{/if}

    {#each keys as key (key)}
      {#if !only}<h3 class="ab-h">{titleOf(key)}</h3>{/if}

      {#if rowOf(key)}
        <!-- A step with a switch of its own (the server's stages 1-5). -->
        <div data-testid="audio-stage-{rowOf(key)?.stage}">
          {#if rowOf(key)?.pauseReason}
            <StepNote text={plainWords(rowOf(key)?.pauseDetail ?? rowOf(key)?.pauseReason ?? '')} />
          {/if}
          {#if key === 'a4' && s4 && rowOf(key)?.mode !== 'off'}
            {#if s4.fetcher && !s4.fetcher.online}
              <StepNote
                title="The stores can’t be asked"
                text="The program that asks the stores is not running: nothing is asked until it is back."
                testid="audio-fetcher-offline"
              />
            {/if}
            {#each s4.sites.filter((x) => x.pausedReason) as site (site.site)}
              <StepNote text={plainWords(siteLine(site))} testid="audio-site-problem-{site.site}">
                <button
                  class="c-btn c-btn-secondary c-btn-sm"
                  on:click={() => resumeSite(site.site)}>Resume</button
                >
              </StepNote>
            {/each}
          {/if}
          {#if held[key]}<StepNote kind="held" text={heldWhy[key] ?? ''} />{/if}

          {#if rowOf(key)?.mode !== 'off' && !viewOf(key).done}
            <StepWork
              bars={viewOf(key).bars}
              text={!rowOf(key)?.pauseReason ? plainWords(viewOf(key).waiting ?? '') : ''}
              testid="audio-progress-{rowOf(key)?.stage}"
            />
          {/if}

          {#if runLine}
            <StepRun title={runTitle} line={runLine} fraction={runFraction} />
          {/if}

          {#if statsOf(key).length}
            <StepBlock title="The whole library">
              <StepStats items={statsOf(key)} />
            </StepBlock>
          {/if}

          {#if key === 'a3' && openDups(status, dupsOpen) > 0}
            <StepBlock title="Waiting on you">
              <StepList
                name={AUDIO_NEEDS.a3.title}
                count={openDups(status, dupsOpen)}
                need={AUDIO_NEEDS.a3.until}
                sub="{n(openDups(status, dupsOpen))} to decide · {AUDIO_NEEDS.a3
                  .until} · from the step “{AUDIO_STEP.a3.n}”"
                testid="audio-dups-review"
                on:close={() => void loadCounts()}
              >
                <CleanupAudioDups {api} {library} analysis={analysis3} ask />
              </StepList>
            </StepBlock>
          {/if}

          <StepBlock title="Its lists">
            {#each mainLists(key) as l (l.kind + l.id)}
              <StepList
                name={l.name}
                count={l.id === 'gate' ? null : (totals[`${l.kind}:${l.id}`] ?? null)}
                sub={l.id === 'gate' ? `from the step “${AUDIO_STEP[key].n}”` : ''}
                step={AUDIO_STEP[key].n}
                testid="audio-list-{l.kind}-{l.id}"
              >
                {#if l.kind === 'files' || l.kind === 'books'}
                  <CleanupAudioFiles
                    {api}
                    {library}
                    kind={l.kind}
                    list={l.id}
                    analysis={lastAnalyses ?? ''}
                  />
                {:else if l.kind === 'dups'}
                  <CleanupAudioDups
                    {api}
                    {library}
                    analysis={analysis3}
                    only={l.id}
                    gate={p3?.gate ?? null}
                  />
                {:else if l.kind === 'online'}
                  <CleanupAudioOnline
                    {api}
                    {library}
                    analysis={analysis4}
                    only={l.id}
                    filters={l.filters ?? []}
                    gate={p4?.gate ?? null}
                  />
                {:else}
                  {#if l.id === 'labeled' && metaGateRows.length}
                    <GateTable rows={metaGateRows} testid="audio-meta-gate-table" />
                  {/if}
                  <CleanupAudioMeta
                    {api}
                    {library}
                    analysis={analysis5}
                    only={l.id}
                    filters={l.filters ?? []}
                  />
                {/if}
              </StepList>
              {#if key === 'a4' && l.id === 'none_expected' && s4}
                <StepList
                  name="The stores, one by one"
                  count={null}
                  sub="{n(s4.sites.length)} {s4.sites.length === 1
                    ? 'entry'
                    : 'entries'} · from the step “{AUDIO_STEP.a4.n}”"
                  testid="audio-sites"
                >
                  <StepHint>
                    Each store the cleanup asks, how many answers it holds, and whether it is
                    working. An answer is stored for good and never asked or paid for twice.
                  </StepHint>
                  {#each s4.sites as site (site.site)}
                    <StepTool
                      title={SITE_LABELS[site.site] ?? site.site}
                      what="{site.enabled ? `${siteCounts(site)} · ` : ''}{siteState(
                        site,
                        s4.fetcher?.online !== false
                      )}"
                      testid="audio-site-{site.site}"
                    >
                      {#if site.pausedReason}
                        <button
                          class="c-btn c-btn-secondary c-btn-sm"
                          on:click={() => resumeSite(site.site)}>Resume</button
                        >
                      {/if}
                      {#if site.failed > 0}
                        <button
                          class="c-btn c-btn-secondary c-btn-sm"
                          on:click={() => retrySite(site.site)}
                          data-testid="audio-site-retry-{site.site}"
                          >Ask the given-up ones again</button
                        >
                      {/if}
                    </StepTool>
                  {/each}
                </StepList>
              {/if}
            {/each}
            {#if moreLists(key).length}
              <StepMore count={moreLists(key).length}>
                {#each moreLists(key) as l (l.kind + l.id)}
                  <StepList
                    name={l.name}
                    count={totals[`${l.kind}:${l.id}`] ?? null}
                    step={AUDIO_STEP[key].n}
                    testid="audio-list-{l.kind}-{l.id}"
                  >
                    {#if l.kind === 'files' || l.kind === 'books'}
                      <CleanupAudioFiles
                        {api}
                        {library}
                        kind={l.kind}
                        list={l.id}
                        analysis={lastAnalyses ?? ''}
                      />
                    {:else if l.kind === 'dups'}
                      <CleanupAudioDups {api} {library} analysis={analysis3} only={l.id} />
                    {:else if l.kind === 'online'}
                      <CleanupAudioOnline {api} {library} analysis={analysis4} only={l.id} />
                    {:else}
                      <CleanupAudioMeta {api} {library} analysis={analysis5} only={l.id} />
                    {/if}
                  </StepList>
                {/each}
              </StepMore>
            {/if}
          </StepBlock>

          {#if checkOf(key)}
            <StepBlock title="Can it be trusted?">
              <div data-testid="audio-gate-summary-{rowOf(key)?.stage}">
                <StepCheck ok={checkOf(key)?.ok ?? false} text={checkOf(key)?.text ?? ''} />
              </div>
            </StepBlock>
          {/if}

          <StepBlock title="Its switch">
            <StepSwitch
              label={AUDIO_STEP[key].n}
              value={rowOf(key)?.mode === 'on' ? 'analyse' : (rowOf(key)?.mode ?? 'off')}
              testid="audio-stage-{rowOf(key)?.stage}"
              options={[
                { value: 'off', label: 'Off', what: AUDIO_STEP[key].m?.[0] ?? '' },
                { value: 'analyse', label: 'Preview', what: AUDIO_STEP[key].m?.[1] ?? '' }
              ]}
              on:pick={(e) => pickMode(key, e.detail)}
            />
            <StepHint>
              There is no “On” here because this step never changes anything itself: it records what
              it finds, and “{AUDIO_STEP.a_add.n}” acts on it.
            </StepHint>
          </StepBlock>

          <StepBlock title="Run it again">
            <StepTool
              title={AUDIO_STEP[key].again?.[0] ?? 'Run it again'}
              what="{AUDIO_STEP[key].again?.[1] ??
                ''} New books never need this: the daily run does it for them.{rowOf(key)?.mode ===
              'off'
                ? ' The step is Off: switch it to Preview first.'
                : ''}"
            >
              <button
                class="c-btn c-btn-secondary c-btn-sm"
                disabled={rowOf(key)?.mode === 'off' ||
                  analysing[rowOf(key)?.stage ?? 0] ||
                  rowOf(key)?.state === 'analysing'}
                on:click={() => againOf(key)}
                data-testid="audio-analyse-again-{rowOf(key)?.stage}"
                >{analysing[rowOf(key)?.stage ?? 0] || rowOf(key)?.state === 'analysing'
                  ? 'Working…'
                  : (AUDIO_STEP[key].again?.[0] ?? 'Run it again')}</button
              >
            </StepTool>
          </StepBlock>

          <StepTech lines={plainNumbers(key)} testid="audio-details-{rowOf(key)?.stage}" />
        </div>
      {:else if key === 'a8'}
        {#if stage8 && status.stage8?.available}
          <CleanupAudioEbooks
            {api}
            {status}
            {library}
            stage={stage8}
            pass={pass8}
            {runTitle}
            {runLine}
            {runFraction}
            heldWhy={heldWhy.a8 ?? ''}
            onStatus={(next) => (status = next)}
          />
        {:else}
          <StepHint>This library has no such step.</StepHint>
        {/if}
      {:else if key === 'a_arch' || key === 'a_sort' || key === 'a_add' || key === 'a_abs' || key === 'a_chg'}
        <!-- A step of the daily run without a switch of its own. -->
        <div data-testid="audio-step-{key}">
          {#if stage7 && status.stage7?.available && runRow === key}
            <CleanupAudioArrivals
              {api}
              {library}
              {status}
              stage={stage7}
              stageBars={stage7Bars}
              pieces={['pause', 'stands']}
              onStatus={(next) => (status = next)}
            />
          {/if}

          {#if runLine}
            <StepRun title={runTitle} line={runLine} fraction={runFraction} />
          {/if}

          {#if statsOf(key).length}
            <StepBlock title="The whole library">
              <StepStats items={statsOf(key)} />
            </StepBlock>
          {/if}

          {#if key === 'a_sort' && openArrivals(status) > 0}
            <StepBlock title="Waiting on you">
              <StepList
                name={AUDIO_NEEDS.a_sort.title}
                count={openArrivals(status)}
                need={AUDIO_NEEDS.a_sort.until}
                sub="{n(openArrivals(status))} to decide · {AUDIO_NEEDS.a_sort
                  .until} · from the step “{AUDIO_STEP.a_sort.n}”"
                testid="audio-arrivals-review"
                on:close={() => void refresh()}
              >
                <CleanupAudioArrivalsLists {api} {library} run={analysis7} ask="arrivals" />
              </StepList>
            </StepBlock>
          {/if}
          {#if key === 'a_chg' && (totals['arrivals:library_review'] ?? 0) > 0}
            <StepBlock title="Waiting on you">
              <StepList
                name={AUDIO_NEEDS.a_chg.title}
                count={totals['arrivals:library_review'] ?? 0}
                need={AUDIO_NEEDS.a_chg.until}
                sub="{n(totals['arrivals:library_review'] ?? 0)} to decide · {AUDIO_NEEDS.a_chg
                  .until} · from the step “{AUDIO_STEP.a_chg.n}”"
                testid="audio-library-review"
                on:close={() => void loadCounts()}
              >
                <CleanupAudioArrivalsLists {api} {library} run={analysis7} ask="changes" />
              </StepList>
            </StepBlock>
          {/if}

          {#if listsOf(key).length}
            <StepBlock title="Its lists">
              {#each listsOf(key) as l (l.kind + l.id)}
                <StepList
                  name={l.name}
                  count={totals[`${l.kind}:${l.id}`] ?? null}
                  step={AUDIO_STEP[key].n}
                  testid="audio-list-{l.kind}-{l.id}"
                  on:close={() => void loadCounts()}
                >
                  <CleanupAudioArrivalsLists {api} {library} run={analysis7} only={l.id} />
                </StepList>
              {/each}
            </StepBlock>
          {/if}

          {#if key === 'a_chg' && status.stage7?.available && status.stage7.libraryChanges}
            <StepBlock title="Its switch">
              <p class="ab-set" data-testid="audio-library-changes-mode">
                <b>{MODE_WORD[status.stage7.libraryChanges]}</b> · “Changes to books already in the{english
                  ? ' English'
                  : ''} library” is a setting, in Settings › Daily run: audiobooks.
                <a class="c-link" href="{pagePath}/cleanup?tab=settings#cleanup-set-audiobooks"
                  >Open Settings</a
                >
              </p>
            </StepBlock>
          {/if}

          {#if key === 'a_add' && stage7 && status.stage7?.available}
            <CleanupAudioArrivals
              {api}
              {library}
              {status}
              stage={stage7}
              pieces={['plan']}
              onStatus={(next) => (status = next)}
            />
          {/if}

          <StepTech lines={plainNumbers(key)} />
          {#if !numbersOf(key).length && !listsOf(key).length}
            <StepHint>
              This step has no list and no switch of its own: it is part of the daily run.
            </StepHint>
          {/if}
        </div>
      {:else if key === 'switch'}
        {#if stage7 && status.stage7?.available}
          <CleanupAudioArrivals
            {api}
            {library}
            {status}
            stage={stage7}
            pieces={['pause', 'switch']}
            onStatus={(next) => (status = next)}
          />
        {:else}
          <StepHint>This library has no daily run yet.</StepHint>
        {/if}
      {:else if key === 'aruns'}
        <CleanupAudioRuns {api} run={analysis7} />
        {#if stage7 && status.stage7?.available}
          <CleanupAudioArrivals
            {api}
            {library}
            {status}
            stage={stage7}
            pieces={['report']}
            onStatus={(next) => (status = next)}
          />
        {/if}
      {:else if key === 'a_safe'}
        <div data-testid="audio-safe">
          <StepBlock>
            <p>
              The library is made of links to the files in your download folder: one file on the
              disk, two names. The cleanup only adds and renames folders and links in the library.
              It never edits, moves or deletes a download file.
            </p>
            <p class="ab-p">
              While a run changes folders, the reader’s audiobooks are on hold until it finishes, so
              a book is never played from a folder that is moving.
            </p>
          </StepBlock>
          <StepBlock title="What the page tells you if something is wrong">
            <StepFile
              name="The audiobook folders are not as expected"
              lines={['shown in red at the top of this page; nothing runs until it is fixed']}
            />
            <StepFile
              name="The helper that makes the links is offline"
              lines={['shown on the step that needs it; that step waits']}
            />
            <StepFile
              name="The disk is busy with the book cleanup"
              lines={['shown on the daily run; audiobook work gives way and continues after']}
            />
            {#if allWell}
              <StepHint>None of these is showing now.</StepHint>
            {/if}
            {#if status.available && !status.roots.ok}
              <StepNote
                title="The audiobook folders are not as expected"
                text={plainWords(status.roots.problem)}
                testid="audio-roots"
              />
            {/if}
            {#if (status.stage6?.sidecar && !status.stage6.sidecar.online) || status.stage7?.sidecarReady === false}
              <StepNote
                title="The helper that makes the links is offline"
                text="Nothing is added or changed until it is back{status.stage6?.sidecar?.problem
                  ? `: ${plainWords(status.stage6.sidecar.problem)}`
                  : '.'}"
                testid="audio-sidecar-offline"
              />
            {/if}
            {#if diskBusy(status.lock)}
              <StepNote
                kind="held"
                title="The disk is busy with the book cleanup"
                text={diskWaitLine(status.lock)}
                testid="audio-disk"
              />
            {/if}
          </StepBlock>
        </div>
      {:else if key === 'snapshot'}
        <div data-testid="audio-stage-0">
          {#if snapshotError}
            <StepNote
              title="The last snapshot failed"
              text={snapshotError}
              testid="audio-snapshot-error"
            />
          {/if}
          <StepBlock>
            <p>
              A copy of what Audiobookshelf knows: its libraries, how many books each has, and
              everyone’s listening progress. If Audiobookshelf ever loses its data, your progress
              can be read from here.
            </p>
            {#if latest}
              <div class="ab-p" data-testid="audio-snapshot-summary">
                <StepStats items={snapshotStats} />
              </div>
            {:else}
              <p class="ab-p" data-testid="audio-snapshot-when"><b>No snapshot yet.</b></p>
            {/if}
            <StepHint>
              One snapshot covers every audiobook library, so the Japanese and the English page show
              the same one.
            </StepHint>
          </StepBlock>

          <StepTool title="Take a snapshot" what="Reads Audiobookshelf now. Changes nothing there.">
            <p slot="more" data-testid="audio-snapshot-needs">
              {#if !status.stage0.absUrlSet || !status.stage0.keySet}
                Fill in Audiobookshelf’s address and API key first.
                <a class="c-link" href="{pagePath}/cleanup?tab=settings#cleanup-set-audiobooks"
                  >Open Settings</a
                >
              {/if}
            </p>
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              disabled={status.stage0.snapshotting ||
                !status.stage0.absUrlSet ||
                !status.stage0.keySet}
              on:click={takeSnapshot}
              data-testid="audio-snapshot-take"
            >
              {status.stage0.snapshotting ? 'Working…' : 'Take a snapshot'}
            </button>
          </StepTool>

          {#if snapshot}
            <StepBlock title="Listening progress" testid="audio-progress">
              <StepListView
                total={snapshot.progress.length}
                offset={progressAt}
                pageSize={PROGRESS_PAGE}
                emptyText="Nobody had started a book when the snapshot was taken."
                testid="audio-progress-list"
                on:page={(e) => (progressAt = e.detail)}
              >
                {#each progressRows as row, i (progressAt + i)}
                  <StepBook
                    card
                    title={row.title ?? '(no title)'}
                    lines={[
                      `${row.user} · ${
                        row.isFinished
                          ? 'finished'
                          : `${row.progressPercent} % · at ${position(row.currentTime)} of ${position(row.duration)}`
                      }${row.lastUpdate ? ` · last listened ${formatWhen(row.lastUpdate)}` : ''}${
                        row.inAbs ? '' : ' · no longer in Audiobookshelf'
                      }`,
                      row.relPath ?? ''
                    ]}
                    audio={row.relPath && row.inAbs
                      ? { library, folder: `${library}/${row.relPath}` }
                      : null}
                  />
                {/each}
              </StepListView>
            </StepBlock>
          {/if}

          {#if latest}
            <StepBlock title="Downloads">
              <StepTool
                title="Listening progress (CSV)"
                what="The {n(latest.summary.progress)} rows of the list above, as a file."
              >
                <button
                  class="c-btn c-btn-secondary c-btn-sm"
                  on:click={() => download('csv')}
                  data-testid="audio-snapshot-csv">Download</button
                >
              </StepTool>
              <StepTool
                title="The whole snapshot (JSON)"
                what="Everything the snapshot holds: libraries, settings, users, progress."
              >
                <button
                  class="c-btn c-btn-secondary c-btn-sm"
                  on:click={() => download('json')}
                  data-testid="audio-snapshot-json">Download</button
                >
              </StepTool>
            </StepBlock>
          {/if}
        </div>
      {:else if key === 'built' && stage6}
        <div data-testid="audio-stage-6">
          {#if stage6.pauseReason}
            <StepNote text={plainWords(L(stage6.pauseDetail ?? stage6.pauseReason))} />
          {/if}
          {#if !finished && stage6.mode === 'analyse' && p6?.phase === 'planned' && s6?.onRefusals?.length}
            <StepNote
              kind="held"
              title="Can’t build yet"
              text={plainWords(L(s6.onRefusals.join('; ')))}
              testid="audio-build-refusals"
            />
          {/if}

          <StepBlock>
            <p>
              {#if finished}
                Before the daily run existed, the whole library was rebuilt once from your
                downloads: new folders by author and series, every file a link to its download. It
                was checked, then switched to. This is its record.
              {:else}
                The whole library is rebuilt once from your downloads: new folders by author and
                series, every file a link to its download. It is built next to the library in use,
                checked, and then switched to.
              {/if}
            </p>
            {#if p6?.counts}
              <div class="ab-p">
                <StepStats
                  items={[
                    { n: n(p6.counts.books.main), label: finished ? 'books built' : 'books' },
                    ...(english || !p6.counts.books.ai
                      ? []
                      : [
                          {
                            n: n(p6.counts.books.ai),
                            label: 'AI-read books, in their own library'
                          }
                        ]),
                    {
                      n: n(p6.counts.links + p6.counts.pdfLinks),
                      label: finished ? 'links made' : 'links'
                    },
                    ...(p6.check
                      ? [
                          {
                            n: p6.check.passed ? '✓' : '✗',
                            label: p6.check.passed
                              ? `the check passed: ${n(p6.build.done)} of ${n(p6.build.total)} steps done`
                              : 'the check did not pass: every number below says what differs'
                          }
                        ]
                      : [])
                  ]}
                />
              </div>
            {/if}
            {#if !finished && views[6].summary}
              <p class="ab-p" data-testid="audio-summary-6"><b>{views[6].summary}</b></p>
            {/if}
          </StepBlock>

          {#if !finished && stage6.mode !== 'off'}
            {#if !views[6].done}
              <StepWork
                bars={views[6].bars}
                text={!stage6.pauseReason ? (views[6].waiting ?? '') : ''}
                testid="audio-progress-6"
              />
            {:else if s6?.waiting && !stage6.pauseReason}
              <StepHint>{L(s6.waiting)}</StepHint>
            {/if}
          {/if}

          {#if !finished && sample.length}
            <StepBlock title="Its lists">
              <StepList
                name="Random books of the plan"
                count={sample.length}
                sub="{n(
                  sample.length
                )} entries · each book’s folder, its details, and where its first files come from"
                testid="audio-build-sample"
              >
                {#each sample as b (b.id)}
                  <StepBook
                    card
                    title={b.title}
                    lines={[
                      bookLine(b),
                      metadataLine(b.metadata),
                      ...b.files.slice(0, 5).map((f) => `${f.from} → ${f.to}`)
                    ]}
                  />
                {/each}
              </StepList>
            </StepBlock>
          {/if}

          {#if finished}
            <StepBlock title="Still useful">
              {#if status.switch?.available}
                <CleanupAudioSwitch
                  {api}
                  {library}
                  sw={status.switch}
                  onStatus={(next) => (status = next)}
                />
              {/if}
              {#if p6}
                <div data-testid="audio-build-downloads">
                  <StepTool
                    title="The move list (CSV)"
                    what="Where every file of the old library went."
                  >
                    <button
                      class="c-btn c-btn-secondary c-btn-sm"
                      on:click={() => downloadBuild('moves.csv')}>Download</button
                    >
                  </StepTool>
                  <StepTool
                    title="The build plan (CSV)"
                    what="Every folder and link the build made."
                  >
                    <button
                      class="c-btn c-btn-secondary c-btn-sm"
                      on:click={() => downloadBuild('plan.csv')}>Download</button
                    >
                  </StepTool>
                </div>
              {/if}
              {#if sample.length}
                <StepMore count={1}>
                  <StepList
                    name="Random books of the plan"
                    count={sample.length}
                    sub="{n(
                      sample.length
                    )} entries · each book’s folder, its details, and where its first files come from"
                    testid="audio-build-sample"
                  >
                    {#each sample as b (b.id)}
                      <StepBook
                        card
                        title={b.title}
                        lines={[
                          bookLine(b),
                          metadataLine(b.metadata),
                          ...b.files.slice(0, 5).map((f) => `${f.from} → ${f.to}`)
                        ]}
                        audio={{ library, folder: b.folder }}
                      />
                    {/each}
                  </StepList>
                </StepMore>
              {/if}
            </StepBlock>
          {:else}
            {#if status.switch?.available && (p6?.phase === 'done' || (status.switch.state ?? 'none') !== 'none')}
              <StepBlock title="The switch to the new library">
                <CleanupAudioSwitch
                  {api}
                  {library}
                  sw={status.switch}
                  onStatus={(next) => (status = next)}
                />
              </StepBlock>
            {/if}

            <StepBlock title="Its switch">
              <StepSwitch
                label="Building the library"
                value={stage6.mode}
                testid="audio-stage-6"
                options={[
                  { value: 'off', label: 'Off', what: 'Builds nothing.' },
                  {
                    value: 'analyse',
                    label: 'Preview',
                    what: 'Plans the library’s folders and checks every download file it would link. Writes nothing.'
                  },
                  {
                    value: 'on',
                    label: 'On',
                    what: 'Builds the new library next to the one in use: new folders and links to your download files. Nothing else is changed; switching to it is a separate step.'
                  }
                ]}
                on:pick={(e) => pickMode('built', e.detail)}
              />
            </StepBlock>

            {#if stage6.mode !== 'off'}
              <StepBlock title="Run it again">
                <StepTool
                  title="Plan again"
                  what="Plans the library again from the steps before it."
                >
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    disabled={analysing[6] || stage6.state === 'analysing'}
                    on:click={() => stage6 && analyseAgain(stage6)}
                    data-testid="audio-analyse-again-6"
                    >{analysing[6] || stage6.state === 'analysing'
                      ? 'Working…'
                      : 'Plan again'}</button
                  >
                </StepTool>
                {#if p6?.phase === 'done' && stage6.mode !== 'on'}
                  <StepTool
                    title="Check again"
                    what="Compares the library on the disk with the build plan once more."
                  >
                    <button
                      class="c-btn c-btn-secondary c-btn-sm"
                      on:click={checkAgain}
                      data-testid="audio-build-check-again">Check again</button
                    >
                  </StepTool>
                {/if}
              </StepBlock>
            {/if}

            {#if p6}
              <StepBlock title="Downloads">
                <div data-testid="audio-build-downloads">
                  <StepTool
                    title="The move list (CSV)"
                    what="Where every file of the old library goes."
                  >
                    <button
                      class="c-btn c-btn-secondary c-btn-sm"
                      on:click={() => downloadBuild('moves.csv')}>Download</button
                    >
                  </StepTool>
                  <StepTool title="The build plan (CSV)" what="Every folder and link of the plan.">
                    <button
                      class="c-btn c-btn-secondary c-btn-sm"
                      on:click={() => downloadBuild('plan.csv')}>Download</button
                    >
                  </StepTool>
                </div>
              </StepBlock>
            {/if}
          {/if}

          <StepTech
            lines={plainNumbers('built')}
            label="Every number of this record"
            testid="audio-details-6"
          />
        </div>
      {:else if key === 'built'}
        <StepHint>This library has no build of its own.</StepHint>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .ab-h {
    margin: 22px 0 10px;
    font-size: 17px;
    font-weight: 700;
  }
  .ab-p {
    margin-top: 10px;
  }
  .ab-set {
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 12px;
    font-size: 14px;
  }
</style>
