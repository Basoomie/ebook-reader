<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The audiobook cleanup's steps, one at a time. `only` names the piece shown: a step of the
   * daily run (a1, a_arch, a2, a3, a4, a5, a8, a_sort, a_add, a_chg, a_abs), the run's switch
   * (`switch`), lists of the last run (`lists`), or a record under "Safety and history" (a_safe,
   * snapshot, aruns, built). With `only` null every piece is shown, one under the other. Every
   * piece is built from the step blocks (components/cleanup/step). Asks the server again every
   * few seconds while open.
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
    diskLine,
    identityLines,
    snapshotLine
  } from '$lib/cleanup/audio-text';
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
    siteLine
  } from '$lib/cleanup/audio-online-text';
  import { n, type ProgressBar } from '$lib/cleanup/cleanup-text';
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
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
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
  /** With `only` "lists": the lists of the last run to show. */
  export let lists: string[] = [];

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
    switch: 'Adding new audiobooks',
    a_safe: 'Your downloads are never changed',
    snapshot: 'Audiobookshelf snapshot',
    aruns: 'Daily runs',
    built: 'How this library was built'
  };
  const titleOf = (key: string) => TITLES[key] ?? AUDIO_STEP[key]?.n ?? key;
  const MODE_WORD: Record<string, string> = { off: 'Off', analyse: 'Preview', on: 'On' };
  /** The lists of the last run by the names the page gives them. */
  const ARRIVAL_NAMES: Record<string, string> = {
    new: 'New books of this run',
    identical: 'Already in the library: the same file',
    duplicate: 'Already in the library: a proven copy',
    better: 'Better copies of a book in the library',
    held: 'Held: the start or the end doesn’t play',
    waiting: 'Waiting: still downloading',
    removed: 'Removed from the library by hand: never added again',
    review: 'New audiobooks to look at',
    reviewed: 'Your choices'
  };

  interface ListDef {
    kind: 'files' | 'books' | 'dups' | 'online' | 'meta' | 'arrivals';
    id: string;
    name: string;
    sub?: string;
    filters?: { id: string; label: string }[];
  }
  /** Each step's lists (the ones that wait on you are under "Waiting on you"). */
  $: STEP_LISTS = {
    a1: [
      { kind: 'files', id: 'torrent_only', name: 'Download files not in the library' },
      { kind: 'files', id: 'torrent_copy', name: 'Download files that are copies of each other' },
      { kind: 'files', id: 'library_only', name: 'Library files with no download file' },
      { kind: 'files', id: 'ai', name: 'Library files from the AI folder' },
      { kind: 'files', id: 'archive_torrents', name: 'Archives in the downloads' },
      { kind: 'files', id: 'size_only', name: 'Same size, other contents' },
      { kind: 'files', id: 'unhashed', name: 'Could not be compared' },
      { kind: 'files', id: 'linked', name: 'Already links to a download file' }
    ],
    a_arch: [{ kind: 'arrivals', id: 'archives', name: 'Archives' }],
    a2: [
      { kind: 'files', id: 'damaged', name: 'Files that won’t play at the start or the end' },
      { kind: 'files', id: 'unreadable', name: 'Files that can’t be read' },
      { kind: 'files', id: 'ext_mismatch', name: 'Files named as another format' },
      { kind: 'files', id: 'no_chapters', name: 'Files without chapters' },
      { kind: 'files', id: 'no_cover', name: 'Files without a cover' },
      { kind: 'files', id: 'mojibake', name: 'Garbled Japanese names' },
      { kind: 'files', id: 'raw_names', name: 'Names that are not UTF-8' },
      { kind: 'books', id: 'parts', name: 'Books in parts' },
      { kind: 'books', id: 'likely_copies', name: 'Folders that look like full copies' },
      { kind: 'books', id: 'unclear', name: 'Folders that are unclear' },
      { kind: 'books', id: 'decoded', name: 'Books with garbled names' }
    ],
    a3: [
      { kind: 'dups', id: 'auto', name: 'Proven the same: one copy is enough' },
      { kind: 'dups', id: 'unsure', name: 'Not sure it is the same recording' },
      { kind: 'dups', id: 'damaged', name: 'Groups with a damaged copy' },
      { kind: 'dups', id: 'different', name: 'Same name, different recordings' },
      { kind: 'dups', id: 'excluded', name: 'Left out: written by the reader' },
      { kind: 'dups', id: 'gate', name: 'Checked on the labeled pairs' }
    ],
    a4: [
      {
        kind: 'online',
        id: 'review',
        name: 'Uncertain matches',
        sub: 'The best match found, and why it isn’t certain. Nothing here waits for you: the next step treats them as not confirmed.',
        filters: Object.entries(REASON_LABELS).map(([id, label]) => ({ id: `review:${id}`, label }))
      },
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
      { kind: 'online', id: 'unknown', name: 'Not found' },
      {
        kind: 'online',
        id: 'none_expected',
        name: 'No store record expected: AI books, radio clips'
      },
      { kind: 'online', id: 'error', name: 'Lookups that failed' },
      { kind: 'online', id: 'gate', name: 'Checked on the labeled books' }
    ],
    a5: [
      {
        kind: 'meta',
        id: 'flagged',
        name: 'Unconfirmed fields',
        sub: 'Nothing here waits for you: an unconfirmed field already has its best guess.'
      },
      { kind: 'meta', id: 'no_record', name: 'No store record' },
      { kind: 'meta', id: 'ai', name: 'AI audiobooks and radio clips' },
      {
        kind: 'meta',
        id: 'labeled',
        name: 'Labeled books',
        filters: [{ id: 'gate', label: 'differ from the label' }]
      },
      { kind: 'meta', id: 'field:authors:both_models', name: 'Authors decided by both models' },
      { kind: 'meta', id: 'field:series:both_models', name: 'Series decided by both models' },
      { kind: 'meta', id: 'field:record:both_models', name: 'Store record chosen by both models' },
      { kind: 'meta', id: 'all', name: 'Every recording' }
    ],
    a_sort: [
      { kind: 'arrivals', id: 'reviewed', name: ARRIVAL_NAMES.reviewed },
      { kind: 'arrivals', id: 'identical', name: ARRIVAL_NAMES.identical },
      { kind: 'arrivals', id: 'duplicate', name: ARRIVAL_NAMES.duplicate },
      { kind: 'arrivals', id: 'better', name: ARRIVAL_NAMES.better },
      { kind: 'arrivals', id: 'removed', name: ARRIVAL_NAMES.removed },
      { kind: 'arrivals', id: 'waiting', name: ARRIVAL_NAMES.waiting },
      { kind: 'arrivals', id: 'held', name: ARRIVAL_NAMES.held }
    ],
    a_add: [
      { kind: 'arrivals', id: 'new', name: ARRIVAL_NAMES.new },
      { kind: 'arrivals', id: 'plan', name: 'The plan: each new book’s folder' }
    ],
    a_chg: [
      { kind: 'arrivals', id: 'library_changes', name: 'Changes of this run' },
      { kind: 'arrivals', id: 'library_kept', name: 'Kept as built' },
      {
        kind: 'arrivals',
        id: 'library_reader',
        name: 'Files the reader wrote',
        sub: 'Each keeps its original name under the downloads.'
      },
      { kind: 'arrivals', id: 'library_links', name: 'Reader links moved' }
    ]
  } as Record<string, ListDef[]>;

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

  const rowOf = (key: string): AudioStageRow | null => rows[key] ?? null;
  $: rows = Object.fromEntries(
    Object.entries(STAGE_STEP)
      .filter(([k]) => Number(k) <= 5)
      .map(([k, key]) => [key, status?.stages.find((s) => s.stage === Number(k)) ?? null])
  ) as Record<string, AudioStageRow | null>;
  $: viewOf = (key: string) => views[rows[key]?.stage ?? 0] ?? EMPTY_VIEW;
  $: held = status ? audioHeld(status) : {};
  /** The step the daily run is on now ('' when none runs). */
  $: runRow = (() => {
    if (!status?.stage7?.available || !status.stage7.running || !run7) return '';
    const stages = audioStagesOf(!!status.stage8?.available);
    const at = audioPosition(stages, run7.phase, activeStage ?? 0);
    return stages[at.stage]?.steps[at.row] ?? '';
  })();

  const cnt = (k: Record<string, number> | null | undefined, key: string) => k?.[key] ?? 0;
  /** The step's numbers about the whole library (or, for a step of the run, the last run). */
  $: statsOf = (key: string): { n: string; label: string }[] => {
    if (!status) return [];
    const r = status.stage7?.available ? (status.stage7.report ?? null) : null;
    const o = r?.outcomes ?? run7?.classify ?? null;
    switch (key) {
      case 'a1': {
        const k = status.stage1.counts;
        return k
          ? [
              { n: n(cnt(k, 'torrents.torrent_only')), label: 'download files not in the library' },
              { n: n(cnt(k, 'torrents.torrent_copy')), label: 'download files that are copies' }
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
              { n: n(cnt(k, 'torrents.parts')), label: 'books in parts' },
              { n: n(cnt(k, 'torrents.health.damaged')), label: 'files won’t play at an end' },
              { n: n(cnt(k, 'torrents.health.mp4_no_chapters')), label: 'files without chapters' },
              { n: n(cnt(k, 'torrents.health.no_cover')), label: 'files without a cover' }
            ]
          : [];
      }
      case 'a3':
        return p3
          ? [
              { n: n(p3.copies), label: 'copies compared' },
              { n: n(provenCopies(status.stage3?.counts)), label: 'proven copies' },
              { n: n(cnt(status.stage3?.counts, 'review')), label: 'not proven: every copy stays' }
            ]
          : [];
      case 'a4': {
        const k = s4?.counts;
        return k
          ? [
              { n: n(cnt(k, 'auto')), label: 'matched' },
              { n: n(cnt(k, 'review')), label: 'uncertain' },
              { n: n(cnt(k, 'unknown')), label: 'not found' }
            ]
          : [];
      }
      case 'a5':
        return p5 ? [{ n: n(p5.units), label: 'recordings decided' }] : [];
      case 'a_arch':
        return run7?.archives
          ? [
              { n: n(run7.archives.total), label: 'archives known' },
              { n: n(run7.archives.thisRun), label: 'files unpacked in the last run' }
            ]
          : [];
      case 'a_sort':
        return o
          ? [
              { n: n(cnt(o, 'new')), label: 'new' },
              { n: n(cnt(o, 'identical') + cnt(o, 'duplicate')), label: 'already in the library' },
              { n: n(cnt(o, 'better')), label: 'better copies' },
              { n: n(cnt(o, 'held')), label: 'held' }
            ]
          : [];
      case 'a_add':
        return r
          ? [
              r.mode === 'on'
                ? { n: n(r.added), label: 'added in the last run' }
                : { n: n(r.planned), label: 'would be added (Preview)' }
            ]
          : [];
      case 'a_abs': {
        const a = run7?.abs;
        return a && run7?.mode === 'on' && a.before !== null && a.after !== null
          ? [
              { n: n(a.before), label: 'items before the run' },
              { n: n(a.after), label: 'items after it' },
              { n: n(a.found), label: 'new books it shows' },
              { n: n(a.missing), label: 'new books it does not show' }
            ]
          : [];
      }
      case 'a_chg': {
        const ch = r?.changes;
        return ch
          ? [
              { n: n(ch.ledger), label: 'books in the library' },
              { n: n(ch.candidates), label: 'differ from their details now' },
              {
                n: n(ch.counts.changes),
                label: ch.mode === 'on' ? 'changes made' : 'changes listed (Preview)'
              }
            ]
          : [];
      }
      default:
        return [];
    }
  };

  /** The step's check on the labeled books, in the card's own words. */
  $: checkOf = (key: string): { ok: boolean; text: string } | null => {
    const gate = key === 'a3' ? p3?.gate : key === 'a4' ? p4?.gate : key === 'a5' ? p5?.gate : null;
    const text = views[rows[key]?.stage ?? 0]?.gate;
    if (!gate || !text) return null;
    return { ok: !gate.error && gate.passed, text: text.replace(/ [✓✗] /, ' ') };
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
      return [...v.lines, ...v.found, hint(row)].filter(Boolean);
    }
    switch (key) {
      case 'a_arch':
        return starting('Archives:');
      case 'a_sort':
        return starting('Recordings:', 'To look at');
      case 'a_add':
        return starting('Plan:');
      case 'a_abs':
        return [
          ...(run7 && run7.mode === 'on' ? [absLine(run7.abs)] : []),
          ...starting('Audiobookshelf reads')
        ];
      case 'a_chg':
        return [...changesLines(s7?.report?.changes).map(L), ...starting('Existing books whose')];
      case 'built':
        return stage6 ? [...views[6].lines, hint(stage6)].filter(Boolean) : [];
      default:
        return [];
    }
  };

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
    // On builds japanese-new on the NAS: it asks first.
    if (
      mode === 'on' &&
      !(await confirmDestructive(libraryCopy(buildOnCopy(L(stage6Summary(s6))), library)))
    )
      return;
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
    const detail =
      stage.stage === 5
        ? 'Every recording is decided again from the answers already given; only questions without an answer are asked (a few cents at most).'
        : 'The stage starts over and can take as long as its first run.';
    if (!(await confirmDestructive(analyseAgainCopy(stage.name, detail)))) return;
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
    actionError = '';
    try {
      await api.resumeSite(site);
      await refresh();
    } catch (err) {
      actionError = describe(err);
    }
  }

  async function retrySite(site: string) {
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
  <p class="c-rule-text text-sm text-c-muted">Loading…</p>
{:else}
  <div class="flex flex-col gap-4" data-testid="audio-status">
    {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
    {#if actionError}<p class="c-notice font-bold" role="alert">{actionError}</p>{/if}

    {#each keys as key (key)}
      {#if !only}<h3 class="mt-4 font-mincho text-lg font-bold">{titleOf(key)}</h3>{/if}

      {#if rowOf(key)}
        <!-- A step with a switch of its own (the server's stages 1-5). -->
        <div class="flex flex-col gap-4" data-testid="audio-stage-{rowOf(key)?.stage}">
          {#if rowOf(key)?.pauseReason}
            <StepNote text={rowOf(key)?.pauseDetail ?? rowOf(key)?.pauseReason ?? ''} />
          {/if}
          {#if key === 'a4' && s4 && rowOf(key)?.mode !== 'off'}
            {#if s4.fetcher && !s4.fetcher.online}
              <p class="c-notice text-sm" role="alert" data-testid="audio-fetcher-offline">
                The program that asks the stores is not running: nothing is asked until it is back.
              </p>
            {/if}
            {#each s4.sites.filter((x) => x.pausedReason) as site (site.site)}
              <StepNote text={siteLine(site)} testid="audio-site-problem-{site.site}">
                <button class="c-btn c-btn-primary c-btn-sm" on:click={() => resumeSite(site.site)}
                  >Resume</button
                >
              </StepNote>
            {/each}
          {/if}
          {#if held[key]}
            <StepNote
              kind="held"
              text="Its check on the labeled {key === 'a3'
                ? 'pairs'
                : 'books'} does not pass, so the daily run stops at this step. Nothing to press here: it goes on when the check passes."
            />
          {/if}

          {#if rowOf(key)?.mode !== 'off' && !viewOf(key).done && (viewOf(key).bars.length || (!rowOf(key)?.pauseReason && viewOf(key).waiting))}
            <StepBlock title="Where it stands">
              {#each viewOf(key).bars as bar (bar.label)}
                <div class="flex flex-col gap-1" data-testid="audio-progress-{rowOf(key)?.stage}">
                  <div class="flex flex-wrap justify-between gap-x-4 text-sm">
                    <span>{bar.label}</span>
                    <span>{Math.floor(bar.fraction * 100)} %{bar.eta ? ` · ${bar.eta}` : ''}</span>
                  </div>
                  <div
                    class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
                    role="progressbar"
                    aria-label={bar.label}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.floor(bar.fraction * 100)}
                  >
                    <div class="h-full bg-c-fill" style="width: {bar.fraction * 100}%" />
                  </div>
                </div>
              {/each}
              {#if !rowOf(key)?.pauseReason && viewOf(key).waiting}
                <p class="text-sm text-c-muted" data-testid="audio-waiting-{rowOf(key)?.stage}">
                  {viewOf(key).waiting}
                </p>
              {/if}
            </StepBlock>
          {/if}

          {#if statsOf(key).length}
            <StepBlock title="The whole library">
              <StepStats items={statsOf(key)} />
            </StepBlock>
          {/if}

          {#if key === 'a5' && s5 && rowOf(key)?.mode !== 'off'}
            <StepBlock title="What it costs">
              <p class="text-sm" data-testid="audio-spend">{spendLine(s5)}</p>
            </StepBlock>
          {/if}

          {#if key === 'a3' && openDups(status, dupsOpen) > 0}
            <StepBlock title="Waiting on you">
              <StepList
                name={AUDIO_NEEDS.a3.title}
                count={openDups(status, dupsOpen)}
                need={AUDIO_NEEDS.a3.until}
                sub="Two recordings look like the same book but could not be proven identical. A choice you made can be changed here."
                testid="audio-dups-review"
                on:close={() => void loadCounts()}
              >
                <CleanupAudioDups {api} analysis={analysis3} only="review" />
              </StepList>
            </StepBlock>
          {/if}

          <StepBlock title="Its lists">
            {#each STEP_LISTS[key] ?? [] as l (l.kind + l.id)}
              <StepList
                name={l.name}
                count={totals[`${l.kind}:${l.id}`] ?? null}
                sub={l.sub ?? ''}
                testid="audio-list-{l.kind}-{l.id}"
              >
                {#if l.kind === 'files' || l.kind === 'books'}
                  <CleanupAudioFiles
                    {api}
                    kind={l.kind}
                    list={l.id}
                    analysis={lastAnalyses ?? ''}
                  />
                {:else if l.kind === 'dups'}
                  <CleanupAudioDups {api} analysis={analysis3} only={l.id} />
                {:else if l.kind === 'online'}
                  <CleanupAudioOnline
                    {api}
                    analysis={analysis4}
                    only={l.id}
                    filters={l.filters ?? []}
                  />
                {:else}
                  <CleanupAudioMeta
                    {api}
                    analysis={analysis5}
                    only={l.id}
                    filters={l.filters ?? []}
                  />
                {/if}
              </StepList>
            {/each}
            {#if key === 'a4' && s4}
              <StepList
                name="The stores, one by one"
                count={s4.sites.length}
                sub="Each store the cleanup asks, how many answers it holds, and whether it is working."
                testid="audio-sites"
              >
                {#each s4.sites as site (site.site)}
                  <StepTool title={SITE_LABELS[site.site] ?? site.site}>
                    <p
                      slot="more"
                      class="text-sm text-c-muted"
                      data-testid="audio-site-{site.site}"
                    >
                      {siteLine(site)}
                    </p>
                    {#if site.pausedReason}
                      <button
                        class="c-btn c-btn-primary c-btn-sm"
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
            <p class="text-sm text-c-muted">
              There is no “On” here because this step never changes anything itself: it records what
              it finds, and “{AUDIO_STEP.a_add.n}” acts on it.
            </p>
          </StepBlock>

          {#if rowOf(key)?.mode !== 'off'}
            <StepBlock title="Run it again">
              <StepTool
                title={AUDIO_STEP[key].again?.[0] ?? 'Run again'}
                what="{AUDIO_STEP[key].again?.[1] ??
                  ''} New audiobooks never need this: the daily run does it for them."
              >
                <button
                  class="c-btn c-btn-secondary c-btn-sm"
                  disabled={analysing[rowOf(key)?.stage ?? 0] || rowOf(key)?.state === 'analysing'}
                  title={rowOf(key)?.state === 'analysing'
                    ? 'The step is working; switch it Off first to start over'
                    : null}
                  on:click={() => againOf(key)}
                  data-testid="audio-analyse-again-{rowOf(key)?.stage}"
                  >{analysing[rowOf(key)?.stage ?? 0] ? 'Starting…' : 'Run again'}</button
                >
              </StepTool>
            </StepBlock>
          {/if}

          <details class="text-sm" data-testid="audio-details-{rowOf(key)?.stage}">
            <summary class="cursor-pointer"
              >Every number of this step ({n(
                numbersOf(key).length + (viewOf(key).summary ? 1 : 0)
              )})</summary
            >
            {#if viewOf(key).summary}
              <p class="mt-1" data-testid="audio-summary-{rowOf(key)?.stage}">
                {viewOf(key).summary}
              </p>
            {/if}
            {#each numbersOf(key) as line}
              <p class="mt-1" data-testid="audio-found-{rowOf(key)?.stage}">{line}</p>
            {/each}
            {#if key === 'a3' && p3?.gate}
              <div class="mt-2 flex flex-col gap-1" data-testid="audio-gate">
                {#each gateLines(p3.gate) as line}<p>{line}</p>{/each}
                {#each p3.gate.misses.slice(0, 10) as m (m.n)}
                  <p class="font-bold">{missLine(m)}</p>
                {/each}
                {#if p3.gate.misses.length > 10}
                  <p class="text-c-muted">
                    And {n(p3.gate.misses.length - 10)} more (the list “Checked on the labeled pairs”).
                  </p>
                {/if}
              </div>
            {/if}
            {#if key === 'a4' && p4?.gate}
              <div class="mt-2 flex flex-col gap-1" data-testid="audio-online-gate-card">
                {#each onlineGateLines(p4.gate) as line}<p>{line}</p>{/each}
                {#each p4.gate.misses.slice(0, 10) as m (m.id)}
                  <p class="font-bold">{onlineMissLine(m)}</p>
                {/each}
              </div>
            {/if}
            {#if key === 'a5' && p5?.gate}
              <div class="mt-2 flex flex-col gap-1" data-testid="audio-meta-gate-card">
                {#each metaGateLines(p5.gate) as line}<p>{L(line)}</p>{/each}
                {#each p5.gate.misses.slice(0, 10) as m (`${m.id}:${m.field}`)}
                  <p class="font-bold">{metaMissLine(m)}</p>
                {/each}
              </div>
            {/if}
          </details>
        </div>
      {:else if key === 'a8'}
        {#if stage8 && status.stage8?.available}
          <CleanupAudioEbooks
            {api}
            {status}
            stage={stage8}
            pass={pass8}
            onStatus={(next) => (status = next)}
          />
        {:else}
          <p class="text-sm text-c-muted">This library has no such step.</p>
        {/if}
      {:else if key === 'a_arch' || key === 'a_sort' || key === 'a_add' || key === 'a_abs' || key === 'a_chg'}
        <!-- A step of the daily run without a switch of its own. -->
        <div class="flex flex-col gap-4" data-testid="audio-step-{key}">
          {#if stage7 && status.stage7?.available && runRow === key}
            <CleanupAudioArrivals
              {api}
              {library}
              {status}
              stage={stage7}
              stageBars={stage7Bars}
              pieces={['stands']}
              onStatus={(next) => (status = next)}
            />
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
                sub="Each of these is something the run could not decide by itself."
                testid="audio-arrivals-review"
                on:close={() => void refresh()}
              >
                <CleanupAudioArrivalsLists {api} run={analysis7} only="review" />
              </StepList>
            </StepBlock>
          {/if}
          {#if key === 'a_chg' && (totals['arrivals:library_review'] ?? 0) > 0}
            <StepBlock title="Waiting on you">
              <StepList
                name={AUDIO_NEEDS.a_chg.title}
                count={totals['arrivals:library_review'] ?? 0}
                need={AUDIO_NEEDS.a_chg.until}
                sub="A value you edited in Audiobookshelf differs from what the cleanup decides now. Your choice is used by the next run."
                testid="audio-library-review"
                on:close={() => void loadCounts()}
              >
                <CleanupAudioArrivalsLists {api} run={analysis7} only="library_review" />
              </StepList>
            </StepBlock>
          {/if}

          {#if (STEP_LISTS[key] ?? []).length}
            <StepBlock title="Its lists">
              {#each STEP_LISTS[key] ?? [] as l (l.kind + l.id)}
                <StepList
                  name={l.name}
                  count={totals[`${l.kind}:${l.id}`] ?? null}
                  sub={l.sub ?? ''}
                  testid="audio-list-{l.kind}-{l.id}"
                  on:close={() => void loadCounts()}
                >
                  <CleanupAudioArrivalsLists {api} run={analysis7} only={l.id} />
                </StepList>
              {/each}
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

          {#if key === 'a_chg' && status.stage7?.available && status.stage7.libraryChanges}
            <StepBlock title="Its switch">
              <p class="text-sm" data-testid="audio-library-changes-mode">
                <b>{MODE_WORD[status.stage7.libraryChanges]}</b> · “Changes to books already in the{english
                  ? ' English'
                  : ''} library” is a setting.
                <a class="c-link" href="{pagePath}/cleanup?tab=settings#cleanup-set-audiobooks"
                  >Open Settings</a
                >
              </p>
            </StepBlock>
          {/if}

          {#if numbersOf(key).length}
            <details class="text-sm">
              <summary class="cursor-pointer"
                >Every number of this step ({n(numbersOf(key).length)})</summary
              >
              {#each numbersOf(key) as line}<p class="mt-1 break-words">{line}</p>{/each}
            </details>
          {:else if !(STEP_LISTS[key] ?? []).length}
            <p class="text-sm text-c-muted">
              This step has no list and no switch of its own: it is part of the daily run.
            </p>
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
        {/if}
      {:else if key === 'lists'}
        {#each lists as id (id)}
          <StepBlock title={ARRIVAL_NAMES[id] ?? id}>
            <CleanupAudioArrivalsLists {api} run={analysis7} only={id} />
          </StepBlock>
        {/each}
      {:else if key === 'aruns'}
        <CleanupAudioArrivalsLists {api} run={analysis7} only="runs" />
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
        <div class="flex flex-col gap-4" data-testid="audio-safe">
          <p class="max-w-prose text-sm">
            The library is made of links to your download files. A run only adds folders and links;
            it never changes, moves or deletes a download. While it changes folders, the reader’s
            audiobooks are on hold.
          </p>
          {#if status.available && !status.roots.ok}
            <p class="c-notice text-sm" role="alert" data-testid="audio-roots">
              {status.roots.problem}
            </p>
          {/if}
          {#if (status.stage6?.sidecar && !status.stage6.sidecar.online) || status.stage7?.sidecarReady === false}
            <p class="c-notice text-sm" role="alert" data-testid="audio-sidecar-offline">
              The helper that makes the folders and links is not running{status.stage6?.sidecar
                ?.problem
                ? `: ${status.stage6.sidecar.problem}`
                : ''}. Nothing is added or changed until it is back.
            </p>
          {/if}
          {#if diskBusy(status.lock)}
            <p class="text-sm" data-testid="audio-disk">{diskLine(status.lock)}</p>
          {/if}
        </div>
      {:else if key === 'snapshot'}
        <div class="flex flex-col gap-4" data-testid="audio-stage-0">
          {#if snapshotError}
            <p class="c-notice text-sm" role="alert" data-testid="audio-snapshot-error">
              The last snapshot failed: {snapshotError}
            </p>
          {/if}
          <StepBlock title="Where it stands">
            <p class="font-bold" data-testid="audio-snapshot-when">
              {latest ? `Taken ${formatWhen(latest.summary.takenAt)}.` : 'No snapshot yet.'}
            </p>
            {#if latest}
              <p class="text-sm" data-testid="audio-snapshot-summary">
                {snapshotLine(latest.summary)}
              </p>
            {/if}
          </StepBlock>

          {#if snapshot && snapshot.progress.length}
            <StepBlock title="Its lists">
              <StepList
                name="Listening progress"
                count={snapshot.progress.length}
                sub="Everyone’s listening progress as Audiobookshelf held it when the snapshot was taken."
                testid="audio-progress"
              >
                <ul class="flex flex-col text-sm" data-testid="audio-progress-list">
                  {#each snapshot.progress as row, i (i)}
                    <li
                      class="flex flex-col gap-0.5 border-b py-2"
                      style="border-color: var(--c-line)"
                    >
                      <span class="font-medium">
                        {row.title ?? '(no title)'}
                        {#if !row.inAbs}<span class="text-c-muted">
                            · no longer in Audiobookshelf</span
                          >{/if}
                      </span>
                      <span class="text-c-muted">
                        {row.user} ·
                        {row.isFinished
                          ? 'Finished'
                          : `${row.progressPercent} % · at ${position(row.currentTime)} of ${position(row.duration)}`}
                        {#if row.lastUpdate}
                          · {formatWhen(row.lastUpdate)}{/if}
                      </span>
                      {#if row.relPath}<span class="break-all text-c-muted">{row.relPath}</span
                        >{/if}
                    </li>
                  {/each}
                </ul>
              </StepList>
            </StepBlock>
          {/if}

          {#if latest}
            <StepBlock title="Downloads">
              <StepTool
                title="Listening progress (CSV)"
                what="One row per book someone has started."
              >
                <button
                  class="c-btn c-btn-secondary c-btn-sm"
                  on:click={() => download('csv')}
                  data-testid="audio-snapshot-csv">Download</button
                >
              </StepTool>
              <StepTool
                title="Everything (JSON)"
                what="The libraries, their counts, the users and all listening progress."
              >
                <button
                  class="c-btn c-btn-secondary c-btn-sm"
                  on:click={() => download('json')}
                  data-testid="audio-snapshot-json">Download</button
                >
              </StepTool>
            </StepBlock>
          {/if}

          <StepBlock title="Take a new one">
            <StepTool
              title="Take a snapshot"
              what="Reads Audiobookshelf’s libraries, counts and listening progress. Nothing in Audiobookshelf is changed."
            >
              <p slot="more" class="text-sm text-c-muted" data-testid="audio-snapshot-needs">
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
                {status.stage0.snapshotting ? 'Taking a snapshot…' : 'Take a snapshot'}
              </button>
            </StepTool>
          </StepBlock>
        </div>
      {:else if key === 'built' && stage6}
        <div class="flex flex-col gap-4" data-testid="audio-stage-6">
          {#if stage6.pauseReason}
            <StepNote text={L(stage6.pauseDetail ?? stage6.pauseReason)} />
          {/if}
          {#if stage6.mode === 'analyse' && p6?.phase === 'planned' && s6?.onRefusals?.length}
            <p class="c-notice text-sm" data-testid="audio-build-refusals">
              <b>Can’t build yet:</b>
              {L(s6.onRefusals.join('; '))}
            </p>
          {/if}

          {#if stage6.mode !== 'off'}
            <StepBlock title="Where it stands">
              {#if !views[6].done}
                {#each views[6].bars as bar (bar.label)}
                  <div class="flex flex-col gap-1" data-testid="audio-progress-6">
                    <div class="flex flex-wrap justify-between gap-x-4 text-sm">
                      <span>{bar.label}</span>
                      <span>{Math.floor(bar.fraction * 100)} %{bar.eta ? ` · ${bar.eta}` : ''}</span
                      >
                    </div>
                    <div
                      class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
                      role="progressbar"
                      aria-label={bar.label}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.floor(bar.fraction * 100)}
                    >
                      <div class="h-full bg-c-fill" style="width: {bar.fraction * 100}%" />
                    </div>
                  </div>
                {/each}
                {#if !stage6.pauseReason && views[6].waiting}
                  <p class="text-sm text-c-muted" data-testid="audio-waiting-6">
                    {views[6].waiting}
                  </p>
                {/if}
              {/if}
              {#if views[6].summary}
                <p class="font-bold" data-testid="audio-summary-6">{views[6].summary}</p>
              {/if}
              {#if s6?.waiting && views[6].done && !stage6.pauseReason}
                <p class="text-sm text-c-muted" data-testid="audio-waiting-6-done">
                  {L(s6.waiting)}
                </p>
              {/if}
            </StepBlock>
          {/if}

          {#if p6?.counts}
            <StepBlock title="What was built">
              <StepStats
                items={[
                  { n: n(p6.counts.books.main), label: 'books' },
                  { n: n(p6.counts.books.ai), label: 'AI-read books' },
                  { n: n(p6.counts.links + p6.counts.pdfLinks), label: 'links made' }
                ]}
              />
            </StepBlock>
          {/if}

          {#if sample.length}
            <StepBlock title="Its lists">
              <StepList
                name="Random books of the plan"
                count={sample.length}
                sub="Each book’s folder, its details, and where its first files come from."
                testid="audio-build-sample"
              >
                {#each sample as b (b.id)}
                  <div
                    class="flex flex-col gap-0.5 border-b pb-2 text-sm"
                    style="border-color: var(--c-line)"
                  >
                    <span class="break-all font-medium">{bookLine(b)}</span>
                    <span class="break-all text-c-muted">{metadataLine(b.metadata)}</span>
                    {#each b.files.slice(0, 5) as f (f.to)}
                      <span class="break-all text-xs text-c-muted">{f.from} → {f.to}</span>
                    {/each}
                  </div>
                {/each}
              </StepList>
            </StepBlock>
          {/if}

          {#if p6?.check}
            <StepBlock title="Can it be trusted?">
              <div data-testid="audio-build-check">
                <StepCheck
                  ok={p6.check.passed}
                  text={p6.check.passed
                    ? `The check of the built library passed: ${n(p6.build.done)} of ${n(p6.build.total)} steps done.`
                    : 'The check of the built library did not pass. Every number below says what differs.'}
                />
              </div>
            </StepBlock>
          {/if}

          {#if status.switch?.available && (p6?.phase === 'done' || (status.switch.state ?? 'none') !== 'none')}
            <CleanupAudioSwitch
              {api}
              {library}
              sw={status.switch}
              onStatus={(next) => (status = next)}
            />
          {/if}

          {#if p6}
            <StepBlock title="Downloads">
              <div class="flex flex-col gap-2" data-testid="audio-build-downloads">
                <StepTool
                  title="The move list (CSV)"
                  what="Where every file of the old library went."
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
              <StepTool title="Plan again" what="Plans the library again from the steps before it.">
                <button
                  class="c-btn c-btn-secondary c-btn-sm"
                  disabled={analysing[6] || stage6.state === 'analysing'}
                  title={stage6.state === 'analysing'
                    ? 'The step is working; switch it Off first to start over'
                    : null}
                  on:click={() => stage6 && analyseAgain(stage6)}
                  data-testid="audio-analyse-again-6"
                  >{analysing[6] ? 'Starting…' : 'Plan again'}</button
                >
              </StepTool>
              {#if p6?.phase === 'done' && stage6.mode !== 'on'}
                <StepTool
                  title="Check again"
                  what="Checks the built library against the plan once more."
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

          <details class="text-sm" data-testid="audio-details-6">
            <summary class="cursor-pointer"
              >Every number of this record ({n(numbersOf('built').length)})</summary
            >
            {#each numbersOf('built') as line}<p class="mt-1 break-words">{line}</p>{/each}
            {#if p6?.check}
              <div class="mt-2 flex flex-col gap-1" data-testid="audio-build-check-card">
                {#each checkLines(p6) as line}<p>{L(line)}</p>{/each}
                {#each labelDiffLines(p6).slice(0, 20) as line}
                  <p class="text-c-muted">{line}</p>
                {/each}
              </div>
            {/if}
          </details>
        </div>
      {/if}
    {/each}
  </div>
{/if}
