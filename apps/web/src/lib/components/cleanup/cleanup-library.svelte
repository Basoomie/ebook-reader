<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One Calibre library's cleanup, one piece at a time: what a panel of /cleanup shows for the
   * library its api names (the cleanup pages' redesign, 2026-12-27; the approved prototype's
   * `stepPage`, `decidePanel` and safety panels).
   *
   * `only` names the piece: a step ('s1'…'s5', 'inherit', 'mv', 'lm', 'fm', 'ocr', a link step),
   * or 'checks', 'changes', 'review', 'titles', 'kept', 'once', 'ef'. The steps “Identical
   * files”, “Same text in other files” and “Details from the book’s own file” are drawn here;
   * every other piece is its own component. With `question` a step's panel is only its question
   * (“Same text: which copy stays?” and the questions of the moves and conversions).
   *
   * Without `only` (a library whose language has no daily run) every piece the library has is
   * shown in turn under its name, each drawn by this same component.
   *
   * The page records decisions only; the helper beside Calibre does the writing. It asks the
   * server again every few seconds while open.
   */
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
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
  import Review from '$lib/components/cleanup/cleanup-review.svelte';
  import SafetyChecks from '$lib/components/cleanup/cleanup-safety-checks.svelte';
  import SafetyChanges from '$lib/components/cleanup/cleanup-safety-changes.svelte';
  import ProposalList from '$lib/components/cleanup/cleanup-proposal-list.svelte';
  import GateTable from '$lib/components/cleanup/cleanup-gate-table.svelte';
  import StepWork from '$lib/components/cleanup/cleanup-step-work.svelte';
  import StepBlock from '$lib/components/cleanup/step/step-block.svelte';
  import StepCheck from '$lib/components/cleanup/step/step-check.svelte';
  import StepHint from '$lib/components/cleanup/step/step-hint.svelte';
  import StepList from '$lib/components/cleanup/step/step-list.svelte';
  import StepMore from '$lib/components/cleanup/step/step-more.svelte';
  import StepNote from '$lib/components/cleanup/step/step-note.svelte';
  import StepStats from '$lib/components/cleanup/step/step-stats.svelte';
  import StepSwitch from '$lib/components/cleanup/step/step-switch.svelte';
  import StepTech from '$lib/components/cleanup/step/step-tech.svelte';
  import StepTool from '$lib/components/cleanup/step/step-tool.svelte';
  import { stage2GateSummary, stage3GateSummary } from '$lib/cleanup/cleanup-card-text';
  import {
    type CleanupApi,
    type CleanupStage,
    type CleanupStatus,
    type StageMode
  } from '$lib/cleanup/cleanup-api';
  import {
    changeLists,
    gateRows,
    stage2ApplyProgress,
    stage2CountLines,
    stage2Lines,
    stage2Progress
  } from '$lib/cleanup/stage2-text';
  import {
    n,
    precisionLine,
    applyProgress,
    stage1Lines,
    stage1Progress,
    type ProgressBar
  } from '$lib/cleanup/cleanup-text';
  import {
    copyLists,
    gateLines,
    pairQuestion,
    pictureLibrary,
    stage3ApplyProgress,
    stage3Lines,
    stage3Took,
    stage3Progress
  } from '$lib/cleanup/stage3-text';
  import { heldOf, stopsOf, type StopNote } from '$lib/cleanup/page-notes';
  import {
    AGAIN_NEW_BOOKS,
    NEW_BOOKS_EITHER_WAY,
    STEP,
    STEP_AGAIN,
    STEP_SWITCH
  } from '$lib/cleanup/run-steps';
  import { askAgain, askSwitch } from '$lib/cleanup/step-ask';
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
  import { plainChecks } from '$lib/cleanup/check-names';

  const POLL_MS = 5000;

  /** This library's client (CleanupApi.withLibrary). */
  export let api: CleanupApi;
  /** The primary library (japanese-library): the moves and the safety folder are its pieces. */
  export let primary = true;
  /** The piece to show (see above); null: every piece in turn. */
  export let only: string | null = null;
  /** Only the step's question (opened from "Needs you"). */
  export let question = false;
  /**
   * The status, given by the same component one level up when it shows every piece in turn: a
   * piece then asks the server nothing itself, and draws its own stop notes (alone in a panel,
   * the page draws them above it).
   */
  export let feed: CleanupStatus | null | undefined = undefined;
  /** The moves' names with the real libraries' names ({ mv, lm }); without: the general names. */
  export let stepNames: Record<string, string> = {};
  /** The line under the panel's title, for the pieces that have one (read by the panel). */
  export let subtitle = '';

  const dispatch = createEventDispatcher<{ refresh: void }>();
  const asMode = (v: string) => v as StageMode;
  const switchOptions = (step: string) => [
    { value: 'off', label: 'Off', what: STEP_SWITCH[step][0] },
    { value: 'analyse', label: 'Preview', what: STEP_SWITCH[step][1] ?? '' },
    { value: 'on', label: 'On', what: STEP_SWITCH[step][2] ?? '' }
  ];
  const againWhat = (step: string) => `${STEP_AGAIN[step][1]} ${AGAIN_NEW_BOOKS}`;

  /**
   * A step's waiting line for its panel. The server's "Preview: nothing is changed in Calibre"
   * is left out: the switch says what Preview does, and for new books it is not true.
   */
  const standing = (w: string | null | undefined, stage: CleanupStage) =>
    w && stage.mode !== 'off' && !stage.pauseReason && !w.startsWith('Preview')
      ? stepWords(plainChecks(w, status?.checks ?? []))
      : '';

  /** A waiting sentence with the safety checks named as the page names them. */
  $: plain = (w: string) => stepWords(plainChecks(w, status?.checks ?? []));

  /**
   * The server's waiting sentences name the steps by number and its helpers by their program
   * names: here they get the page's own names.
   */
  const STAGE_STEP: Record<string, string> = { 1: 's1', 2: 's2', 3: 's3', 4: 's4', 5: 's5' };
  function stepWords(text: string): string {
    return text
      .replace(
        /The fetch container is not running \(or has no token yet\)/g,
        'The program that asks the stores is not running'
      )
      .replace(/\bthe fetch container\b/gi, 'the program that asks the stores')
      .replace(
        /\bstage ([1-5])(?:'s|’s)? (?:own )?(?:analysis(?: of the library)?(?: and AI check)?|gate on the labeled books)/g,
        (_m, k: string) => `“${STEP[STAGE_STEP[k]].n}”`
      )
      .replace(/\bstage ([1-5])\b/g, (_m, k: string) => `“${STEP[STAGE_STEP[k]].n}”`);
  }

  /** The totals of the two steps that remove copies. */
  function removalStats(
    counts: Record<string, number>,
    preview: boolean
  ): { n: string; label: string }[] {
    const out = [
      { n: n(counts.applied ?? 0), label: 'copies removed' },
      {
        n: n((counts.proposed ?? 0) + (counts.queued ?? 0)),
        label: preview ? 'listed, not removed' : 'left to remove'
      }
    ];
    if (counts.skipped) out.push({ n: n(counts.skipped), label: 'skipped' });
    if (counts.undone) out.push({ n: n(counts.undone), label: 'brought back' });
    return out;
  }

  /** What “Details from the book’s own file” wrote, per field, and the files it couldn't read. */
  function writtenStats(
    s: CleanupStatus['stage2'],
    stage: CleanupStage
  ): { n: string; label: string }[] {
    const written = (field: string) =>
      (s?.counts ?? [])
        .filter((c) => c.field === field && c.state === 'applied')
        .reduce((a, c) => a + c.n, 0);
    const unreadable = Number((stage.progress as { readErrors?: number })?.readErrors ?? 0);
    return [
      { n: written('title'), label: 'titles written' },
      { n: written('authors'), label: 'author lists written' },
      { n: written('cover'), label: 'covers written' },
      { n: unreadable, label: unreadable === 1 ? 'file unreadable' : 'files unreadable' }
    ]
      .filter((x) => x.n > 0)
      .map((x) => ({ n: n(x.n), label: x.label }));
  }

  let status: CleanupStatus | null = null;
  let loadError = '';
  let actionError = '';
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The gate's bars, from the settings (for the table). */
  let gateBars: { title: number; margin: number; authors: number } | null = null;
  /** Days a removed copy is kept in the safety folder (the server's setting); null: not known. */
  let keepDays: number | null = null;

  $: embedded = feed !== undefined;
  $: if (feed) status = feed;
  $: stages = status?.stages ?? [];
  $: stage1 = stages.find((s) => s.stage === 1);
  // A library whose language has no rules has “Identical files” and the safety pieces only (an
  // older server sends no rules: every step as before).
  $: rules = status?.rules ?? null;
  $: ruled = (k: number) => !rules || rules.stages.includes(k);
  $: stage2 = stages.find((s) => s.stage === 2 && s.built && ruled(2));
  $: stage3 = stages.find((s) => s.stage === 3 && s.built && ruled(3));
  $: stage4 = stages.find((s) => s.stage === 4 && s.built && ruled(4));
  $: stage5 = stages.find((s) => s.stage === 5 && s.built && ruled(5));
  $: stage4Japanese = isEn4Status(status?.stage4) ? null : (status?.stage4 ?? null);
  $: passes = !rules || rules.passes;
  $: arrivals = !rules || rules.arrivals;
  // Recomputed on every poll (status is replaced), so the time left follows the pace.
  $: bars1 = [
    stage1 ? stage1Progress(stage1, Date.now()) : null,
    status && stage1?.mode === 'on'
      ? applyProgress(status.stage1.counts, status.stage1.pace, Date.now())
      : null
  ].filter((b): b is ProgressBar => b !== null);
  $: bars2 = [
    stage2 ? stage2Progress(stage2, Date.now()) : null,
    stage2 ? stage2ApplyProgress(stage2, status?.stage2, Date.now()) : null
  ].filter((b): b is ProgressBar => b !== null);
  $: bars3 = [
    stage3 ? stage3Progress(stage3, status?.stage3, Date.now()) : null,
    stage3 ? stage3ApplyProgress(status?.stage3, stage3, Date.now()) : null
  ].filter((b): b is ProgressBar => b !== null);
  $: gate3 = status?.stage3?.gate ?? null;
  $: gate = stage2 ? gateRows(stage2, gateBars) : [];
  $: labelsError = (stage2?.precision as { labelsError?: string | null } | undefined)?.labelsError;
  $: toRemove = Number((stage1?.progress as { toRemove?: number } | undefined)?.toRemove ?? 0);
  // Most of the library's books are picture books: its copies are told by their pages.
  $: p3 = status?.stage3?.progress ?? null;
  $: pictures = pictureLibrary(p3, status?.target?.present);
  $: tech3 = stage3
    ? [
        precisionLine(stage3)?.replace('pairs still identical', 'pairs’ files unchanged') ?? '',
        ...stage3Lines(stage3, status?.stage3),
        ...gateLines(gate3),
        ...(gate3?.problems ?? [])
      ].filter(Boolean)
    : [];
  // "Run it again" names how long the last look over every book took, once one is measured.
  $: took3 = p3 ? stage3Took(p3) : null;
  $: again3Cost = took3
    ? `Reads the text of every book again. The last time took ${took3}; the library stays usable.`
    : STEP_AGAIN.s3[1];
  $: again3 = `${again3Cost} ${AGAIN_NEW_BOOKS}`;
  $: tech2 = stage2 ? [...stage2Lines(stage2), ...stage2CountLines(status?.stage2)] : [];

  // Every piece in turn: the pieces this library has, under their names.
  const SAFE_NAMES: Record<string, string> = {
    review: 'Best guesses you can check',
    titles: 'Shortened titles',
    kept: 'Removed books, kept for a while',
    once: 'Finished one-time jobs',
    checks: 'Safety checks',
    changes: 'Changes made'
  };
  $: pieces = !status
    ? []
    : [
        's1',
        stage3 ? 's3' : '',
        passes ? 'inherit' : '',
        stage2 ? 's2' : '',
        stage4 ? 's4' : '',
        ...(stage4 && passes ? ['wv', 'sid', 'links', 'sl', 'rdb', 'bl', 'bm', 'sp'] : []),
        stage5 ? 's5' : '',
        primary && passes ? 'mv' : '',
        primary && passes ? 'lm' : '',
        passes ? 'fm' : '',
        'ocr',
        passes || primary ? 'kept' : '',
        passes ? 'once' : '',
        'review',
        'titles',
        'checks',
        'changes'
      ].filter(Boolean);

  // Alone in a panel the page draws these above the piece; in turn, the piece draws its own.
  $: stops = embedded && only ? stopsOf(status, null).filter((s) => s.step === only) : [];
  $: held = embedded && only ? (heldOf(status)[only] ?? []) : [];

  onMount(async () => {
    // In turn with the other pieces, the status is given: nothing to ask for.
    if (!embedded) await refresh();
    if (only === 's1' || only === 's2' || only === 's3') void loadSettings();
  });

  async function loadSettings() {
    try {
      const s = (await api.settings()).settings;
      const g = s.gate;
      gateBars = {
        title: g.fieldPercent.title ?? g.defaultPercent,
        margin: g.marginPoints,
        authors: g.fieldPercent.authors ?? g.defaultPercent
      };
      keepDays = s.disk?.quarantineKeepDays ?? null;
    } catch {
      gateBars = null;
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
    if (embedded) {
      dispatch('refresh');
      return;
    }
    clearTimeout(timer);
    try {
      const s = await api.status();
      if (destroyed) return;
      status = s;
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

  async function setMode(stage: CleanupStage, mode: StageMode) {
    if (!api || stage.mode === mode) return;
    actionError = '';
    // Off and Preview ask with the step's own sentence; On keeps its question with the numbers.
    if (mode !== 'on' && !(await askSwitch(`s${stage.stage}`, mode))) return;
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
      const review = c?.held ?? c?.labeledWrong ?? 0;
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

  async function analyseAgain(stage = 1) {
    if (!api) return;
    actionError = '';
    // The question says what the tool's own line says (stage 3: with the last look's duration).
    if (!(await askAgain(`s${stage}`, stage === 3 && took3 ? again3Cost : undefined))) return;
    try {
      await api.analyseAgain(stage);
      await refresh();
    } catch (err) {
      actionError = describe(err);
    }
  }

  /** "Resume" of a stop note this piece draws itself: asks first, like the page's own. */
  async function resumeStop(stop: StopNote) {
    const r = stop.resume;
    if (!r) return;
    const ok = await confirmDestructive({
      title: `${stop.resumeLabel}?`,
      message: [`${stop.title}.${stop.detail ? ` ${stop.detail}` : ''}`],
      confirmLabel: stop.resumeLabel,
      irreversible: false
    });
    if (!ok) return;
    actionError = '';
    try {
      if (r.kind === 'stage') await api.resumeStage(r.stage);
      else if (r.kind === 'field') await api.resumeField(r.stage, r.field);
      else if (r.kind === 'sites') await Promise.all(r.sites.map((site) => api.resumeSite(site)));
      await refresh();
    } catch (err) {
      actionError = describe(err);
    }
  }
</script>

{#if loadError && !status}
  <p class="c-notice" role="alert">{loadError}</p>
{:else if !status}
  <p class="cl-wait">Loading…</p>
{:else if only === null}
  <!-- Every piece in turn (a library without the daily run). -->
  {#if loadError}<p class="c-notice" role="alert">{loadError}</p>{/if}
  <div class="cl-all" data-testid="cleanup-status">
    {#each pieces as key (key)}
      <section class="cl-piece" data-testid="cleanup-piece-{key}">
        <h3>{STEP[key]?.n ?? SAFE_NAMES[key] ?? key}</h3>
        {#if STEP[key]?.w}<p class="cl-sub">{STEP[key].w}</p>{/if}
        <svelte:self {api} {primary} only={key} feed={status} on:refresh={refresh} />
      </section>
    {/each}
    {#if arrivals}<ArrivalsCard {api} />{/if}
    {#if rules?.note}
      <StepHint testid="cleanup-no-rules">{rules.note}.</StepHint>
    {/if}
  </div>
{:else}
  {#if loadError}<p class="c-notice" role="alert">{loadError}</p>{/if}
  {#if actionError}<p class="c-notice" role="alert">{actionError}</p>{/if}
  {#each stops as stop (stop.key)}
    <StepNote text="{stop.title}. {stop.detail}">
      {#if stop.resume}
        <button class="c-btn c-btn-primary c-btn-sm" on:click={() => resumeStop(stop)}
          >{stop.resumeLabel}</button
        >
      {/if}
    </StepNote>
  {/each}
  {#if held.length}
    <StepNote kind="held" title="Held by a check" text={held.join(' ')} />
  {/if}

  {#if only === 's1' && stage1}
    <StepWork bars={bars1} text={standing(status.waiting, stage1)} testid="cleanup-progress" />
    <StepBlock title="All your books so far" testid="cleanup-counts">
      <StepStats items={removalStats(status.stage1.counts, stage1.mode === 'analyse')} />
    </StepBlock>
    <StepBlock title="Its lists" testid="cleanup-found">
      {#each copyLists(stage1.mode === 'analyse') as c (c.state)}
        <ProposalList
          {api}
          stage={1}
          state={c.state}
          name={c.name}
          step={STEP.s1.n}
          {keepDays}
          testid="cleanup-found-{c.state}"
        />
      {/each}
      {#if status.stage1.counts.applied}
        <StepMore count={1}>
          <ProposalList
            {api}
            stage={1}
            spot
            name="A random 30 of the removed copies, to check by eye"
            step={STEP.s1.n}
            {keepDays}
            testid="cleanup-spot"
          />
        </StepMore>
      {/if}
    </StepBlock>
    {#if precisionLine(stage1)}
      <StepBlock title="Can it be trusted?">
        <StepCheck ok={true} text={precisionLine(stage1) ?? ''} />
      </StepBlock>
    {/if}
    <StepBlock title="Its switch">
      <StepSwitch
        label={STEP.s1.n}
        value={stage1.mode}
        testid="cleanup-stage-1"
        options={switchOptions('s1')}
        on:pick={(e) => stage1 && setMode(stage1, asMode(e.detail))}
      />
      <StepHint>{NEW_BOOKS_EITHER_WAY}</StepHint>
    </StepBlock>
    <StepBlock title="Run it again">
      <StepTool title={STEP_AGAIN.s1[0]} what={againWhat('s1')}>
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          data-testid="cleanup-analyse-again"
          disabled={bars1.length > 0}
          on:click={() => analyseAgain(1)}>{bars1.length ? 'Working…' : STEP_AGAIN.s1[0]}</button
        >
      </StepTool>
    </StepBlock>
    {#if stage1Lines(stage1).length}
      <StepTech lines={stage1Lines(stage1)} testid="cleanup-details-1" />
    {/if}
  {:else if only === 's2' && stage2}
    <StepWork
      bars={bars2}
      text={standing(status.stage2?.waiting, stage2)}
      testid="cleanup-progress-2"
    />
    {#if writtenStats(status.stage2, stage2).length}
      <StepBlock title="All your books so far" testid="cleanup-counts-2">
        <StepStats items={writtenStats(status.stage2, stage2)} />
      </StepBlock>
    {/if}
    <StepBlock title="Its lists" testid="cleanup-changes">
      {#each changeLists(stage2.mode === 'analyse') as c (c.state)}
        <ProposalList
          {api}
          stage={2}
          state={c.state}
          name={c.name}
          step={STEP.s2.n}
          testid="cleanup-changes-{c.state}"
        />
      {/each}
      {#if gate.length}
        <StepList name="Checked on the labeled books" step={STEP.s2.n} testid="cleanup-gate">
          <GateTable
            heads={['What is checked', 'Right', 'Needs at least', 'Calibre now']}
            rows={gate.map((row) => ({
              label: row.label,
              right: row.right,
              bar: row.bar.replace(/^≥ /, ''),
              ok: row.ok,
              more: [row.calibre ?? '']
            }))}
          />
        </StepList>
      {/if}
      <StepMore count={1}>
        <ProposalList
          {api}
          stage={2}
          spot
          name="A random 30 of the written changes, to check by eye"
          step={STEP.s2.n}
          testid="cleanup-spot"
        />
      </StepMore>
    </StepBlock>
    {#if stage2GateSummary(gate) || (labelsError && stage2.mode !== 'off')}
      <StepBlock title="Can it be trusted?">
        {#if stage2GateSummary(gate)}
          <StepCheck
            ok={gate.every((row) => row.ok !== false)}
            text={stage2GateSummary(gate) ?? ''}
          />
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
        label={STEP.s2.n}
        value={stage2.mode}
        testid="cleanup-stage-2"
        options={switchOptions('s2')}
        on:pick={(e) => stage2 && setMode(stage2, asMode(e.detail))}
      />
      <StepHint>{NEW_BOOKS_EITHER_WAY}</StepHint>
    </StepBlock>
    <StepBlock title="Run it again">
      <StepTool title={STEP_AGAIN.s2[0]} what={againWhat('s2')}>
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          data-testid="cleanup-analyse-again-2"
          disabled={bars2.length > 0}
          on:click={() => analyseAgain(2)}>{bars2.length ? 'Working…' : STEP_AGAIN.s2[0]}</button
        >
      </StepTool>
    </StepBlock>
    {#if tech2.length}
      <StepTech lines={tech2} testid="cleanup-details-2" />
    {/if}
  {:else if only === 's3' && stage3 && question}
    <Stage3Lists {api} {pictures} question on={stage3.mode === 'on'} on:changed={refresh} />
  {:else if only === 's3' && stage3}
    <StepWork
      bars={bars3}
      text={standing(status.stage3?.waiting, stage3)}
      testid="cleanup-progress-3"
    />
    {#if status.stage3}
      <StepBlock title="All your books so far" testid="cleanup-counts-3">
        <StepStats items={removalStats(status.stage3.counts, stage3.mode === 'analyse')} />
      </StepBlock>
    {/if}
    <Stage3Lists
      {api}
      {pictures}
      {keepDays}
      preview={stage3.mode === 'analyse'}
      on={stage3.mode === 'on'}
      on:changed={refresh}
    />
    {#if stage3GateSummary(gate3)}
      <StepBlock title="Can it be trusted?">
        <StepCheck ok={gate3?.passed !== false} text={stage3GateSummary(gate3) ?? ''} />
      </StepBlock>
    {/if}
    <StepBlock title="Its switch">
      <StepSwitch
        label={STEP.s3.n}
        value={stage3.mode}
        testid="cleanup-stage-3"
        options={switchOptions('s3')}
        on:pick={(e) => stage3 && setMode(stage3, asMode(e.detail))}
      />
      <StepHint>{NEW_BOOKS_EITHER_WAY}</StepHint>
    </StepBlock>
    <StepBlock title="Run it again">
      <StepTool title={STEP_AGAIN.s3[0]} what={again3}>
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          data-testid="cleanup-analyse-again-3"
          disabled={bars3.length > 0}
          on:click={() => analyseAgain(3)}>{bars3.length ? 'Working…' : STEP_AGAIN.s3[0]}</button
        >
      </StepTool>
    </StepBlock>
    {#if tech3.length}
      <StepTech lines={tech3} testid="cleanup-stage-3-analysis" />
    {/if}
  {:else if only === 's4' && stage4 && isEn4Status(status.stage4)}
    <!-- An English library's “Details from the stores”. -->
    <Stage4EnCard
      {api}
      stage={stage4}
      status={status.stage4}
      {setMode}
      {analyseAgain}
      {plain}
      on:changed={refresh}
    />
  {:else if only === 's4' && stage4}
    <Stage4Card
      {api}
      stage={stage4}
      status={stage4Japanese}
      {setMode}
      {analyseAgain}
      {plain}
      on:changed={refresh}
    />
  {:else if only === 's5' && stage5 && isEn5Status(status.stage5)}
    <!-- An English library's “Genres and tags”. -->
    <Stage5EnCard {api} stage={stage5} status={status.stage5} {setMode} {analyseAgain} {plain} />
  {:else if only === 's5' && stage5}
    <Stage5Card
      {api}
      stage={stage5}
      status={status.stage5 ?? null}
      {setMode}
      {analyseAgain}
      {plain}
      on:changed={refresh}
    />
  {:else if stage4 && passes && only === 'bm'}
    <BookmeterCard {api} />
  {:else if stage4 && passes && only === 'links'}
    <LinksCard {api} />
  {:else if stage4 && passes && only === 'bl'}
    <ListingsCard {api} />
  {:else if stage4 && passes && only === 'sp'}
    <SeriesPairsCard {api} {question} />
  {:else if stage4 && passes && only === 'rdb'}
    <RdbSeriesCard {api} />
  {:else if stage4 && passes && only === 'sid'}
    <SharedIdsCard {api} />
  {:else if stage4 && passes && only === 'sl'}
    <SeriesLinksCard {api} />
  {:else if stage4 && passes && only === 'wv'}
    <WrongVolumeCard {api} />
  {:else if only === 'mv' && primary && passes}
    <!-- The move goes from the primary library to the manga library: the primary's piece. -->
    <MoveCard {api} {question} {plain} name={stepNames.mv ?? STEP.mv.n} />
  {:else if only === 'lm' && primary && passes}
    <!-- From every library with the Japanese steps to the one English library: one piece, in
         the primary library's view. -->
    <LangMoveCard
      {api}
      {question}
      {plain}
      name={stepNames.lm ?? STEP.lm.n}
      moveName={stepNames.mv ?? STEP.mv.n}
    />
  {:else if only === 'fm' && passes}
    <FormatsCard {api} {question} />
  {:else if only === 'kept'}
    <!-- Calibre's trash is each library's own; the safety folder is one for every library, and
         the primary library's piece. -->
    {#if passes}<TrashCard {api} />{/if}
    {#if primary}<QuarantineCard {api} />{/if}
  {:else if only === 'ocr'}
    <OcrCard {api} />
  {:else if only === 'inherit' && passes}
    <InheritCard {api} />
  {:else if (only === 'once' || only === 'ef') && passes}
    <PlaceholdersCard {api} part={only === 'ef' ? 'epub' : 'placeholders'} />
  {:else if only === 'checks'}
    <SafetyChecks {api} {status} bind:subtitle />
  {:else if only === 'changes'}
    <SafetyChanges {api} {arrivals} bind:subtitle />
  {:else if only === 'titles'}
    <TitleFits {api} bind:subtitle />
  {:else if only === 'review'}
    <Review {api} bind:subtitle />
  {/if}
{/if}

<style>
  .cl-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
  .cl-all {
    display: flex;
    flex-direction: column;
    gap: 28px;
  }
  .cl-piece {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .cl-piece h3 {
    font-size: 17px;
    font-weight: 700;
  }
  .cl-sub {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
