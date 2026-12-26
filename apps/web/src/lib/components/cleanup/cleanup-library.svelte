<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Manga part B (2026-11-25): one Calibre library's cleanup, the Cleanup tab of /cleanup for the
   * library its api names (the page shows it for the library picked, or one column per library).
   * Before part B this was the page itself:
   *
   * The Calibre library cleanup (Phase 6, WP20a; stage 2 from WP20b; stage 3 from WP20c). Not linked from reading
   * or catalogue views; reached from Settings > Data. Status of every stage (progress, measured
   * accuracy, pauses), the safety checks, the settings (keys and the password are
   * write-only), what stage 1 found, what stage 2 would change, the review queue, the batches
   * with Undo, and an optional spot check. The page records decisions only; the apply sidecar does the
   * writing in Calibre. Asks the server again every few seconds while open.
   */
  import { onDestroy, onMount } from 'svelte';
  import CleanupBatches from '$lib/components/cleanup/cleanup-batches.svelte';
  import CleanupSection from '$lib/components/cleanup/cleanup-section.svelte';
  import CopyRow from '$lib/components/cleanup/cleanup-copy-row.svelte';
  import FieldRow from '$lib/components/cleanup/cleanup-field-row.svelte';
  import Stage3Lists from '$lib/components/cleanup/cleanup-stage3-lists.svelte';
  import Stage4Card from '$lib/components/cleanup/cleanup-stage4.svelte';
  import Stage4EnCard from '$lib/components/cleanup/cleanup-stage4-en.svelte';
  import { isEn4Status } from '$lib/cleanup/stage4-en-text';
  import Stage5Card from '$lib/components/cleanup/cleanup-stage5.svelte';
  import Stage5EnCard from '$lib/components/cleanup/cleanup-stage5-en.svelte';
  import { isEn5Status } from '$lib/cleanup/stage5-en-text';
  import ArrivalsCard from '$lib/components/cleanup/cleanup-arrivals.svelte';
  import BookmeterCard from '$lib/components/cleanup/cleanup-bookmeter.svelte';
  import LinksCard from '$lib/components/cleanup/cleanup-links.svelte';
  import ListingsCard from '$lib/components/cleanup/cleanup-listings.svelte';
  import SeriesPairsCard from '$lib/components/cleanup/cleanup-series-pairs.svelte';
  import MoveCard from '$lib/components/cleanup/cleanup-move.svelte';
  import LangMoveCard from '$lib/components/cleanup/cleanup-lang-move.svelte';
  import FormatsCard from '$lib/components/cleanup/cleanup-formats.svelte';
  import TrashCard from '$lib/components/cleanup/cleanup-trash.svelte';
  import QuarantineCard from '$lib/components/cleanup/cleanup-quarantine.svelte';
  import OcrCard from '$lib/components/cleanup/cleanup-ocr.svelte';
  import InheritCard from '$lib/components/cleanup/cleanup-inherit.svelte';
  import PlaceholdersCard from '$lib/components/cleanup/cleanup-placeholders.svelte';
  import SharedIdsCard from '$lib/components/cleanup/cleanup-shared-ids.svelte';
  import RdbSeriesCard from '$lib/components/cleanup/cleanup-rdb-series.svelte';
  import SeriesLinksCard from '$lib/components/cleanup/cleanup-series-links.svelte';
  import WrongVolumeCard from '$lib/components/cleanup/cleanup-wrong-volume.svelte';
  import TitleFits from '$lib/components/cleanup/cleanup-title-fits.svelte';
  import CleanupDetails from '$lib/components/cleanup/cleanup-details.svelte';
  import StepBlock from '$lib/components/cleanup/step/step-block.svelte';
  import StepCheck from '$lib/components/cleanup/step/step-check.svelte';
  import StepList from '$lib/components/cleanup/step/step-list.svelte';
  import StepNote from '$lib/components/cleanup/step/step-note.svelte';
  import StepStats from '$lib/components/cleanup/step/step-stats.svelte';
  import StepSwitch from '$lib/components/cleanup/step/step-switch.svelte';
  import StepTool from '$lib/components/cleanup/step/step-tool.svelte';
  import { stage2GateSummary, stage3GateSummary } from '$lib/cleanup/cleanup-card-text';
  import SettingsSection from '$lib/components/settings/settings-section.svelte';
  import {
    type CleanupApi,
    type CleanupBatch,
    type CleanupCheck,
    type CleanupStage,
    type CleanupStatus,
    type FieldPause,
    type Proposal,
    type StageMode
  } from '$lib/cleanup/cleanup-api';
  import {
    FIELDS,
    STAGE2_MODE_HINTS,
    fieldLabel,
    fieldPauseResumable,
    fieldPauseTitle,
    gateRows,
    stage2ApplyProgress,
    stage2CountLines,
    stage2Lines,
    stage2Progress
  } from '$lib/cleanup/stage2-text';
  import {
    MODE_HINTS,
    MODE_LABELS,
    n,
    pauseNeedsAnalysis,
    pauseTitle,
    precisionLine,
    rowKind,
    STAGE_NAMES,
    applyProgress,
    countsLine,
    stage1Lines,
    stage1Progress,
    type ProgressBar
  } from '$lib/cleanup/cleanup-text';
  import {
    STAGE3_MODE_HINTS,
    gateLines,
    stage3ApplyProgress,
    stage3Lines,
    stage3PauseTitle,
    stage3Progress
  } from '$lib/cleanup/stage3-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import {
    turnOnContentDuplicatesCopy,
    turnOnFileMetadataCopy,
    turnOnIdenticalFilesCopy,
    turnOnOnlineSourcesCopy,
    turnOnEnglishSourcesCopy,
    turnOnGenresTagsCopy,
    turnOnGenresTagsEnCopy
  } from '$lib/confirm/confirm-copy';
  import { LibraryApiError } from '$lib/library/api';
  import { formatWhen } from '$lib/notes/notes-format';

  const POLL_MS = 5000;
  const MODES: StageMode[] = ['off', 'analyse', 'on'];

  /** This library's client (CleanupApi.withLibrary). */
  export let api: CleanupApi;
  /** The primary library (japanese-library): the move to the manga library is its card. */
  export let primary = true;
  /**
   * The redesigned page (2026-12-26) opens one piece at a time in a step's panel: 's1'…'s5', a
   * card's key, 'checks', 'changes', 'review', 'titles'. null: everything, as before.
   */
  export let only: string | null = null;
  $: show = (key: string) => only === null || only === key;

  /** The words of stages 1-3 in a step's panel (the approved redesign). */
  const NEW_BOOKS_EITHER_WAY =
    'New books in the daily run get their changes either way: for them Preview and On are the same.';
  const STAGE_WORDS: Record<
    1 | 2 | 3,
    { name: string; m: [string, string, string]; again: string }
  > = {
    1: {
      name: 'Identical files',
      m: [
        'Does nothing, and the daily run waits at this step.',
        'Among the books you already had: finds the copies and lists them. Removes none of them.',
        'Among the books you already had: removes the copies too, a batch at a time. Each batch can be undone.'
      ],
      again: 'Reads the size of every file and compares again.'
    },
    2: {
      name: 'Details from the book’s own file',
      m: [
        'Does nothing, and the daily run waits at this step.',
        'Among the books you already had: reads each file and lists what it would change. Writes none of it.',
        'Among the books you already had: writes those changes too, a batch at a time. Each batch can be undone.'
      ],
      again: 'Reads every book’s file again.'
    },
    3: {
      name: 'Same text in other files',
      m: [
        'Does nothing, and the daily run waits at this step.',
        'Among the books you already had: reads every book’s text and lists the copies and which one would stay. Removes none of them.',
        'Among the books you already had: removes the worse copy too, a batch at a time. Each batch can be undone.'
      ],
      again: 'Reads the text of every book again. The library stays usable meanwhile.'
    }
  };
  const asMode = (v: string) => v as StageMode;
  /**
   * A step's waiting line for its panel. The server's "Preview: nothing is changed in Calibre"
   * is left out: the switch below says what Preview does, and for new books it is not true.
   */
  const standing = (w: string | null | undefined) => (w && !w.startsWith('Preview') ? w : '');

  /** Stage 1's and 3's totals: copies removed, left to remove, brought back, skipped. */
  function removalStats(counts: Record<string, number>): { n: string; label: string }[] {
    const out = [
      { n: n(counts.applied ?? 0), label: 'copies removed' },
      { n: n((counts.proposed ?? 0) + (counts.queued ?? 0)), label: 'left to remove' }
    ];
    if (counts.undone) out.push({ n: n(counts.undone), label: 'brought back' });
    if (counts.skipped) out.push({ n: n(counts.skipped), label: 'skipped' });
    return out;
  }

  /** Stage 2's totals: what was written, per field. */
  function writtenStats(s: CleanupStatus['stage2']): { n: string; label: string }[] {
    const written = (field: string) =>
      (s?.counts ?? [])
        .filter((c) => c.field === field && c.state === 'applied')
        .reduce((a, c) => a + c.n, 0);
    return [
      { n: written('title'), label: 'titles written' },
      { n: written('authors'), label: 'author lists written' },
      { n: written('cover'), label: 'covers written' }
    ]
      .filter((x) => x.n > 0)
      .map((x) => ({ n: n(x.n), label: x.label }));
  }
  $: if (only === 's1' || only === 's2' || only === 's3') spotStage = Number(only.slice(1));
  let status: CleanupStatus | null = null;
  let batches: CleanupBatch[] = [];
  /** Every batch of this library (the list shows a page of 100), and where the page starts. */
  let batchTotal = 0;
  let batchOffset = 0;
  /** The newest page while an older one is shown: an unfinished batch there holds every Undo. */
  let newestBatches: CleanupBatch[] | null = null;
  let loadError = '';
  let actionError = '';
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  let found: { total: number; items: Proposal[] } | null = null;
  let foundState = 'proposed';
  let foundOffset = 0;
  let review: { total: number; items: Proposal[] } | null = null;
  let reviewOffset = 0;
  /** Why Review's list could not be loaded ('' when it was). */
  let reviewError = '';
  let spot: Proposal[] | null = null;
  let spotStage = 1;

  // Stage 2: what it would change (or changed), by field and class.
  let changes: { total: number; items: Proposal[] } | null = null;
  let changesField = '';
  let changesClass = 'auto';
  let changesState = 'proposed';
  let changesOffset = 0;
  /** The gate's bars, from the settings (for the table). */
  let gateBars: { title: number; margin: number; authors: number } | null = null;

  $: stages = status?.stages ?? [];
  $: stage1 = stages.find((s) => s.stage === 1);
  // English books part A: a library whose language has no rules shows stage 1 and the safety
  // checks only (an older server sends no rules: every stage as before).
  $: rules = status?.rules ?? null;
  $: ruled = (n: number) => !rules || rules.stages.includes(n);
  $: stage2 = stages.find((s) => s.stage === 2 && s.built && ruled(2));
  $: stage3 = stages.find((s) => s.stage === 3 && s.built && ruled(3));
  $: stage4 = stages.find((s) => s.stage === 4 && s.built && ruled(4));
  $: stage5 = stages.find((s) => s.stage === 5 && s.built && ruled(5));
  $: stage4Japanese = isEn4Status(status?.stage4) ? null : (status?.stage4 ?? null);
  $: passes = !rules || rules.passes;
  $: arrivals = !rules || rules.arrivals;
  $: bars3 = [
    stage3 ? stage3Progress(stage3, status?.stage3, Date.now()) : null,
    stage3 ? stage3ApplyProgress(status?.stage3, stage3, Date.now()) : null
  ].filter((b): b is ProgressBar => b !== null);
  $: gate3 = status?.stage3?.gate ?? null;
  $: fieldPauses = status?.stage2?.fieldPauses ?? [];
  $: gate = stage2 ? gateRows(stage2, gateBars) : [];
  $: labelsError = (stage2?.precision as { labelsError?: string | null } | undefined)?.labelsError;
  $: bars2 = [
    stage2 ? stage2Progress(stage2, Date.now()) : null,
    stage2 ? stage2ApplyProgress(stage2, status?.stage2, Date.now()) : null
  ].filter((b): b is ProgressBar => b !== null);
  $: toRemove = Number((stage1?.progress as { toRemove?: number } | undefined)?.toRemove ?? 0);
  // Recomputed on every poll (status is replaced), so the time left follows the pace.
  $: bars = [
    stage1 ? stage1Progress(stage1, Date.now()) : null,
    status && stage1?.mode === 'on'
      ? applyProgress(status.stage1.counts, status.stage1.pace, Date.now())
      : null
  ].filter((b): b is ProgressBar => b !== null);

  onMount(async () => {
    await refresh();
    void loadFound();
    void loadReview();
    void loadChanges();
    void loadGateBars();
  });

  async function loadGateBars() {
    if (!api) return;
    try {
      const g = (await api.settings()).settings.gate;
      gateBars = {
        title: g.fieldPercent.title ?? g.defaultPercent,
        margin: g.marginPoints,
        authors: g.fieldPercent.authors ?? g.defaultPercent
      };
    } catch {
      gateBars = null;
    }
  }

  async function loadChanges(offset = 0) {
    if (!api || !status?.stages.some((s) => s.stage === 2 && s.built)) return;
    actionError = '';
    try {
      changes = await api.proposals(2, changesState || null, offset, 50, {
        field: changesField,
        class: changesClass
      });
      changesOffset = offset;
    } catch (err) {
      actionError = describe(err);
    }
  }

  async function resumeField(p: FieldPause) {
    if (!api) return;
    actionError = '';
    try {
      await api.resumeField(2, p.field);
      await refresh();
    } catch (err) {
      actionError = describe(err);
    }
  }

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
    if (!api || destroyed) return;
    clearTimeout(timer);
    try {
      const at = batchOffset;
      const [s, b, older] = await Promise.all([
        api.status(),
        api.batches(),
        at > 0 ? api.batches(at) : null
      ]);
      if (destroyed) return;
      status = s;
      // Another page was asked for meanwhile: its own load shows it.
      if (at === batchOffset) {
        const page = older ?? b;
        batches = s.available ? page.batches : [];
        batchTotal = s.available ? (page.total ?? b.total ?? b.batches.length) : 0;
        newestBatches = s.available && older ? b.batches : null;
      }
      loadError = s.available ? '' : `The library cleanup is off on the server: ${s.error ?? ''}`;
    } catch (err) {
      if (!destroyed) loadError = describe(err);
    }
    if (!destroyed && document.visibilityState !== 'hidden') {
      timer = setTimeout(() => void refresh(), POLL_MS);
    } else if (!destroyed) {
      timer = setTimeout(() => void refresh(), POLL_MS * 6);
    }
  }

  /** Another page of the batches (100 a page, newest first). */
  async function batchPage(offset: number) {
    batchOffset = offset;
    await refresh();
  }

  async function setMode(stage: CleanupStage, mode: StageMode) {
    if (!api || stage.mode === mode) return;
    actionError = '';
    if (stage.stage === 1 && mode === 'on') {
      // What is left to remove now, not what the last look over the library found.
      const c1 = status?.stage1?.counts;
      const left1 = c1 ? (c1.proposed ?? 0) + (c1.queued ?? 0) : toRemove;
      const ok = await confirmDestructive({
        ...turnOnIdenticalFilesCopy(left1 || null),
        testid: 'cleanup-turn-on-confirm'
      });
      if (!ok) return;
    }
    if (stage.stage === 2 && mode === 'on') {
      const p = stage.progress as { booksWithChanges?: number; folderMoves?: number };
      // The books still to write; the count of moved folders is of every book the last look
      // found, so it is named only while none of them is written yet.
      const left2 = status?.stage2 ? status.stage2.booksLeft : null;
      const books2 =
        left2 !== null ? left2 : typeof p.booksWithChanges === 'number' ? p.booksWithChanges : null;
      const ok = await confirmDestructive({
        ...turnOnFileMetadataCopy({
          books: books2,
          folderMoves:
            typeof p.folderMoves === 'number' && books2 === p.booksWithChanges
              ? p.folderMoves
              : null
        }),
        testid: 'cleanup-turn-on-2-confirm'
      });
      if (!ok) return;
    }
    if (stage.stage === 3 && mode === 'on') {
      const p = status?.stage3?.progress;
      // The copies left to remove now; the pairs for review are named without a number once
      // some were removed (the last look's count no longer holds then).
      const c3 = status?.stage3?.counts;
      const left3 = c3 ? (c3.proposed ?? 0) + (c3.queued ?? 0) : null;
      const untouched = !!c3 && !(c3.applied ?? 0) && !(c3.undone ?? 0);
      const ok = await confirmDestructive({
        ...turnOnContentDuplicatesCopy({
          toRemove: p && p.phase === 'done' ? left3 : null,
          review: p && p.phase === 'done' && untouched ? p.review : null
        }),
        testid: 'cleanup-turn-on-3-confirm'
      });
      if (!ok) return;
    }
    if (stage.stage === 4 && mode === 'on' && isEn4Status(status?.stage4)) {
      const p = status.stage4.write?.progress ?? null;
      const sum = (r: Record<string, number> | undefined) =>
        Object.values(r ?? {}).reduce((a, b) => a + b, 0);
      const ok = await confirmDestructive({
        ...turnOnEnglishSourcesCopy({
          changes: p ? sum(p.auto) || null : null,
          review: p ? sum(p.review) || null : null
        }),
        testid: 'cleanup-turn-on-4-confirm'
      });
      if (!ok) return;
    } else if (stage.stage === 4 && mode === 'on') {
      const s4 = stage4Japanese;
      const auto = (s4?.fields ?? [])
        .filter((f) => f.class === 'auto' && f.field !== 'format' && f.field !== 'kind')
        .reduce((a, f) => a + f.n, 0);
      const unconfirmed = (s4?.unconfirmed ?? [])
        .filter((f) => f.field !== 'format')
        .reduce((a, f) => a + f.n, 0);
      const ok = await confirmDestructive({
        ...turnOnOnlineSourcesCopy({ changes: auto || null, unconfirmed: unconfirmed || null }),
        testid: 'cleanup-turn-on-4-confirm'
      });
      if (!ok) return;
    }
    const s5: unknown = status?.stage5;
    if (stage.stage === 5 && mode === 'on' && isEn5Status(s5)) {
      // English books part F: an English library's stage 5 has its own counts and words.
      const c = s5.progress?.counts ?? null;
      const review = c?.labeledWrong ?? 0;
      const ok = await confirmDestructive({
        ...turnOnGenresTagsEnCopy({
          books: c ? c.books - review : null,
          review: c ? review : null,
          pausedTags: s5.fieldPauses.some((p) => p.field === 'tags')
        }),
        testid: 'cleanup-turn-on-5-confirm'
      });
      if (!ok) return;
    } else if (stage.stage === 5 && mode === 'on') {
      const c = status?.stage5?.progress?.counts ?? null;
      const ok = await confirmDestructive({
        ...turnOnGenresTagsCopy({
          books: c ? c.books : null,
          added: c ? c.added : null,
          removed: c ? c.removed : null
        }),
        testid: 'cleanup-turn-on-5-confirm'
      });
      if (!ok) return;
    }
    try {
      await api.setStageMode(stage.stage, mode);
      await refresh();
    } catch (err) {
      actionError = describe(err);
    }
  }

  async function resume(stage: CleanupStage) {
    if (!api) return;
    actionError = '';
    try {
      await api.resumeStage(stage.stage);
      await refresh();
    } catch (err) {
      actionError = describe(err);
    }
  }

  async function analyseAgain(stage = 1) {
    if (!api) return;
    actionError = '';
    try {
      await api.analyseAgain(stage);
      await refresh();
    } catch (err) {
      actionError = describe(err);
    }
  }

  async function loadFound(offset = 0) {
    if (!api) return;
    actionError = '';
    try {
      found = await api.proposals(1, foundState || null, offset, 50);
      foundOffset = offset;
    } catch (err) {
      actionError = describe(err);
    }
  }

  /** A page of Review (50 a page). A failed request keeps the error: it is not "nothing". */
  async function loadReview(offset = reviewOffset) {
    if (!api) return;
    try {
      let got = await api.review(offset);
      // The page emptied (its last rows were answered): the page before it.
      if (got.items.length === 0 && offset > 0 && got.total > 0) {
        offset = Math.max(0, Math.floor((got.total - 1) / 50) * 50);
        got = await api.review(offset);
      }
      review = got;
      reviewOffset = offset;
      reviewError = '';
    } catch (err) {
      review = null;
      reviewError = describe(err);
    }
  }

  async function decide(item: Proposal, decision: 'apply' | 'keep') {
    if (!api) return;
    actionError = '';
    try {
      await api.decide(item.id, decision);
      await loadReview();
    } catch (err) {
      actionError = describe(err);
    }
  }

  async function loadSpot() {
    if (!api) return;
    actionError = '';
    try {
      spot = (await api.spotCheck(spotStage)).items;
    } catch (err) {
      actionError = describe(err);
    }
  }

  const FOUND_LABELS: Record<string, string> = {
    proposed: 'To remove',
    applied: 'Removed',
    undone: 'Brought back',
    skipped: 'Skipped',
    '': 'All'
  };
  function foundLabel(state: string): string {
    return FOUND_LABELS[state] ?? state;
  }

  function checkMark(ok: boolean, required: boolean): string {
    if (ok) return '✓';
    return required ? '✗' : '–';
  }

  /** The safety checks by name, in the page's words (the server's label for one not listed). */
  const CHECK_NAMES: Record<string, string> = {
    sidecar_online: 'The helper that writes to Calibre is running',
    calibre_settings: 'Calibre’s address, user and password are set',
    content_server: 'Calibre can be reached',
    login: 'The login works',
    library_found: 'The library is found in Calibre',
    versions_match: 'The helper and Calibre are the same version',
    illustrator_column: 'The Illustrator column exists in Calibre',
    quarantine_writable: 'The cleanup’s safety folder can be written, with free space',
    trash_restore: 'Undo can bring books back from Calibre’s trash',
    target_library: 'A library to clean is chosen',
    reference_labels: 'The labeled books are found',
    library_indexed: 'The reader’s index of the library is ready',
    move_target: 'The manga library is set up the same way',
    lang_move_target: 'The library that books are moved to by language is set up the same way'
  };
  /** A check's note or an unlisted label: dates as the page writes them, the server's terms in plain words. */
  function checkNote(text: string): string {
    return text
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z/g, (iso) => {
        const at = formatWhen(Date.parse(iso));
        return at || iso;
      })
      .replace(/the stage 2 gate/gi, 'the check on the labeled books')
      .replace(/stage 2 gate/gi, 'the check on the labeled books')
      .replace(/the quarantine folder/gi, 'the cleanup’s safety folder')
      .replace(/quarantine folder/gi, 'the cleanup’s safety folder')
      .replace(/the content server/gi, 'Calibre’s server')
      .replace(/content server/gi, 'Calibre’s server')
      .replace(
        /the apply sidecar|apply sidecar|the sidecar|sidecar/gi,
        'the helper that writes to Calibre'
      );
  }
  const checkName = (c: CleanupCheck) => CHECK_NAMES[c.name] ?? checkNote(c.label);
  /** How the checks stand, in one line. */
  function checksHead(checks: CleanupCheck[]): string {
    const failing = checks.filter((c) => !c.ok);
    const needed = failing.filter((c) => c.required).length;
    if (needed)
      return `${n(needed)} of ${n(checks.length)} ${needed === 1 ? 'fails' : 'fail'}: nothing is written to Calibre until ${needed === 1 ? 'it passes' : 'they pass'}.`;
    if (!failing.length) return `All ${n(checks.length)} pass.`;
    return `${n(checks.length - failing.length)} of ${n(checks.length)} pass. ${n(failing.length)} optional ${failing.length === 1 ? 'check does' : 'checks do'} not, and nothing waits for ${failing.length === 1 ? 'it' : 'them'}.`;
  }
