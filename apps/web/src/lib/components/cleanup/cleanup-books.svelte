<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One Calibre library's cleanup page (the redesign approved 2026-12-25): the daily run first,
   * with its stages as a strip and each stage's steps under it; then what needs the user, the
   * jobs outside the run, and the safety records. Looks only: every switch, list and action is
   * the card's own (cleanup-library.svelte and the cards, shown one piece at a time in a panel).
   */
  import { onDestroy, onMount } from 'svelte';
  import ArrivalsCard from '$lib/components/cleanup/cleanup-arrivals.svelte';
  import CleanupLibrary from '$lib/components/cleanup/cleanup-library.svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import { type ArrivalsStatus } from '$lib/cleanup/arrivals-text';
  import {
    type CleanupApi,
    type CleanupLibrarySummary,
    type CleanupStatus
  } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { heldOf, stopsOf, type StopNote } from '$lib/cleanup/page-notes';
  import { STEP, stagesOf, type RunStage } from '$lib/cleanup/run-steps';
  import {
    dayAt,
    rowResult,
    rowTime,
    runningLines,
    runView,
    sizeText,
    stageResult,
    stageTime,
    type RunDetail
  } from '$lib/cleanup/run-view';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { LibraryApiError } from '$lib/library/api';

  /** This library's client (CleanupApi.withLibrary). */
  export let api: CleanupApi;
  export let library: CleanupLibrarySummary;
  /** The primary library's client: the move by language is run from it for every library. */
  export let primaryApi: CleanupApi;
  /** Every library of the cleanup (the names of the libraries books move to). */
  export let libraries: CleanupLibrarySummary[] = [];

  const POLL_MS = 5000;
  const SLOW_MS = 60_000;
  const DETAIL_MS = 30_000;

  let status: CleanupStatus | null = null;
  let arrivals: ArrivalsStatus | null = null;
  let detail: RunDetail | null = null;
  let detailAt = 0;
  let loadError = '';
  let actionError = '';
  let busy = false;
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  let now = Date.now();

  /** What waits for the user, each with the step that explains it. */
  interface Need {
    step: string;
    count: number;
    title: string;
    until: string;
  }
  let needs: Need[] = [];
  let guesses = 0;
  let settleMinutes: number | null = null;
  let scheduleTime = '';
  /** The safety rows' right-hand figures. */
  let safety: Record<string, string> = {};

  /** The stage whose steps are open under the strip (null: none). */
  let openStage: number | null = null;
  /** The panel that is open: a step, a safety record, the run's switch or a list of the run. */
  let panel: {
    kind: 'step' | 'safety' | 'switch' | 'lists';
    key: string;
    lists?: string[];
  } | null = null;

  $: rules = library.rules;
  $: converts = arrivals?.pairs.some((p) => p.convert) ?? false;
  $: stages = stagesOf({
    stages: rules.stages,
    passes: rules.passes,
    primary: library.primary,
    converts,
    langMove: rules.passes
  });
  $: view = arrivals ? runView(arrivals, stages, detail, now) : null;
  $: lines = view?.at ? runningLines(stages, view.at) : null;
  $: report = arrivals?.last?.report ?? null;
  // A stage's and step's results are the last finished run's; while a run works they are the
  // running run's own, as far as it got.
  $: lastDetail = !view?.running && detail && detail.id === arrivals?.last?.id ? detail : null;
  $: stops = stopsOf(status, arrivals);
  $: held = heldOf(status);
  $: failing = (status?.checks ?? []).filter((c) => c.required && !c.ok);
  $: other = ['sp', 'fm', 'ef', 'ocr'].filter((id) => id === 'ocr' || rules.passes);
  $: manga = libraries.find((l) => !l.primary && l.rules.passes && l.id !== library.id);
  $: stepName = (id: string) =>
    id === 'mv' && manga ? `Move manga to ${manga.name}` : (STEP[id]?.n ?? id);
  $: stepWhat = (id: string) =>
    id === 'scan' && settleMinutes
      ? STEP.scan.w.replace('for a while', `for ${n(settleMinutes)} minutes`)
      : (STEP[id]?.w ?? '');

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
      const [s, a] = await Promise.all([api.status(), rules.arrivals ? api.arrivals() : null]);
      if (destroyed) return;
      status = s;
      arrivals = a;
      now = Date.now();
      loadError = s.available ? '' : `The library cleanup is off on the server: ${s.error ?? ''}`;
      void loadDetail();
    } catch (err) {
      if (!destroyed) loadError = describe(err);
    }
    if (!destroyed)
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState !== 'hidden' ? POLL_MS : POLL_MS * 6
      );
  }

  /** The run's own record: once per finished run, and slowly while a run works. */
  async function loadDetail() {
    const id = arrivals?.run?.id ?? arrivals?.last?.id ?? null;
    if (id === null) return;
    const fresh = detail?.id === id && (!arrivals?.run || Date.now() - detailAt < DETAIL_MS);
    if (fresh) return;
    detailAt = Date.now();
    try {
      detail = await api.arrivalsRunDetail(id);
    } catch {
      // An older server has no such answer: the results it would give are left out.
      if (detail?.id !== id) detail = null;
    }
  }

  const total = async (
    ask: () => Promise<unknown>,
    pick: (r: never) => unknown
  ): Promise<number> => {
    try {
      const v = pick((await ask()) as never);
      return typeof v === 'number' && Number.isFinite(v) ? v : 0;
    } catch {
      return 0;
    }
  };
  const sumOf = (o: unknown): number =>
    o && typeof o === 'object'
      ? Object.values(o as Record<string, unknown>).reduce(
          (a: number, v) => a + (typeof v === 'number' ? v : 0),
          0
        )
      : 0;

  /** The slower figures: what waits for the user and the safety rows. */
  async function loadSlow() {
    if (destroyed) return;
    clearTimeout(slowTimer);
    const passes = rules.passes;
    const has3 = rules.stages.includes(3);
    const [pairs3, moveHeld, langReview, editions, seriesPairs, nearCopies, review, fits] =
      await Promise.all([
        has3
          ? total(
              () => api.stage3Pairs('review', { limit: 1 }),
              (r: { total: number }) => r.total
            )
          : 0,
        passes && library.primary
          ? total(
              () => api.moveHeld(null, 0, 1),
              (r: { total: number }) => r.total
            )
          : 0,
        passes
          ? total(
              () => primaryApi.langMoveReview(null, 0, 1),
              (r: { total: number }) => r.total
            )
          : 0,
        passes
          ? total(
              () => api.sharedIdsEditions(0, 1),
              (r: { total: number }) => r.total
            )
          : 0,
        passes
          ? total(
              () => api.seriesPairs(),
              (r: { progress?: { counts?: { review?: number } } }) => r.progress?.counts?.review
            )
          : 0,
        passes
          ? total(
              () => api.formatsBooks('review', null, 0, 1),
              (r: { total: number }) => r.total
            )
          : 0,
        total(
          () => api.review(),
          (r: { total: number }) => r.total
        ),
        total(
          () => api.titleFits(0, 1),
          (r: { total: number }) => r.total
        )
      ]);
    if (destroyed) return;
    guesses = review;
    needs = [
      {
        step: 'compare',
        count: arrivals?.reviews ?? 0,
        title: 'New books to look at',
        until: 'Until you decide, they are not added.'
      },
      {
        step: 's3',
        count: pairs3,
        title: 'Same text: which copy stays?',
        until: 'Until you decide, both copies stay.'
      },
      {
        step: 'mv',
        count: moveHeld,
        title: 'Manga held back',
        until: 'Until you decide, they stay in this library.'
      },
      {
        step: 'lm',
        count: library.primary ? langReview : 0,
        title: 'Books that may be English',
        until: 'Until you decide, they stay in their library.'
      },
      {
        step: 'sid',
        count: editions,
        title: 'Two editions sharing an id',
        until: 'Until you choose, both books keep the id.'
      },
      {
        step: 'sp',
        count: seriesPairs,
        title: 'Series under two names',
        until: 'Until you decide, they stay two series.'
      },
      {
        step: 'fm',
        count: nearCopies,
        title: 'Near copies of EPUB books',
        until: 'Until you decide, both books stay.'
      }
    ].filter((x) => x.count > 0);

    const next: Record<string, string> = {};
    if (fits) next.titles = `${n(fits)} ${fits === 1 ? 'title' : 'titles'}`;
    try {
      const b = (await api.batches()).batches.find((x) => x.finishedAt);
      next.changes = b?.finishedAt ? `Last: ${dayAt(b.finishedAt)}` : 'None yet';
    } catch {
      // Left blank.
    }
    if (library.primary)
      try {
        const q = (await api.quarantine()) as unknown as { bytes?: number };
        if (typeof q.bytes === 'number') next.kept = `${sizeText(q.bytes)} kept`;
      } catch {
        // Left blank.
      }
    else if (passes)
      try {
        const t = (await api.trash()) as unknown as {
          folders?: { entries?: number; bytes?: number }[];
        };
        const books = (t.folders ?? []).reduce((a, f) => a + (f.entries ?? 0), 0);
        const bytes = (t.folders ?? []).reduce((a, f) => a + (f.bytes ?? 0), 0);
        next.kept = books
          ? `${n(books)} removed ${books === 1 ? 'book' : 'books'} (${sizeText(bytes)})`
          : 'Nothing kept now';
      } catch {
        // Left blank.
      }
    try {
      const s = (await api.settings()).settings as unknown as {
        arrivals?: { settleMinutes?: number; time?: string };
      };
      settleMinutes = s.arrivals?.settleMinutes ?? null;
      scheduleTime = s.arrivals?.time ?? '';
    } catch {
      // The sentence stays general.
    }
    if (destroyed) return;
    safety = next;
    slowTimer = setTimeout(
      () => void loadSlow(),
      document.visibilityState !== 'hidden' ? SLOW_MS : SLOW_MS * 6
    );
  }

  onMount(async () => {
    await refresh();
    void loadSlow();
  });
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
    clearTimeout(slowTimer);
  });

  async function act(fn: () => Promise<unknown>) {
    actionError = '';
    busy = true;
    try {
      await fn();
      await refresh();
    } catch (err) {
      actionError = describe(err);
    } finally {
      busy = false;
    }
  }

  async function runNow() {
    if (!arrivals) return;
    const ok = await confirmDestructive({
      title: 'Run now?',
      message: [
        `Starts the daily run now instead of waiting${scheduleTime ? ` for ${scheduleTime}` : ''}. It does exactly what the scheduled run does.`,
        ...(arrivals.mode === 'analyse'
          ? ['Adding new books is in Preview: the run lists what it would add and adds nothing.']
          : [])
      ],
      confirmLabel: 'Run now',
      irreversible: false
    });
    if (ok) await act(() => api.arrivalsRunNow());
  }

  async function stopRun() {
    const ok = await confirmDestructive({
      title: 'Stop the run?',
      message: [
        'The run stops after the step it is on. Books it already added stay added; the next run picks up the rest.'
      ],
      confirmLabel: 'Stop the run',
      irreversible: false
    });
    if (ok) await act(() => api.arrivalsStop());
  }

  async function resume(stop: StopNote) {
    const r = stop.resume;
    if (!r) return;
    await act(() =>
      r.kind === 'run'
        ? api.arrivalsResume()
        : r.kind === 'stage'
          ? api.resumeStage(r.stage)
          : r.kind === 'field'
            ? api.resumeField(r.stage, r.field)
            : Promise.all(r.sites.map((site) => api.resumeSite(site)))
    );
  }

  const MODE_WORD: Record<string, string> = { off: 'Off', analyse: 'Preview', on: 'On' };

  /** Where a stage stands while a run works: done, the one it is on, or not reached yet. */
  function stageState(i: number): 'done' | 'cur' | 'todo' {
    if (!view?.running || !view.at) return 'done';
    return i < view.at.stage ? 'done' : i === view.at.stage ? 'cur' : 'todo';
  }
  function rowState(i: number, j: number): 'done' | 'cur' | 'todo' {
    const s = stageState(i);
    if (s !== 'cur' || !view?.at) return s;
    return j < view.at.row ? 'done' : j === view.at.row ? 'cur' : 'todo';
  }

  function stageLine(g: RunStage, i: number): string {
    const s = stageState(i);
    if (s === 'todo') return 'not yet';
    if (s === 'cur' && view?.at)
      return `step ${view.at.row + 1} of ${g.steps.length}${view.progress ? ` · ${view.progress}` : ''}`;
    if (view?.running) return stageTime(g, arrivals?.run?.times) || 'done';
    return stageResult(g, report, lastDetail);
  }

  function rowLine(id: string, i: number, j: number): string {
    const s = rowState(i, j);
    if (s === 'todo') return 'not yet';
    if (s === 'cur')
      return [view?.at?.part || 'working', view?.progress ?? ''].filter(Boolean).join(' · ');
    if (view?.running) return rowTime(id, arrivals?.run?.times) || 'done';
    return [rowResult(id, report, lastDetail), rowTime(id, lastDetail?.times)]
      .filter(Boolean)
      .join(' · ');
  }

  function stageNote(g: RunStage): string {
    const stopped = stops.filter((x) => g.steps.includes(x.step)).length;
    if (stopped) return `${n(stopped)} stopped, needs you`;
    const h = g.steps.filter((id) => held[id]).length;
    return h ? `${n(h)} held by a check` : '';
  }

  const TILE_LISTS: Record<string, string[]> = {
    added: ['added', 'new'],
    copies: ['identical', 'duplicate'],
    look: ['reviews', 'chosen'],
    failed: ['failed']
  };
  const TILE_TITLES: Record<string, string> = {
    added: 'Added to Calibre',
    copies: 'Copies of books you have, not added',
    look: 'Left for you to decide',
    failed: 'Failed'
  };

  /** The pieces of the arrivals card a run-only step shows (null: the step is a card's own). */
  const RUN_PIECES: Record<string, string[]> = {
    scan: ['pairs', 'not_imported', 'waiting'],
    archives: ['archives'],
    convert: ['pictures'],
    identify: [],
    compare: ['reviews', 'chosen', 'identical', 'duplicate', 'better'],
    add: ['added', 'new', 'hand', 'too_long', 'removed', 'batches'],
    language: [],
    check: ['report']
  };

  const SAFETY: { key: string; title: string; what: string }[] = [
    {
      key: 'checks',
      title: 'Safety checks',
      what: 'Checked before every batch of changes. If one fails, nothing is written to Calibre until it passes.'
    },
    {
      key: 'changes',
      title: 'Changes made',
      what: 'Every batch written to Calibre, newest first. Each can be opened and undone.'
    },
    {
      key: 'runs',
      title: 'Daily runs',
      what: 'Every run, with what it added, skipped and left for you.'
    },
    {
      key: 'kept',
      title: 'Removed books, kept for a while',
      what: 'A removed copy is kept for a while before it is deleted for good.'
    },
    {
      key: 'titles',
      title: 'Shortened titles',
      what: 'Titles cut to fit Calibre’s folder names, with the title as it was.'
    },
    {
      key: 'once',
      title: 'Finished one-time jobs',
      what: 'A repair that ran once and whose cause is fixed. Kept as a record.'
    }
  ];
  $: safetyRows = SAFETY.filter(
    (r) =>
      (r.key !== 'runs' || rules.arrivals) &&
      (r.key !== 'kept' || rules.passes || library.primary) &&
      (r.key !== 'once' || rules.passes) &&
      (r.key !== 'titles' || safety.titles)
  );
  $: safetyFigure = (key: string): string =>
    key === 'checks'
      ? failing.length
        ? `${n(failing.length)} of ${n(status?.checks.length ?? 0)} ${failing.length === 1 ? 'fails' : 'fail'}`
        : `All ${n(status?.checks.length ?? 0)} pass`
      : key === 'runs'
        ? (arrivals?.run ?? arrivals?.last)
          ? `Run ${arrivals?.run?.id ?? arrivals?.last?.id}`
          : 'None yet'
        : (safety[key] ?? '');

  $: panelTitle = !panel
    ? ''
    : panel.kind === 'step'
      ? stepName(panel.key)
      : panel.kind === 'switch'
        ? 'Adding new books'
        : panel.kind === 'lists'
          ? (TILE_TITLES[panel.key] ?? '')
          : (SAFETY.find((r) => r.key === panel?.key)?.title ?? 'Best guesses you can check');
  $: panelLast =
    panel?.kind === 'step' && !view?.running
      ? [rowResult(panel.key, report, lastDetail), rowTime(panel.key, lastDetail?.times)]
          .filter(Boolean)
          .join(' · ')
      : '';