</script>

{#if loadError && !status}
  <p class="c-notice" role="alert">{loadError}</p>
{:else if !status}
  <p class="c-rule-text text-sm text-c-muted">Loading…</p>
{:else}
  {#if loadError}<p class="c-notice" role="alert">{loadError}</p>{/if}
  {#if actionError}<p class="c-notice font-bold" role="alert">{actionError}</p>{/if}
  <section class="{only ? '' : 'mt-6'} flex flex-col gap-4" data-testid="cleanup-status">
    {#if !only}<SettingsSection jp="状況" title="Status" />{/if}
    {#if stage1 && show('s1')}
      {#if only}
        {#if stage1.pauseReason}
          <StepNote text="{pauseTitle(stage1.pauseReason)}. {stage1.pauseDetail ?? ''}">
            {#if pauseNeedsAnalysis(stage1.pauseReason)}
              <button class="c-btn c-btn-primary c-btn-sm" on:click={() => analyseAgain(1)}
                >Run again over every book</button
              >
            {:else}
              <button class="c-btn c-btn-primary c-btn-sm" on:click={() => stage1 && resume(stage1)}
                >Resume</button
              >
            {/if}
          </StepNote>
        {/if}
        {#if bars.length || (standing(status.waiting) && stage1.mode !== 'off')}
          <StepBlock title="Where it stands">
            {#each bars as bar (bar.label)}
              <div class="flex flex-col gap-1" data-testid="cleanup-progress">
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
            {#if !stage1.pauseReason && standing(status.waiting) && stage1.mode !== 'off'}
              <p class="text-sm text-c-muted" data-testid="cleanup-waiting">{status.waiting}</p>
            {/if}
          </StepBlock>
        {/if}
        <StepBlock title="All your books so far" testid="cleanup-counts">
          <StepStats items={removalStats(status.stage1.counts)} />
        </StepBlock>
      {:else}
        <div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="cleanup-stage-1">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="font-mincho font-bold">1 · {STAGE_NAMES[1]}</h3>
            <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Stage 1">
              {#each MODES as mode (mode)}
                <button
                  class="c-btn {stage1.mode === mode ? 'c-btn-primary' : 'c-btn-secondary'}"
                  role="radio"
                  aria-checked={stage1.mode === mode}
                  on:click={() => stage1 && setMode(stage1, mode)}
                  data-testid="cleanup-stage-1-{mode}"
                >
                  {MODE_LABELS[mode]}
                </button>
              {/each}
            </div>
          </div>
          {#each bars as bar (bar.label)}
            <div class="flex flex-col gap-1" data-testid="cleanup-progress">
              <div class="flex flex-wrap justify-between gap-x-4 text-sm">
                <span>{bar.label}</span>
                <span data-testid="cleanup-progress-eta"
                  >{Math.floor(bar.fraction * 100)} %{bar.eta ? ` · ${bar.eta}` : ''}</span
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
          {#if stage1.pauseReason}
            <div class="c-notice flex flex-wrap items-center justify-between gap-2" role="alert">
              <span>
                <b>Paused: {pauseTitle(stage1.pauseReason)}.</b>
                {stage1.pauseDetail ?? ''}
              </span>
              {#if pauseNeedsAnalysis(stage1.pauseReason)}
                <button class="c-btn c-btn-secondary" on:click={() => analyseAgain(1)}>
                  Run the analysis again
                </button>
              {:else}
                <button class="c-btn c-btn-secondary" on:click={() => stage1 && resume(stage1)}>
                  Resume
                </button>
              {/if}
            </div>
          {:else if status.waiting && stage1.mode !== 'off'}
            <p class="text-sm text-c-muted" data-testid="cleanup-waiting">{status.waiting}</p>
          {/if}
          {#if countsLine(status.stage1.counts)}
            <p class="text-sm" data-testid="cleanup-counts">
              {countsLine(status.stage1.counts)}
            </p>
          {/if}
          <CleanupDetails id="stage-1" testid="cleanup-details-1">
            <p class="text-c-muted">{MODE_HINTS[stage1.mode]}</p>
            {#if stage1.mode !== 'off'}
              <div>
                <button
                  class="c-btn c-btn-ghost"
                  data-testid="cleanup-analyse-again"
                  on:click={() => analyseAgain(1)}>Run the analysis again</button
                >
              </div>
            {/if}
            {#each stage1Lines(stage1) as line}
              <p>{line}</p>
            {/each}
            {#if precisionLine(stage1)}<p>{precisionLine(stage1)}</p>{/if}
          </CleanupDetails>
        </div>
      {/if}
    {/if}
    {#if stage2 && show('s2')}
      {#if only}
        {#if stage2.pauseReason}
          <StepNote text="{pauseTitle(stage2.pauseReason)}. {stage2.pauseDetail ?? ''}">
            {#if pauseNeedsAnalysis(stage2.pauseReason)}
              <button class="c-btn c-btn-primary c-btn-sm" on:click={() => analyseAgain(2)}
                >Run again over every book</button
              >
            {:else}
              <button class="c-btn c-btn-primary c-btn-sm" on:click={() => stage2 && resume(stage2)}
                >Resume</button
              >
            {/if}
          </StepNote>
        {/if}
        {#each fieldPauses as p (p.field)}
          {#if fieldPauseResumable(p)}
            <StepNote
              text="{fieldPauseTitle(p)}. {p.detail ?? ''}"
              testid="cleanup-field-pause-{p.field}"
            >
              <button class="c-btn c-btn-primary c-btn-sm" on:click={() => resumeField(p)}>
                Resume {fieldLabel(p.field).toLowerCase()}
              </button>
            </StepNote>
          {:else}
            <StepNote
              kind="held"
              text="{fieldPauseTitle(p)}. {p.detail ??
                ''} It resumes by itself when the labeled books pass again."
              testid="cleanup-field-pause-{p.field}"
            />
          {/if}
        {/each}
        {#if bars2.length || (standing(status.stage2?.waiting) && stage2.mode !== 'off')}
          <StepBlock title="Where it stands">
            {#each bars2 as bar (bar.label)}
              <div class="flex flex-col gap-1" data-testid="cleanup-progress-2">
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
            {#if !stage2.pauseReason && standing(status.stage2?.waiting) && stage2.mode !== 'off'}
              <p class="text-sm text-c-muted" data-testid="cleanup-waiting-2">
                {status.stage2?.waiting}
              </p>
            {/if}
          </StepBlock>
        {/if}
        {#if writtenStats(status.stage2).length}
          <StepBlock title="All your books so far">
            <StepStats items={writtenStats(status.stage2)} />
          </StepBlock>
        {/if}
      {:else}
        <div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="cleanup-stage-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="font-mincho font-bold">2 · {STAGE_NAMES[2]}</h3>
            <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Stage 2">
              {#each MODES as mode (mode)}
                <button
                  class="c-btn {stage2.mode === mode ? 'c-btn-primary' : 'c-btn-secondary'}"
                  role="radio"
                  aria-checked={stage2.mode === mode}
                  on:click={() => stage2 && setMode(stage2, mode)}
                  data-testid="cleanup-stage-2-{mode}"
                >
                  {MODE_LABELS[mode]}
                </button>
              {/each}
            </div>
          </div>
          {#each bars2 as bar (bar.label)}
            <div class="flex flex-col gap-1" data-testid="cleanup-progress-2">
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
          {#if stage2GateSummary(gate)}
            <p class="text-sm" data-testid="cleanup-gate-summary-2">{stage2GateSummary(gate)}</p>
          {:else if labelsError && stage2.mode !== 'off'}
            <p class="text-sm" data-testid="cleanup-gate-missing">
              The labeled books can’t be read ({labelsError}): titles and authors stay paused.
            </p>
          {/if}
          {#each fieldPauses as p (p.field)}
            <div
              class="c-notice flex flex-wrap items-center justify-between gap-2"
              role="alert"
              data-testid="cleanup-field-pause-{p.field}"
            >
              <span><b>{fieldPauseTitle(p)}.</b> {p.detail ?? ''}</span>
              {#if fieldPauseResumable(p)}
                <button class="c-btn c-btn-secondary" on:click={() => resumeField(p)}>
                  Resume {fieldLabel(p.field).toLowerCase()}
                </button>
              {:else}
                <span class="text-sm text-c-muted"
                  >Resumes by itself after an analysis that passes.</span
                >
              {/if}
            </div>
          {/each}
          {#if stage2.pauseReason}
            <div class="c-notice flex flex-wrap items-center justify-between gap-2" role="alert">
              <span>
                <b>Paused: {pauseTitle(stage2.pauseReason)}.</b>
                {stage2.pauseDetail ?? ''}
              </span>
              {#if pauseNeedsAnalysis(stage2.pauseReason)}
                <button class="c-btn c-btn-secondary" on:click={() => analyseAgain(2)}>
                  Run the analysis again
                </button>
              {:else}
                <button class="c-btn c-btn-secondary" on:click={() => stage2 && resume(stage2)}>
                  Resume
                </button>
              {/if}
            </div>
          {:else if status.stage2?.waiting && stage2.mode !== 'off'}
            <p class="text-sm text-c-muted" data-testid="cleanup-waiting-2">
              {status.stage2?.waiting}
            </p>
          {/if}
          <CleanupDetails id="stage-2" testid="cleanup-details-2">
            <p class="text-c-muted">{STAGE2_MODE_HINTS[stage2.mode]}</p>
            {#if stage2.mode !== 'off'}
              <div>
                <button
                  class="c-btn c-btn-ghost"
                  data-testid="cleanup-analyse-again-2"
                  on:click={() => analyseAgain(2)}>Run the analysis again</button
                >
              </div>
            {/if}
            {#each stage2Lines(stage2) as line}
              <p data-testid="cleanup-stage-2-line">{line}</p>
            {/each}
            {#each stage2CountLines(status.stage2) as line}
              <p class="text-c-muted" data-testid="cleanup-counts-2">{line}</p>
            {/each}
            {#if gate.length}
              <div class="flex flex-col gap-1" data-testid="cleanup-gate">
                <p class="font-medium">Checked on the labeled books</p>
                <ul class="flex flex-col">
                  {#each gate as row (row.label)}
                    <li
                      class="flex flex-wrap justify-between gap-x-4 border-b py-1"
                      style="border-color: var(--c-line)"
                    >
                      <span>{row.label}</span>
                      <span>
                        <b>{row.right}</b> right{row.calibre ? ` · Calibre now ${row.calibre}` : ''}
                        {#if row.bar}<span class="text-c-muted"> · needs {row.bar}</span>{/if}
                        {#if row.ok !== null}
                          <span aria-label={row.ok ? 'passes' : 'fails'}>
                            {row.ok ? '✓' : '✗'}</span
                          >
                        {/if}
                      </span>
                    </li>
                  {/each}
                </ul>
              </div>
            {/if}
          </CleanupDetails>
        </div>
      {/if}
    {/if}
    {#if stage3 && show('s3')}
      {#if only}
        {#if stage3.pauseReason}
          <StepNote text="{stage3PauseTitle(stage3.pauseReason)}. {stage3.pauseDetail ?? ''}">
            {#if pauseNeedsAnalysis(stage3.pauseReason)}
              <button class="c-btn c-btn-primary c-btn-sm" on:click={() => analyseAgain(3)}
                >Run again over every book</button
              >
            {:else}
              <button class="c-btn c-btn-primary c-btn-sm" on:click={() => stage3 && resume(stage3)}
                >Resume</button
              >
            {/if}
          </StepNote>
        {/if}
        {#if bars3.length || (standing(status.stage3?.waiting) && stage3.mode !== 'off')}
          <StepBlock title="Where it stands">
            {#each bars3 as bar (bar.label)}
              <div class="flex flex-col gap-1" data-testid="cleanup-progress-3">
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
            {#if !stage3.pauseReason && standing(status.stage3?.waiting) && stage3.mode !== 'off'}
              <p class="text-sm text-c-muted" data-testid="cleanup-waiting-3">
                {status.stage3?.waiting}
              </p>
            {/if}
          </StepBlock>
        {/if}
        {#if status.stage3}
          <StepBlock title="All your books so far" testid="cleanup-counts-3">
            <StepStats items={removalStats(status.stage3.counts)} />
          </StepBlock>
        {/if}
      {:else}
        <div class="c-tile flex flex-col gap-2 rounded p-3" data-testid="cleanup-stage-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 class="font-mincho font-bold">3 · {STAGE_NAMES[3]}</h3>
            <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Stage 3">
              {#each MODES as mode (mode)}
                <button
                  class="c-btn {stage3.mode === mode ? 'c-btn-primary' : 'c-btn-secondary'}"
                  role="radio"
                  aria-checked={stage3.mode === mode}
                  on:click={() => stage3 && setMode(stage3, mode)}
                  data-testid="cleanup-stage-3-{mode}"
                >
                  {MODE_LABELS[mode]}
                </button>
              {/each}
            </div>
          </div>
          {#each bars3 as bar (bar.label)}
            <div class="flex flex-col gap-1" data-testid="cleanup-progress-3">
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
          {#if stage3.pauseReason}
            <div class="c-notice flex flex-wrap items-center justify-between gap-2" role="alert">
              <span>
                <b>Paused: {stage3PauseTitle(stage3.pauseReason)}.</b>
                {stage3.pauseDetail ?? ''}
              </span>
              {#if pauseNeedsAnalysis(stage3.pauseReason)}
                <button class="c-btn c-btn-secondary" on:click={() => analyseAgain(3)}>
                  Run the analysis again
                </button>
              {:else}
                <button class="c-btn c-btn-secondary" on:click={() => stage3 && resume(stage3)}>
                  Resume
                </button>
              {/if}
            </div>
          {:else if status.stage3?.waiting && stage3.mode !== 'off'}
            <p class="text-sm text-c-muted" data-testid="cleanup-waiting-3">
              {status.stage3?.waiting}
            </p>
          {/if}
          {#if status.stage3 && countsLine(status.stage3.counts)}
            <p class="text-sm" data-testid="cleanup-counts-3">
              {countsLine(status.stage3.counts)}
            </p>
          {/if}
          {#if stage3GateSummary(gate3)}
            <p class="text-sm" data-testid="cleanup-gate-summary-3">
              {stage3GateSummary(gate3)}
            </p>
          {/if}
          <CleanupDetails id="stage-3" testid="cleanup-stage-3-analysis">
            <p class="text-c-muted">{STAGE3_MODE_HINTS[stage3.mode]}</p>
            {#if stage3.mode !== 'off'}
              <div>
                <button
                  class="c-btn c-btn-ghost"
                  data-testid="cleanup-analyse-again-3"
                  on:click={() => analyseAgain(3)}>Run the analysis again</button
                >
              </div>
            {/if}
            {#if precisionLine(stage3)}
              <p>
                {precisionLine(stage3)?.replace('pairs still identical', 'pairs’ files unchanged')}
              </p>
            {/if}
            {#each stage3Lines(stage3, status.stage3) as line}
              <p data-testid="cleanup-stage-3-line">{line}</p>
            {/each}
            {#if gate3}
              <div class="flex flex-col gap-1" data-testid="cleanup-gate-3">
                <p class="font-medium">
                  Checked on the measured pairs and the labeled books:
                  <span aria-label={gate3.passed ? 'passes' : 'fails'}
                    >{gate3.passed ? '✓ passes' : '✗ not passed'}</span
                  >
                </p>
                {#each gateLines(gate3) as line}
                  <p>{line}</p>
                {/each}
                {#each gate3.problems as problem}
                  <p class="font-bold">{problem}</p>
                {/each}
              </div>
            {/if}
          </CleanupDetails>
        </div>
      {/if}
    {/if}
    {#if !show('s4')}
      <!-- another piece is shown -->
    {:else if stage4 && api && isEn4Status(status.stage4)}
      <!-- English books parts D-E: an English library's stage 4. -->
      <Stage4EnCard
        {api}
        stage={stage4}
        status={status.stage4}
        {setMode}
        {analyseAgain}
        on:changed={refresh}
      />
    {:else if stage4 && api}
      <Stage4Card
        {api}
        stage={stage4}
        status={stage4Japanese}
        {setMode}
        {analyseAgain}
        on:changed={refresh}
      />
    {/if}
    {#if stage4 && api && passes}
      {#if show('bm')}<BookmeterCard {api} />{/if}
      {#if show('links')}<LinksCard {api} />{/if}
      {#if show('bl')}<ListingsCard {api} />{/if}
      {#if show('sp')}<SeriesPairsCard {api} />{/if}
      {#if show('rdb')}<RdbSeriesCard {api} />{/if}
      {#if show('sid')}<SharedIdsCard {api} />{/if}
      {#if show('sl')}<SeriesLinksCard {api} />{/if}
      {#if show('wv')}<WrongVolumeCard {api} />{/if}
    {/if}
    {#if !show('s5')}
      <!-- another piece is shown -->
    {:else if stage5 && api && isEn5Status(status.stage5)}
      <!-- English books part F: an English library's stage 5. -->
      <Stage5EnCard
        {api}
        stage={stage5}
        status={status.stage5}
        {setMode}
        {analyseAgain}
        on:changed={refresh}
      />
    {:else if stage5 && api}
      <Stage5Card
        {api}
        stage={stage5}
        status={status.stage5 ?? null}
        {setMode}
        {analyseAgain}
        on:changed={refresh}
      />
    {/if}
    <!-- Manga part B: the move goes from the primary library to the manga library: its card
         is the primary library's. -->
    {#if api && primary && passes && show('mv')}
      <MoveCard {api} />
    {/if}
    <!-- Move books by language: from every library with the Japanese passes to the one English
         library; one card, in the primary library's view. -->
    {#if api && primary && passes && show('lm')}
      <LangMoveCard {api} />
    {/if}
    <!-- Books without an EPUB: each library's own pass. -->
    {#if api && passes && show('fm')}
      <FormatsCard {api} />
    {/if}
    <!-- Calibre's trash, emptied at disk1's pace (each library's own trash). -->
    {#if api && passes && show('kept')}
      <TrashCard {api} />
    {/if}
    <!-- The cleanup quarantine (one for every library), trimmed at disk1's pace: its card is
         the primary library's (quarantine-trim.md). -->
    {#if api && primary && show('kept')}
      <QuarantineCard {api} />
    {/if}
    <!-- Manga part E: text from the pages of this library's picture books. -->
    {#if api && show('ocr')}
      <OcrCard {api} />
    {/if}
    {#if api && arrivals && !only}
      <ArrivalsCard {api} />
    {/if}
    <!-- Replaced books: what a new arrival kept over a library book takes over from it. -->
    {#if api && passes && show('inherit')}
      <InheritCard {api} />
    {/if}
    <!-- Converted books' placeholders: the values taken from calibre's placeholders put back. -->
    {#if api && passes && (show('once') || only === 'ef')}
      <PlaceholdersCard
        {api}
        part={only === 'ef' ? 'epub' : only === 'once' ? 'placeholders' : null}
      />
    {/if}
    {#if rules?.note && !only}
      <p class="max-w-prose text-sm text-c-muted" data-testid="cleanup-no-rules">{rules.note}.</p>
    {/if}
  </section>

  {#if show('checks')}
    <section class="{only ? '' : 'mt-10'} flex flex-col gap-3" data-testid="cleanup-checks">
      {#if !only}<SettingsSection jp="安全確認" title="Safety checks" />{/if}
      <p class="text-sm font-bold" data-testid="cleanup-checks-summary">
        {checksHead(status.checks)}
      </p>
      <ul class="flex flex-col text-sm">
        {#each status.checks as c (c.name)}
          <li class="flex gap-3 border-b border-c-line py-2" data-testid="cleanup-check-{c.name}">
            <span class="w-4 shrink-0 font-bold" aria-label={c.ok ? 'passes' : 'fails'}>
              {checkMark(c.ok, c.required)}
            </span>
            <span class="flex min-w-0 flex-col">
              <span>{checkName(c)}{c.required ? '' : ' (optional)'}</span>
              {#if c.detail}<span class="break-words text-c-muted">{checkNote(c.detail)}</span>{/if}
            </span>
          </li>
        {/each}
      </ul>
      {#if status.checks.some((c) => !c.required)}
        <p class="text-sm text-c-muted">
          An optional check only switches off the one thing it protects.
        </p>
      {/if}
      <details class="text-sm" data-testid="cleanup-checks-details">
        <summary class="cursor-pointer">The helper that writes to Calibre</summary>
        <p class="mt-1 break-words text-c-muted">
          {status.sidecar.online ? 'Running' : 'Not running'}
          {#if status.sidecar.lastSeenAt}· last seen {formatWhen(status.sidecar.lastSeenAt)}{/if}
          {#if status.sidecar.calibredb}· its Calibre program: {status.sidecar.calibredb}{/if}
          {#if status.sidecar.serverVersion}· Calibre’s server: {status.sidecar.serverVersion}{/if}
          {#if status.sidecar.problem}· {checkNote(status.sidecar.problem)}{/if}
        </p>
      </details>
    </section>
  {/if}

  {#if only === 's1' || only === 's2' || only === 's3'}
    <StepBlock title="Its lists" />
  {/if}
  {#if show('s1')}
    <CleanupSection
      always={!!only}
      id="found"
      jp="重複"
      title={STAGE_NAMES[1]}
      summary={found ? `${n(found.total)} ${foundLabel(foundState).toLowerCase()}` : ''}
      testid="cleanup-found"
    >
      <div class="flex flex-wrap items-center gap-2">
        <label class="flex items-center gap-2 text-sm">
          Show
          <select class="c-input" bind:value={foundState} on:change={() => loadFound(0)}>
            <option value="proposed">To remove</option>
            <option value="applied">Removed</option>
            <option value="undone">Brought back</option>
            <option value="skipped">Skipped</option>
            <option value="">All</option>
          </select>
        </label>
        <button class="c-btn c-btn-ghost" on:click={() => loadFound(foundOffset)}>Refresh</button>
      </div>
      {#if found}
        {#if found.items.length === 0}
          <p class="text-sm text-c-muted">None.</p>
        {:else}
          <p class="text-sm text-c-muted">
            {n(foundOffset + 1)}–{n(foundOffset + found.items.length)} of {n(found.total)}
          </p>
          <ul class="flex flex-col gap-2">
            {#each found.items as item (item.id)}
              <CopyRow {item} />
            {/each}
          </ul>
          <div class="flex gap-2">
            <button
              class="c-btn c-btn-secondary"
              disabled={foundOffset === 0}
              on:click={() => loadFound(Math.max(0, foundOffset - 50))}>Previous</button
            >
            <button
              class="c-btn c-btn-secondary"
              disabled={foundOffset + found.items.length >= found.total}
              on:click={() => loadFound(foundOffset + 50)}>Next</button
            >
          </div>
        {/if}
      {/if}
    </CleanupSection>
  {/if}

  {#if stage2 && show('s2')}
    <CleanupSection
      always={!!only}
      id="changes"
      jp="書誌"
      title={STAGE_NAMES[2]}
      summary={changes ? `${n(changes.total)} shown by the filter` : ''}
      testid="cleanup-changes"
    >
      <div class="flex flex-wrap items-center gap-2">
        <label class="flex items-center gap-2 text-sm">
          Show
          <select
            class="c-input"
            bind:value={changesState}
            on:change={() => loadChanges(0)}
            data-testid="cleanup-changes-state"
          >
            <option value="proposed">To write</option>
            <option value="applied">Written</option>
            <option value="undone">Put back</option>
            <option value="skipped">Skipped</option>
            <option value="">All</option>
          </select>
        </label>
        <label class="flex items-center gap-2 text-sm">
          Field
          <select
            class="c-input"
            bind:value={changesField}
            on:change={() => loadChanges(0)}
            data-testid="cleanup-changes-field"
          >
            <option value="">All fields</option>
            {#each FIELDS as f (f)}
              <option value={f}>{fieldLabel(f)}</option>
            {/each}
          </select>
        </label>
        <label class="flex items-center gap-2 text-sm">
          Kind
          <select
            class="c-input"
            bind:value={changesClass}
            on:change={() => loadChanges(0)}
            data-testid="cleanup-changes-class"
          >
            <option value="auto">Written automatically</option>
            <option value="review">For review</option>
            <option value="">Both</option>
          </select>
        </label>
        <button class="c-btn c-btn-ghost" on:click={() => loadChanges(changesOffset)}
          >Refresh</button
        >
      </div>
      {#if changes}
        {#if changes.items.length === 0}
          <p class="text-sm text-c-muted">None.</p>
        {:else}
          <p class="text-sm text-c-muted">
            {n(changesOffset + 1)}–{n(changesOffset + changes.items.length)} of {n(changes.total)}
          </p>
          <ul class="flex flex-col gap-2">
            {#each changes.items as item (item.id)}
              <FieldRow {item} />
            {/each}
          </ul>
          <div class="flex gap-2">
            <button
              class="c-btn c-btn-secondary"
              disabled={changesOffset === 0}
              on:click={() => loadChanges(Math.max(0, changesOffset - 50))}>Previous</button
            >
            <button
              class="c-btn c-btn-secondary"
              disabled={changesOffset + changes.items.length >= changes.total}
              on:click={() => loadChanges(changesOffset + 50)}>Next</button
            >
          </div>
        {/if}
      {/if}
    </CleanupSection>
  {/if}

  {#if stage3 && api && show('s3')}
    <CleanupSection
      always={!!only}
      id="stage3"
      jp="本文重複"
      title={STAGE_NAMES[3]}
      summary={status.stage3?.progress?.phase === 'done'
        ? `${n(status.stage3.progress.toRemove)} to remove · ${n(status.stage3.progress.review)} for review`
        : ''}
      testid="cleanup-stage3"
    >
      <Stage3Lists {api} on:changed={refresh} />
    </CleanupSection>
  {/if}

  {#if api && show('titles')}
    <CleanupSection
      always={!!only}
      alone
      id="title-fits"
      jp="題名の短縮"
      title="Shortened titles"
      testid="cleanup-title-fits"
    >
      <TitleFits {api} />
    </CleanupSection>
  {/if}

  {#if show('review')}
    <CleanupSection
      always={!!only}
      alone
      id="review"
      jp="確認待ち"
      title="Review"
      summary={reviewError
        ? 'could not be loaded'
        : !review
          ? ''
          : review.total > 0
            ? `${n(review.total)} to look at`
            : 'nothing to review'}
      testid="cleanup-review"
    >
      {#if reviewError}
        <p class="c-notice text-sm" role="alert" data-testid="cleanup-review-error">
          The list could not be loaded: {reviewError}
        </p>
        <div>
          <button class="c-btn c-btn-secondary" on:click={() => loadReview()}>Try again</button>
        </div>
      {:else if !review}
        <p class="text-sm text-c-muted">Loading…</p>
      {:else if review.total === 0}
        <p class="text-sm text-c-muted" data-testid="cleanup-review-empty">
          Nothing to review. A change a step was not sure of waits here for your answer; pairs of
          copies with the same text are answered in the lists of “{STAGE_NAMES[3]}”.
        </p>
      {:else}
        <p class="max-w-prose text-sm text-c-muted">
          Optional: nothing waits for these. Apply does what the row proposes, in a later batch;
          Keep as is leaves the book as it is.
        </p>
        <p class="text-sm text-c-muted" data-testid="cleanup-review-range">
          {n(reviewOffset + 1)}–{n(reviewOffset + review.items.length)} of {n(review.total)}
        </p>
        <ul class="flex flex-col gap-2">
          {#each review.items as item (item.id)}
            <li class="flex flex-col gap-2">
              {#if rowKind(item, item.stage) === 'field'}
                <FieldRow {item} />
              {:else}
                <CopyRow {item} />
              {/if}
              <div class="flex gap-2">
                <button class="c-btn c-btn-secondary" on:click={() => decide(item, 'apply')}
                  >Apply</button
                >
                <button class="c-btn c-btn-secondary" on:click={() => decide(item, 'keep')}
                  >Keep as is</button
                >
              </div>
            </li>
          {/each}
        </ul>
        {#if review.total > review.items.length}
          <div class="flex gap-2">
            <button
              class="c-btn c-btn-secondary"
              disabled={reviewOffset === 0}
              data-testid="cleanup-review-previous"
              on:click={() => loadReview(Math.max(0, reviewOffset - 50))}>Previous</button
            >
            <button
              class="c-btn c-btn-secondary"
              disabled={reviewOffset + review.items.length >= review.total}
              data-testid="cleanup-review-next"
              on:click={() => loadReview(reviewOffset + 50)}>Next</button
            >
          </div>
        {/if}
      {/if}
    </CleanupSection>
  {/if}

  {#if show('changes')}
    <CleanupSection
      always={!!only}
      alone
      id="batches"
      jp="一括処理"
      title="Batches"
      summary={batchTotal ? `${n(batchTotal)}` : 'none yet'}
      testid="cleanup-batches-section"
    >
      {#if api}
        <CleanupBatches
          {api}
          {batches}
          total={batchTotal}
          offset={batchOffset}
          newest={newestBatches}
          on:changed={refresh}
          on:page={(e) => batchPage(e.detail)}
        />
      {/if}
    </CleanupSection>
  {/if}

  {#if only === null || only === 's1' || only === 's2' || only === 's3'}
    <CleanupSection
      always={!!only}
      id="spot"
      jp="抜き取り検査"
      title="Your check of a sample"
      testid="cleanup-spot"
    >
      <p class="max-w-prose text-sm text-c-muted">
        Optional: 30 random changes that were made, to look at by hand.
      </p>
      <div class="flex flex-wrap gap-2">
        {#if stage2 && !only}
          <label class="flex items-center gap-2 text-sm">
            Stage
            <select
              class="c-input"
              bind:value={spotStage}
              on:change={() => (spot = null)}
              data-testid="cleanup-spot-stage"
            >
              <option value={1}>1 · {STAGE_NAMES[1]}</option>
              <option value={2}>2 · {STAGE_NAMES[2]}</option>
              {#if stage3}<option value={3}>3 · {STAGE_NAMES[3]}</option>{/if}
            </select>
          </label>
        {/if}
        <button class="c-btn c-btn-secondary" on:click={loadSpot}
          >{spot
            ? 'Show 30 others'
            : spotStage === 2
              ? 'Show 30 random written changes'
              : 'Show 30 random removed copies'}</button
        >
        {#if spot}
          <button
            class="c-btn c-btn-ghost"
            data-testid="cleanup-spot-hide"
            on:click={() => (spot = null)}>Hide</button
          >
        {/if}
      </div>
      {#if spot}
        {#if spot.length === 0}
          <p class="text-sm text-c-muted">
            {spotStage === 2 ? 'Nothing written yet.' : 'Nothing removed yet.'}
          </p>
        {:else}
          <ul class="flex flex-col gap-2">
            {#each spot as item (item.id)}
              {#if spotStage === 2}
                <FieldRow {item} />
              {:else}
                <CopyRow {item} />
              {/if}
            {/each}
          </ul>
        {/if}
      {/if}
    </CleanupSection>
  {/if}
  {#if only === 's1' && stage1}
    {#if precisionLine(stage1)}
      <StepBlock title="Can it be trusted?">
        <StepCheck ok={true} text={precisionLine(stage1) ?? ''} />
      </StepBlock>
    {/if}
    <StepBlock title="Its switch">
      <StepSwitch
        label={STAGE_WORDS[1].name}
        value={stage1.mode}
        testid="cleanup-stage-1"
        options={[
          { value: 'off', label: 'Off', what: STAGE_WORDS[1].m[0] },
          { value: 'analyse', label: 'Preview', what: STAGE_WORDS[1].m[1] },
          { value: 'on', label: 'On', what: STAGE_WORDS[1].m[2] }
        ]}
        on:pick={(e) => stage1 && setMode(stage1, asMode(e.detail))}
      />
      <p class="text-sm text-c-muted">{NEW_BOOKS_EITHER_WAY}</p>
    </StepBlock>
    {#if stage1.mode !== 'off'}
      <StepBlock title="Run it again">
        <StepTool title="Run again over every book" what={STAGE_WORDS[1].again}>
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            data-testid="cleanup-analyse-again"
            on:click={() => analyseAgain(1)}>Run again</button
          >
        </StepTool>
      </StepBlock>
    {/if}
    {#if stage1Lines(stage1).length}
      <details class="text-sm" data-testid="cleanup-details-1">
        <summary class="cursor-pointer"
          >Every number of this step ({n(stage1Lines(stage1).length)})</summary
        >
        {#each stage1Lines(stage1) as line}<p class="mt-1">{line}</p>{/each}
      </details>
    {/if}
  {/if}
  {#if only === 's2' && stage2}
    {#if stage2GateSummary(gate) || (labelsError && stage2.mode !== 'off')}
      <StepBlock title="Can it be trusted?">
        {#if stage2GateSummary(gate)}
          <StepCheck
            ok={gate.every((row) => row.ok !== false)}
            text={stage2GateSummary(gate) ?? ''}
          />
          <StepList name="Checked on the labeled books" testid="cleanup-gate">
            <p class="text-sm text-c-muted">
              Labeled books are books whose right answers were checked by hand. Before this step may
              write a field, it must get that field right on them at least as often as the bar says.
            </p>
            <ul class="flex flex-col text-sm">
              {#each gate as row (row.label)}
                <li
                  class="flex flex-wrap justify-between gap-x-4 border-b py-1"
                  style="border-color: var(--c-line)"
                >
                  <span>{row.label}</span>
                  <span>
                    <b>{row.right}</b> right{row.calibre ? ` · Calibre now ${row.calibre}` : ''}
                    {#if row.bar}<span class="text-c-muted"> · needs {row.bar}</span>{/if}
                    {#if row.ok !== null}
                      <span> {row.ok ? '✓ passes' : '✗ held back'}</span>
                    {/if}
                  </span>
                </li>
              {/each}
            </ul>
          </StepList>
        {:else}
          <StepCheck
            ok={false}
            text="The labeled books can’t be read ({labelsError}): titles and authors stay held."
          />
        {/if}
      </StepBlock>
    {/if}
    <StepBlock title="Its switch">
      <StepSwitch
        label={STAGE_WORDS[2].name}
        value={stage2.mode}
        testid="cleanup-stage-2"
        options={[
          { value: 'off', label: 'Off', what: STAGE_WORDS[2].m[0] },
          { value: 'analyse', label: 'Preview', what: STAGE_WORDS[2].m[1] },
          { value: 'on', label: 'On', what: STAGE_WORDS[2].m[2] }
        ]}
        on:pick={(e) => stage2 && setMode(stage2, asMode(e.detail))}
      />
      <p class="text-sm text-c-muted">{NEW_BOOKS_EITHER_WAY}</p>
    </StepBlock>
    {#if stage2.mode !== 'off'}
      <StepBlock title="Run it again">
        <StepTool title="Run again over every book" what={STAGE_WORDS[2].again}>
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            data-testid="cleanup-analyse-again-2"
            on:click={() => analyseAgain(2)}>Run again</button
          >
        </StepTool>
      </StepBlock>
    {/if}
    {#if stage2Lines(stage2).length + stage2CountLines(status.stage2).length}
      <details class="text-sm" data-testid="cleanup-details-2">
        <summary class="cursor-pointer"
          >Every number of this step ({n(
            stage2Lines(stage2).length + stage2CountLines(status.stage2).length
          )})</summary
        >
        {#each stage2Lines(stage2) as line}
          <p class="mt-1" data-testid="cleanup-stage-2-line">{line}</p>
        {/each}
        {#each stage2CountLines(status.stage2) as line}
          <p class="mt-1" data-testid="cleanup-counts-2">{line}</p>
        {/each}
      </details>
    {/if}
  {/if}
  {#if only === 's3' && stage3}
    {#if gate3 || stage3GateSummary(gate3)}
      <StepBlock title="Can it be trusted?">
        <StepCheck
          ok={gate3?.passed !== false}
          text={stage3GateSummary(gate3) ??
            (gate3?.passed
              ? 'The measured pairs and the labeled books come out right.'
              : 'Not passed.')}
        />
        {#if gate3}
          <StepList
            name="Checked on the measured pairs and the labeled books"
            testid="cleanup-gate-3"
          >
            {#each gateLines(gate3) as line}<p class="text-sm">{line}</p>{/each}
            {#each gate3.problems as problem}<p class="text-sm font-bold">{problem}</p>{/each}
          </StepList>
        {/if}
      </StepBlock>
    {/if}
    <StepBlock title="Its switch">
      <StepSwitch
        label={STAGE_WORDS[3].name}
        value={stage3.mode}
        testid="cleanup-stage-3"
        options={[
          { value: 'off', label: 'Off', what: STAGE_WORDS[3].m[0] },
          { value: 'analyse', label: 'Preview', what: STAGE_WORDS[3].m[1] },
          { value: 'on', label: 'On', what: STAGE_WORDS[3].m[2] }
        ]}
        on:pick={(e) => stage3 && setMode(stage3, asMode(e.detail))}
      />
      <p class="text-sm text-c-muted">{NEW_BOOKS_EITHER_WAY}</p>
    </StepBlock>
    {#if stage3.mode !== 'off'}
      <StepBlock title="Run it again">
        <StepTool title="Run again over every book" what={STAGE_WORDS[3].again}>
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            data-testid="cleanup-analyse-again-3"
            on:click={() => analyseAgain(3)}>Run again</button
          >
        </StepTool>
      </StepBlock>
    {/if}
    <details class="text-sm" data-testid="cleanup-stage-3-analysis">
      <summary class="cursor-pointer">Every number of this step</summary>
      {#if precisionLine(stage3)}
        <p class="mt-1">
          {precisionLine(stage3)?.replace('pairs still identical', 'pairs’ files unchanged')}
        </p>
      {/if}
      {#each stage3Lines(stage3, status.stage3) as line}
        <p class="mt-1" data-testid="cleanup-stage-3-line">{line}</p>
      {/each}
    </details>
  {/if}
{/if}