</script>

{#if loadError && !status}
  <p class="c-notice mt-6" role="alert">{loadError}</p>
{:else if !status}
  <p class="c-rule-text mt-6 text-sm text-c-muted">Loading…</p>
{:else if !rules.arrivals}
  <!-- A library whose language has no rules: stage 1 and the safety checks, as they were. -->
  <CleanupLibrary {api} primary={library.primary} />
{:else}
  <div class="cb" data-testid="cleanup-books">
    {#if loadError}<p class="c-notice" role="alert">{loadError}</p>{/if}
    {#if actionError}<p class="c-notice font-bold" role="alert">{actionError}</p>{/if}

    {#if failing.length || !status.sidecar.online}
      <div class="cb-alert" role="alert" data-testid="cleanup-not-writing">
        <b>Nothing is being written to Calibre.</b>
        <span>
          {failing.length
            ? failing.length === 1
              ? `This safety check does not pass: “${failing[0].label}”.`
              : `${n(failing.length)} safety checks do not pass, the first: “${failing[0].label}”.`
            : 'The helper that writes to Calibre is not running.'}
          Reading books is not affected. Writing starts again by itself when the check passes.
        </span>
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          on:click={() => (panel = { kind: 'safety', key: 'checks' })}>See the checks</button
        >
      </div>
    {/if}

    {#if stops.length}
      <section class="cb-stops" role="alert" aria-label="Stopped until you act">
        <h2 class="cb-sublabel">Stopped until you act</h2>
        {#each stops as stop (stop.key)}
          <div class="cb-stop" data-testid="cleanup-stop">
            <div>
              <b>{stop.title}</b>
              {#if stop.detail}<span>{stop.detail}</span>{/if}
            </div>
            <div class="cb-acts">
              {#if stop.resume}
                <button
                  class="c-btn c-btn-primary c-btn-sm"
                  disabled={busy}
                  on:click={() => resume(stop)}>{stop.resumeLabel}</button
                >
              {/if}
              {#if stop.step !== 'run'}
                <button
                  class="c-btn c-btn-ghost c-btn-sm"
                  on:click={() => (panel = { kind: 'step', key: stop.step })}
                  >Open the step ›</button
                >
              {/if}
            </div>
          </div>
        {/each}
      </section>
    {/if}

    {#if arrivals && view}
      <section class="c-tile cb-hero" aria-label="Daily run" data-testid="cleanup-daily-run">
        <div class="cb-hhead">
          <h2 class="font-mincho text-xl font-bold">Daily run</h2>
          <span class="cb-grow"></span>
          <button
            class="c-btn c-btn-ghost c-btn-sm"
            on:click={() => (panel = { kind: 'switch', key: 'switch' })}
            data-testid="cleanup-run-switch"
            >Adds new books: {MODE_WORD[arrivals.mode] ?? arrivals.mode}</button
          >
          {#if view.running}
            <button
              class="c-btn c-btn-secondary"
              disabled={busy}
              on:click={stopRun}
              data-testid="cleanup-run-stop">Stop the run</button
            >
          {:else if arrivals.mode !== 'off'}
            <button
              class="c-btn c-btn-primary"
              disabled={busy}
              on:click={runNow}
              data-testid="cleanup-run-now">Run now</button
            >
          {/if}
        </div>

        <div class="cb-status" class:is-run={view.running} class:is-bad={view.bad}>
          <span class="cb-ic" aria-hidden="true">{view.running ? '…' : view.bad ? '!' : '✓'}</span>
          <div class="cb-statustext">
            {#if view.running && lines}
              <b data-testid="cleanup-run-head">{view.head} · {lines.stage}</b>
              <span class="cb-sub" data-testid="cleanup-run-step"
                >{lines.step}{view.sub ? ` · ${view.sub}` : ''}</span
              >
              {#if view.fraction !== null}
                <div
                  class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
                  role="progressbar"
                  aria-label="The run's steps done"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.floor(view.fraction * 100)}
                >
                  <div class="h-full bg-c-fill" style="width: {view.fraction * 100}%" />
                </div>
              {/if}
              {#if view.before}<span class="cb-sub">{view.before}</span>{/if}
            {:else}
              <b data-testid="cleanup-run-head">{view.head}</b>
              <span class="cb-sub">{view.sub}</span>
            {/if}
            {#if arrivals.otherRun}
              <span class="cb-sub"
                >Another library’s run (run {arrivals.otherRun.id}) is working now; this library’s
                run starts after it.</span
              >
            {/if}
            {#if arrivals.importProblem && arrivals.mode !== 'off'}
              <span class="cb-sub"
                >The download folder is not being read: {arrivals.importProblem}. Books added in
                Calibre are still checked.</span
              >
            {/if}
          </div>
        </div>

        <div class="cb-lab"><span>{view.tilesLabel}</span></div>
        <div class="cb-figs">
          {#each view.tiles as t (t.key)}
            {#if t.count}
              <button
                class="cb-fig"
                class:is-act={t.key === 'look'}
                on:click={() => (panel = { kind: 'lists', key: t.key, lists: TILE_LISTS[t.key] })}
                data-testid="cleanup-tile-{t.key}"
              >
                <b>{n(t.count)}</b><span>{t.label}</span><em>See them ›</em>
              </button>
            {:else}
              <div class="cb-fig is-zero" data-testid="cleanup-tile-{t.key}">
                <b>0</b><span>{t.label}</span><em aria-hidden="true">&nbsp;</em>
              </div>
            {/if}
          {/each}
        </div>

        <div class="cb-lab">
          <span>{view.running ? 'This run, stage by stage' : 'The run, stage by stage'}</span>
          <span class="cb-sub">Select a stage to see its steps</span>
        </div>
        <div class="cb-strip" style="--cb-stages: {stages.length}">
          {#each stages as g, i (g.n)}
            <button
              class="cb-stg is-{stageState(i)}"
              aria-expanded={openStage === i}
              on:click={() => (openStage = openStage === i ? null : i)}
              data-testid="cleanup-stage-{i + 1}"
            >
              <span class="cb-dot">{stageState(i) === 'done' ? '✓' : i + 1}</span>
              <span class="cb-tx">
                <span class="cb-nm">{g.n}</span>
                <span class="cb-rs">{stageLine(g, i) || '\u00a0'}</span>
                {#if stageNote(g)}<span class="cb-at">{stageNote(g)}</span>{/if}
              </span>
            </button>
          {/each}
        </div>

        {#if openStage !== null && stages[openStage]}
          <div class="cb-spanel" role="region" aria-label={stages[openStage].n}>
            <div class="cb-ph">
              <div>
                <h3 class="font-bold">Stage {openStage + 1} · {stages[openStage].n}</h3>
                <p class="cb-sub">
                  {stages[openStage].d}{!view.running &&
                  stageTime(stages[openStage], lastDetail?.times)
                    ? ` Took ${stageTime(stages[openStage], lastDetail?.times)}.`
                    : ''}
                </p>
              </div>
              <button
                class="c-btn c-btn-ghost c-btn-icon"
                aria-label="Close this stage"
                on:click={() => (openStage = null)}>✕</button
              >
            </div>
            {#each stages[openStage].steps as id, j (id)}
              <button
                class="cb-sr is-{rowState(openStage, j)}"
                on:click={() => (panel = { kind: 'step', key: id })}
                data-testid="cleanup-step-{id}"
              >
                <span class="cb-srmain">
                  <span class="cb-nm">{stepName(id)}</span>
                  <span class="cb-w">{stepWhat(id).split('. ')[0].replace(/\.$/, '')}.</span>
                </span>
                <span class="cb-v">
                  {rowLine(id, openStage, j)}
                  {#if stops.some((x) => x.step === id)}
                    <span class="cb-tag is-bad">stopped, needs you</span>
                  {:else if held[id]}
                    <span class="cb-tag">held by a check</span>
                  {/if}
                  {#if needs.find((x) => x.step === id)}
                    <span class="cb-tag"
                      >{n(needs.find((x) => x.step === id)?.count ?? 0)} wait for you</span
                    >
                  {/if}
                </span>
                <span class="cb-chev" aria-hidden="true">›</span>
              </button>
            {/each}
          </div>
        {/if}
      </section>
    {/if}

    <section aria-label="Needs you" data-testid="cleanup-needs">
      <div class="cb-sh">
        <h2 class="font-mincho text-xl font-bold">Needs you</h2>
        {#if needs.length}
          <p class="cb-sub">
            {needs.length === 1
              ? '1 question waits for you. It does not hold up the daily run, and it says what stays as it is until you decide.'
              : `${n(needs.length)} questions wait for you. None of them holds up the daily run; each says what stays as it is until you decide.`}
          </p>
        {/if}
      </div>
      {#if !needs.length && !guesses}
        <div class="c-tile cb-empty">
          <b>Nothing waits for you</b>The cleanup needs no decision from you in this library.
        </div>
      {:else}
        {#if needs.length}
          <div class="cb-inbox">
            {#each needs as need (need.step)}
              <button
                class="cb-ibx"
                on:click={() => (panel = { kind: 'step', key: need.step })}
                data-testid="cleanup-need-{need.step}"
              >
                <b>{n(need.count)}</b>
                <span><span>{need.title}</span><small>{need.until}</small></span>
              </button>
            {/each}
          </div>
        {/if}
        {#if guesses}
          <button
            class="cb-opt"
            on:click={() => (panel = { kind: 'safety', key: 'review' })}
            data-testid="cleanup-guesses"
          >
            <span
              ><b>Optional:</b>
              {n(guesses)} best guesses you can check. The cleanup already used its best guess for each.
              Nothing waits for these.</span
            >
            <span class="cb-chev" aria-hidden="true">›</span>
          </button>
        {/if}
      {/if}
    </section>

    {#if other.length}
      <section aria-label="Jobs outside the daily run">
        <div class="cb-sh">
          <h2 class="font-mincho text-xl font-bold">Jobs outside the daily run</h2>
          <p class="cb-sub">
            They work on books you already have, at their own pace, and never hold up the daily run.
          </p>
        </div>
        <div class="c-tile cb-rows">
          {#each other as id (id)}
            <button
              class="cb-srow"
              on:click={() => (panel = { kind: 'step', key: id })}
              data-testid="cleanup-job-{id}"
            >
              <span class="cb-srmain">
                <span class="cb-nm">{stepName(id)}</span>
                <span class="cb-w">{stepWhat(id)}</span>
              </span>
              <span class="cb-chev" aria-hidden="true">›</span>
            </button>
          {/each}
        </div>
      </section>
    {/if}

    <section aria-label="Safety and history">
      <div class="cb-sh">
        <h2 class="font-mincho text-xl font-bold">Safety and history</h2>
        <p class="cb-sub">
          What protects your library, and a record of what was done. Nothing here needs you.
        </p>
      </div>
      <div class="c-tile cb-rows">
        {#each safetyRows as r (r.key)}
          <button
            class="cb-srow"
            on:click={() => (panel = { kind: 'safety', key: r.key })}
            data-testid="cleanup-safety-{r.key}"
          >
            <span class="cb-srmain">
              <span class="cb-nm">{r.title}</span>
              <span class="cb-w">{r.what}</span>
            </span>
            <span class="cb-v" class:is-bad={r.key === 'checks' && failing.length > 0}
              >{safetyFigure(r.key)}</span
            >
            <span class="cb-chev" aria-hidden="true">›</span>
          </button>
        {/each}
      </div>
    </section>
  </div>

  {#if panel}
    <Modal
      title={panelTitle}
      subtitle={library.name}
      size="xl"
      placement="side"
      testid="cleanup-panel"
      on:close={() => {
        panel = null;
        void refresh();
        void loadSlow();
      }}
    >
      <div class="cb-panel">
        {#if panel.kind === 'step'}
          <p class="cb-what">{stepWhat(panel.key)}</p>
          {#if panelLast}
            <div class="cb-block">
              <h4>In the last run</h4>
              <p class="cb-big">{panelLast}</p>
            </div>
          {/if}
          {#each stops.filter((x) => x.step === panel?.key) as stop (stop.key)}
            <div class="cb-stop">
              <div>
                <b>{stop.title}</b>{#if stop.detail}<span>{stop.detail}</span>{/if}
              </div>
              {#if stop.resume}
                <div class="cb-acts">
                  <button
                    class="c-btn c-btn-primary c-btn-sm"
                    disabled={busy}
                    on:click={() => resume(stop)}>{stop.resumeLabel}</button
                  >
                </div>
              {/if}
            </div>
          {/each}
          {#if RUN_PIECES[panel.key]}
            {#if RUN_PIECES[panel.key].length}
              <ArrivalsCard {api} only={RUN_PIECES[panel.key]} />
            {:else}
              <p class="cb-sub">
                This step has no list and no switch of its own: it is part of the daily run.
              </p>
            {/if}
          {:else if panel.key === 'lm'}
            {#if !library.primary}
              <p class="cb-sub">
                This step is run from the first library and reads every library’s books.
              </p>
            {/if}
            <CleanupLibrary api={primaryApi} primary only="lm" />
          {:else}
            <CleanupLibrary
              {api}
              primary={library.primary}
              only={panel.key === 'ef' ? 'once' : panel.key}
            />
          {/if}
        {:else if panel.kind === 'switch'}
          <p class="cb-what">
            Whether the daily run adds new books to Calibre. Preview looks through the folder and
            lists what it would add; On adds them and fills in their details.
          </p>
          <ArrivalsCard {api} only={['switch', 'pairs']} />
        {:else if panel.kind === 'lists'}
          <ArrivalsCard {api} only={panel.lists ?? []} />
        {:else if panel.key === 'runs'}
          <ArrivalsCard {api} only={['runs', 'report']} />
        {:else}
          <CleanupLibrary {api} primary={library.primary} only={panel.key} />
        {/if}
      </div>
    </Modal>
  {/if}
{/if}

<style>
  .cb {
    display: flex;
    flex-direction: column;
    gap: 1.75rem;
    margin-top: 1.25rem;
  }
  .cb-sub {
    color: var(--c-muted);
    font-size: 0.875rem;
  }
  .cb-grow {
    flex: 1;
  }
  .cb-alert,
  .cb-stop {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 1rem;
    border: var(--c-border-width) solid var(--c-danger);
    border-radius: 10px;
    padding: 0.75rem 1rem;
    background: var(--c-raised);
  }
  .cb-alert span,
  .cb-stop > div:first-child {
    flex: 1 1 18rem;
    min-width: 0;
  }
  .cb-stop > div:first-child {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }
  .cb-stop span {
    color: var(--c-muted);
    font-size: 0.875rem;
  }
  .cb-stops {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .cb-sublabel {
    color: var(--c-danger);
    font-size: 0.8rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .cb-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .cb-hero {
    display: flex;
    flex-direction: column;
    gap: 0.9rem;
    border-radius: 10px;
    padding: 1rem;
  }
  .cb-hhead {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }
  .cb-status {
    display: flex;
    gap: 0.75rem;
    align-items: flex-start;
    border-radius: 10px;
    padding: 0.75rem 0.9rem;
    background: var(--c-tint);
  }
  .cb-status.is-bad {
    outline: var(--c-border-width) solid var(--c-danger);
  }
  .cb-ic {
    display: grid;
    place-items: center;
    flex: none;
    width: 1.75rem;
    height: 1.75rem;
    border-radius: 999px;
    background: var(--c-sel-bg);
    color: var(--c-sel-ink);
    font-weight: 700;
  }
  .cb-status.is-bad .cb-ic {
    background: var(--c-danger);
    color: var(--c-danger-ink);
  }
  .cb-statustext {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 0.3rem;
    min-width: 0;
  }
  .cb-lab {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.25rem 1rem;
    font-size: 0.875rem;
    font-weight: 700;
  }
  .cb-lab .cb-sub {
    font-weight: 400;
  }
  .cb-figs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.5rem;
  }
  .cb-fig {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 0.6rem 0.75rem;
    text-align: left;
    background: var(--c-raised);
  }
  .cb-fig b {
    font-size: 1.6rem;
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
  }
  .cb-fig span {
    font-size: 0.875rem;
  }
  .cb-fig em {
    color: var(--c-link);
    font-size: 0.8rem;
    font-style: normal;
  }
  .cb-fig.is-zero {
    color: var(--c-muted);
  }
  .cb-fig.is-act {
    border-color: var(--c-seal);
  }
  button.cb-fig:hover,
  .cb-stg:hover,
  .cb-sr:hover,
  .cb-srow:hover,
  .cb-ibx:hover,
  .cb-opt:hover {
    background: var(--c-tint);
  }
  .cb-strip {
    display: grid;
    grid-template-columns: repeat(var(--cb-stages), minmax(0, 1fr));
    gap: 0.4rem;
  }
  .cb-stg {
    display: flex;
    gap: 0.5rem;
    align-items: flex-start;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 0.55rem 0.6rem;
    min-height: 5.25rem;
    text-align: left;
    background: var(--c-raised);
  }
  .cb-stg[aria-expanded='true'] {
    border-color: var(--c-line-strong);
    background: var(--c-tint);
  }
  .cb-stg.is-cur {
    border-color: var(--c-fill);
  }
  .cb-stg.is-todo {
    color: var(--c-muted);
  }
  .cb-dot {
    display: grid;
    place-items: center;
    flex: none;
    width: 1.4rem;
    height: 1.4rem;
    border-radius: 999px;
    background: var(--c-count-bg);
    color: var(--c-count-ink);
    font-size: 0.8rem;
    font-weight: 700;
  }
  .cb-stg.is-cur .cb-dot {
    background: var(--c-fill);
    color: #fff;
  }
  .cb-tx,
  .cb-srmain {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
    min-width: 0;
  }
  .cb-srmain {
    flex: 1;
  }
  .cb-nm {
    font-weight: 700;
  }
  .cb-stg .cb-nm {
    font-size: 0.9rem;
    line-height: 1.25;
  }
  .cb-rs,
  .cb-w {
    color: var(--c-muted);
    font-size: 0.825rem;
  }
  .cb-at {
    color: var(--c-danger);
    font-size: 0.8rem;
    font-weight: 700;
  }
  .cb-spanel {
    display: flex;
    flex-direction: column;
    border: var(--c-border-width) solid var(--c-line-strong);
    border-radius: 10px;
    overflow: hidden;
  }
  .cb-ph {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.75rem 0.9rem;
    background: var(--c-tint);
  }
  .cb-sr,
  .cb-srow {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    border-top: var(--c-border-width) solid var(--c-line);
    padding: 0.7rem 0.9rem;
    min-height: var(--c-btn-h, 3rem);
    width: 100%;
    text-align: left;
  }
  .cb-rows > .cb-srow:first-child {
    border-top: 0;
  }
  .cb-rows {
    border-radius: 10px;
    overflow: hidden;
    padding: 0;
  }
  .cb-sr.is-todo {
    color: var(--c-muted);
  }
  .cb-sr.is-cur {
    box-shadow: inset 3px 0 0 var(--c-fill);
  }
  .cb-v {
    display: flex;
    flex: 0 1 44%;
    flex-direction: column;
    align-items: flex-end;
    gap: 0.2rem;
    font-size: 0.875rem;
    text-align: right;
  }
  .cb-v.is-bad {
    color: var(--c-danger);
    font-weight: 700;
  }
  .cb-tag {
    border-radius: 999px;
    padding: 0.05rem 0.5rem;
    background: var(--c-count-bg);
    color: var(--c-count-ink);
    font-size: 0.75rem;
  }
  .cb-tag.is-bad {
    background: var(--c-danger);
    color: var(--c-danger-ink);
  }
  .cb-chev {
    flex: none;
    color: var(--c-muted);
  }
  .cb-sh {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    margin-bottom: 0.6rem;
  }
  .cb-empty {
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    border-radius: 10px;
    padding: 1rem;
    color: var(--c-muted);
  }
  .cb-empty b {
    color: var(--c-ink);
  }
  .cb-inbox {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr));
    gap: 0.5rem;
  }
  .cb-ibx {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    border: var(--c-border-width) solid var(--c-seal);
    border-radius: 10px;
    padding: 0.65rem 0.8rem;
    text-align: left;
    background: var(--c-raised);
  }
  .cb-ibx > b {
    min-width: 3ch;
    font-size: 1.4rem;
    font-variant-numeric: tabular-nums;
  }
  .cb-ibx > span {
    display: flex;
    flex-direction: column;
    font-weight: 700;
  }
  .cb-ibx small {
    color: var(--c-muted);
    font-weight: 400;
  }
  .cb-opt {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    margin-top: 0.5rem;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 0.65rem 0.8rem;
    width: 100%;
    text-align: left;
    font-size: 0.875rem;
  }
  .cb-panel {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
  .cb-what {
    max-width: 65ch;
  }
  .cb-block h4 {
    color: var(--c-muted);
    font-size: 0.8rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .cb-big {
    font-size: 1.1rem;
    font-weight: 700;
  }
  @media (max-width: 760px) {
    .cb-figs {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .cb-strip {
      grid-template-columns: 1fr;
    }
    .cb-stg {
      min-height: 0;
    }
    .cb-sr,
    .cb-srow {
      flex-wrap: wrap;
    }
    .cb-v {
      flex: 1 1 100%;
      align-items: flex-start;
      text-align: left;
    }
  }
</style>
