<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One Calibre library's cleanup page (the redesign approved 2026-12-25): the daily run first,
   * with its stages as a strip and each stage's steps under it; then what needs the user, the
   * jobs outside the run, and the safety records, drawn as the prototype's `pageHTML`
   * (docs/design/prototype). Everything opens in the side panel (step/step-panel.svelte): the
   * daily run's own steps, tiles, question, switch and record are cleanup-arrivals*.svelte; every
   * other step's switch, lists and actions are the card's own (cleanup-library.svelte).
   */
  import { onDestroy, onMount } from 'svelte';
  import ArrivalsCard from '$lib/components/cleanup/cleanup-arrivals.svelte';
  import CleanupLibrary from '$lib/components/cleanup/cleanup-library.svelte';
  import Question from '$lib/components/cleanup/cleanup-arrivals-question.svelte';
  import Runs from '$lib/components/cleanup/cleanup-arrivals-runs.svelte';
  import Tile from '$lib/components/cleanup/cleanup-arrivals-tile.svelte';
  import StepBlock from '$lib/components/cleanup/step/step-block.svelte';
  import StepNote from '$lib/components/cleanup/step/step-note.svelte';
  import StepPanel from '$lib/components/cleanup/step/step-panel.svelte';
  import StepPill from '$lib/components/cleanup/step/step-pill.svelte';
  import {
    RUN_ONLY_STEPS,
    TILE_PANELS,
    pageAcross,
    stepOpens,
    tileSub,
    type ArrivalsStatus
  } from '$lib/cleanup/arrivals-text';
  import {
    type CleanupApi,
    type CleanupLibrarySummary,
    type CleanupStatus
  } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import { needsOf, type Need } from '$lib/cleanup/needs';
  import { heldOf, stopsOf, type StopNote } from '$lib/cleanup/page-notes';
  import { STEP, stagesOf, type RunStage } from '$lib/cleanup/run-steps';
  import {
    NO_STAGE,
    dayTime,
    dayWord,
    followStage,
    leadNumber,
    pickStage,
    rowResult,
    rowSoFar,
    rowTime,
    runningLines,
    runView,
    sizeText,
    stageResult,
    stageSoFar,
    stageTime,
    type RunDetail,
    type StageOpen
  } from '$lib/cleanup/run-view';
  import { checkName } from '$lib/cleanup/check-names';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { pagePath } from '$lib/data/env';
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

  let needs: Need[] = [];
  let guesses = 0;
  let settleMinutes: number | null = null;
  let scheduleTime = '';
  /** The safety rows' right-hand figures. */
  let safety: Record<string, string> = {};

  /** The stage whose steps are open under the strip, and whether it opened by itself. */
  let stageOpen: StageOpen = NO_STAGE;
  /** The setting "Open the working stage by itself"; null until the server said. */
  let autoOpen: boolean | null = null;
  /** The panel that is open: a step, a question, a safety record, the run's switch or a tile's books. */
  let panel: { kind: 'step' | 'question' | 'safety' | 'switch' | 'tile'; key: string } | null =
    null;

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
  // The working stage opens by itself and follows the run, unless the user chose during the run.
  $: if (view && autoOpen !== null)
    stageOpen = followStage(stageOpen, view.running && view.at ? view.at.stage : null, autoOpen);
  $: openStage = stageOpen.open !== null && stages[stageOpen.open] ? stageOpen.open : null;
  $: runDetail = view?.running && detail && detail.id === arrivals?.run?.id ? detail : null;
  $: shape = { pictures: converts, settleMinutes };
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
    void loadTiles(id);
    try {
      detail = await api.arrivalsRunDetail(id);
    } catch {
      // An older server has no such answer: the results it would give are left out.
      if (detail?.id !== id) detail = null;
    }
  }

  /** Per tile, the total of its panel's lists for one run (cleanup-arrivals-tile.svelte reads the same). */
  let tileTotals: { run: number; n: Record<string, number> } | null = null;
  async function loadTiles(run: number) {
    try {
      const found: Record<string, number> = {};
      for (const [key, def] of Object.entries(TILE_PANELS)) {
        const r = await pageAcross(def.lists, 0, 1, (list, o, l) =>
          api.arrivalsList(list, o, l, { run })
        );
        // A server that can't list one run's books answers every run's: its totals are not this run's.
        if (r.items.some((it) => it.run_id !== undefined && Number(it.run_id) !== run)) return;
        found[key] = r.total;
      }
      if (!destroyed) tileTotals = { run, n: found };
    } catch {
      // The tiles keep the run's own counts.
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
  /** The slower figures: what waits for the user and the safety rows. */
  async function loadSlow() {
    if (destroyed) return;
    clearTimeout(slowTimer);
    const passes = rules.passes;
    const [found, review, fits] = await Promise.all([
      needsOf(api, library, primaryApi, arrivals?.reviews ?? 0),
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
    needs = found;

    const next: Record<string, string> = {};
    if (fits) next.titles = `${n(fits)} ${fits === 1 ? 'title' : 'titles'}`;
    try {
      const b = (await api.batches()).batches.find((x) => x.finishedAt);
      next.changes = b?.finishedAt ? `Last: ${dayTime(b.finishedAt)}` : 'None yet';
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
    await loadSettings();
    if (destroyed) return;
    safety = next;
    slowTimer = setTimeout(
      () => void loadSlow(),
      document.visibilityState !== 'hidden' ? SLOW_MS : SLOW_MS * 6
    );
  }

  async function loadSettings() {
    try {
      const s = (await api.settings()).settings as unknown as {
        arrivals?: { settleMinutes?: number; time?: string; openWorkingStage?: boolean };
      };
      settleMinutes = s.arrivals?.settleMinutes ?? null;
      scheduleTime = s.arrivals?.time ?? '';
      // An older server has no such setting: it starts on.
      autoOpen = s.arrivals?.openWorkingStage ?? true;
    } catch {
      // The sentence stays general; the stage opens as the setting starts.
      autoOpen ??= true;
    }
  }

  onMount(async () => {
    await Promise.all([refresh(), loadSettings()]);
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

  /** Run now was accepted and the run has not started yet: the status has no word for that. */
  let asked = false;
  $: if (view?.running) asked = false;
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
    if (!ok) return;
    await act(() => api.arrivalsRunNow());
    asked = !actionError;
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
    const ok = await confirmDestructive({
      title: `${stop.resumeLabel}?`,
      message: [`${stop.title}.${stop.detail ? ` ${stop.detail}` : ''}`],
      confirmLabel: stop.resumeLabel,
      irreversible: false
    });
    if (!ok) return;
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
  // These four are reactive on purpose: the template calls them with only a stage or a row, so
  // as plain functions their lines would not follow the run or its record when those arrive.
  $: stageState = (i: number): 'done' | 'cur' | 'todo' => {
    if (!view?.running || !view.at) return 'done';
    return i < view.at.stage ? 'done' : i === view.at.stage ? 'cur' : 'todo';
  };
  $: rowState = (i: number, j: number): 'done' | 'cur' | 'todo' => {
    const s = stageState(i);
    if (s !== 'cur' || !view?.at) return s;
    return j < view.at.row ? 'done' : j === view.at.row ? 'cur' : 'todo';
  };

  $: stageLine = (g: RunStage, i: number): string => {
    const s = stageState(i);
    if (s === 'todo') return 'not yet';
    if (s === 'cur' && view?.at)
      return `step ${view.at.row + 1} of ${g.steps.length}${view.progress ? ` · ${view.progress}` : ''}`;
    if (view?.running)
      return stageSoFar(g, runDetail) || stageTime(g, arrivals?.run?.times) || 'done';
    return stageResult(g, report, lastDetail);
  };

  $: rowLine = (id: string, i: number, j: number): string => {
    const s = rowState(i, j);
    if (s === 'todo') return 'not yet';
    if (s === 'cur')
      return [view?.at?.part || 'working', view?.progress ?? ''].filter(Boolean).join(' · ');
    if (view?.running)
      return (
        [rowSoFar(id, runDetail), rowTime(id, arrivals?.run?.times)].filter(Boolean).join(' · ') ||
        'done'
      );
    return [rowResult(id, report, lastDetail), rowTime(id, lastDetail?.times)]
      .filter(Boolean)
      .join(' · ');
  };

  $: stageNote = (g: RunStage): string => {
    const stopped = stops.filter((x) => g.steps.includes(x.step)).length;
    if (stopped) return `${n(stopped)} stopped, needs you`;
    const h = g.steps.filter((id) => held[id]).length;
    return h ? `${n(h)} held by a check` : '';
  };

  /** A step of the run that has nothing to open: its row is a line, not a button. */
  $: flat = (id: string) => RUN_ONLY_STEPS.includes(id) && !stepOpens(id, shape);
  /** A step whose switch is not On: what that means for the books you already have. */
  $: modeTag = (id: string): string => {
    const k = /^s([1-5])$/.exec(id)?.[1];
    const mode = k ? status?.stages.find((x) => x.stage === Number(k) && x.built)?.mode : null;
    return mode === 'analyse' ? 'older books: lists only' : mode === 'off' ? 'off' : '';
  };
  $: needOf = (id: string) => needs.find((x) => x.step === id);
  const first = (text: string) => `${text.split('. ')[0].replace(/\.$/, '')}.`;

  $: panelKey = panel?.key ?? '';
  $: os = openStage ?? 0;
  $: stageLines = stages.map((g, i) => leadNumber(stageLine(g, i)));
  /** The open stage's steps as its rows draw them. */
  $: openRows =
    openStage === null
      ? []
      : stages[openStage].steps.map((id, j) => ({
          id,
          state: rowState(openStage ?? 0, j),
          val: leadNumber(rowLine(id, openStage ?? 0, j)),
          need: needOf(id),
          stopped: stops.some((x) => x.step === id)
        }));

  function openNeed(need: Need) {
    panel = { kind: need.step === 'compare' ? 'question' : 'step', key: need.step };
  }
  function closePanel() {
    panel = null;
    void refresh();
    void loadSlow();
  }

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
  $: safetyFigure = (key: string): string => {
    if (key === 'checks')
      return failing.length
        ? `${n(failing.length)} of ${n(status?.checks.length ?? 0)} ${failing.length === 1 ? 'fails' : 'fail'}`
        : `All ${n(status?.checks.length ?? 0)} pass`;
    if (key === 'runs') {
      if (arrivals?.run) return `Run ${arrivals.run.id} · running`;
      return arrivals?.last
        ? `Run ${arrivals.last.id} · ${dayWord(arrivals.last.startedAt, now)}`
        : 'None yet';
    }
    return safety[key] ?? '';
  };

  // A tile's number is the total of the very lists its panel pages through, asked of the server
  // for the same run, so the two can't differ; until that answer is in (or from a server that
  // can't list one run's books) it is the run's own count.
  $: tiles = (view?.tiles ?? []).map((t) => ({
    ...t,
    count: tileTotals && tileTotals.run === view?.runId ? (tileTotals.n[t.key] ?? t.count) : t.count
  }));
  $: tileCount = (key: string) => tiles.find((t) => t.key === key)?.count ?? 0;
  $: panelNeed = panel?.kind === 'question' ? needOf(panel.key) : undefined;
  $: panelTitle = !panel
    ? ''
    : panel.kind === 'step'
      ? stepName(panel.key)
      : panel.kind === 'question'
        ? (panelNeed?.title ?? 'New books to look at')
        : panel.kind === 'switch'
          ? 'The daily run’s switch'
          : panel.kind === 'tile'
            ? (TILE_PANELS[panel.key]?.title ?? '')
            : (SAFETY.find((r) => r.key === panel?.key)?.title ?? 'Best guesses you can check');
  $: panelSub = !panel
    ? ''
    : panel.kind === 'step'
      ? stepWhat(panel.key)
      : panel.kind === 'question'
        ? `${n(panelNeed?.count ?? arrivals?.reviews ?? 0)} to decide · ${panelNeed?.until ?? 'Until you decide, they are not added.'} · from the step “${stepName(panel.key)}”`
        : panel.kind === 'switch'
          ? 'Whether the run adds new books at all'
          : panel.kind === 'tile'
            ? tileSub(tileCount(panel.key), !!view?.running)
            : panel.key === 'runs'
              ? `Every run of ${library.name}, newest first`
              : panel.key === 'review'
                ? 'The cleanup already used its best guess for each. Nothing waits for these.'
                : (SAFETY.find((r) => r.key === panel?.key)?.what ?? '');
  /** The open step's place in the run (null: a job outside it). */
  $: panelAt = ((): { i: number; j: number } | null => {
    if (panel?.kind !== 'step') return null;
    for (let i = 0; i < stages.length; i++) {
      const j = stages[i].steps.indexOf(panel.key);
      if (j >= 0) return { i, j };
    }
    return null;
  })();
  $: panelHere = !!panelAt && rowState(panelAt.i, panelAt.j) === 'cur';
  $: panelLast = panelAt ? rowLine(panel?.key ?? '', panelAt.i, panelAt.j) : '';
</script>

{#if loadError && !status}
  <p class="c-notice mt-6" role="alert">{loadError}</p>
{:else if !status}
  <p class="cb-wait">Loading…</p>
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
              ? `A safety check failed: “${checkName(failing[0])}”.`
              : `${n(failing.length)} safety checks failed, the first: “${checkName(failing[0])}”.`
            : 'A safety check failed: the helper that writes to Calibre is not running.'}
          Reading books is not affected. Writing starts again by itself when the check passes.
        </span>
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          on:click={() => (panel = { kind: 'safety', key: 'checks' })}>See the checks</button
        >
      </div>
    {/if}

    {#if stops.length}
      <div class="cb-stopwrap" role="alert" aria-label="Stopped until you act">
        <div class="cb-sublab">Stopped until you act</div>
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
      </div>
    {/if}

    {#if arrivals && view}
      <section aria-label="Daily run" data-testid="cleanup-daily-run">
        <div class="cb-card cb-hero">
          <div class="cb-hhead">
            <h2>Daily run</h2>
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
            <span class="cb-ic" aria-hidden="true">{view.running ? '…' : view.bad ? '!' : '✓'}</span
            >
            <div>
              {#if view.running && lines}
                <b data-testid="cleanup-run-head">{view.head} · {lines.stage}</b>
                <span class="cb-sub" data-testid="cleanup-run-step"
                  >{lines.step}{view.sub ? ` · ${view.sub}` : ''}</span
                >
                {#if view.fraction !== null}
                  <div
                    class="cb-bar"
                    role="progressbar"
                    aria-label="The run's steps done"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.floor(view.fraction * 100)}
                  >
                    <i style="width: {view.fraction * 100}%" />
                  </div>
                {/if}
                {#if view.before}<span class="cb-sub">{view.before}</span>{/if}
              {:else}
                <b data-testid="cleanup-run-head">{view.head}</b>
                <span class="cb-sub">{view.sub}</span>
                {#if asked}
                  <span class="cb-sub cb-runline" role="status" data-testid="cleanup-run-asked"
                    >You asked for a run now. It starts as soon as the cleanup is free.</span
                  >
                {/if}
                {#if arrivals.otherRun}
                  <span class="cb-sub cb-runline" data-testid="cleanup-run-other"
                    >Another library’s run (run {arrivals.otherRun.id}) is working now; this
                    library’s run starts after it.</span
                  >
                {/if}
              {/if}
            </div>
          </div>

          {#if arrivals.importProblem && arrivals.mode !== 'off'}
            <div class="cb-held" data-testid="cleanup-run-folder">
              <b>The download folder is not being read</b>
              <span
                >{arrivals.importProblem.replace(/\.$/, '')}. Books added in Calibre are still
                checked.
                <a class="c-link" href="{pagePath}/cleanup?tab=settings#cleanup-set-arrivals"
                  >Open its setting</a
                ></span
              >
            </div>
          {/if}

          <div class="cb-lab"><span>{view.tilesLabel}</span></div>
          <div class="cb-figs">
            {#each tiles as t (t.key)}
              {#if t.count}
                <button
                  class="cb-fig"
                  class:is-act={t.key === 'look'}
                  on:click={() => (panel = { kind: 'tile', key: t.key })}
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
          <div class="cb-strip cb-n{stages.length}">
            {#each stages as g, i (g.n)}
              <button
                class="cb-stg is-{stageState(i)}"
                aria-expanded={openStage === i}
                on:click={() => (stageOpen = pickStage(stageOpen, i))}
                data-testid="cleanup-stage-{i + 1}"
              >
                <span class="cb-dot">{stageState(i) === 'done' ? '✓' : i + 1}</span>
                <span class="cb-tx">
                  <span class="cb-nm">{g.n}</span>
                  <span class="cb-rs"
                    >{#if stageLines[i].lead}<b>{stageLines[i].lead}</b>{/if}{stageLines[i].rest ||
                      '\u00a0'}</span
                  >
                  {#if stageNote(g)}<span class="cb-at">{stageNote(g)}</span>{/if}
                </span>
              </button>
            {/each}
          </div>

          {#if openStage !== null}
            <div
              class="cb-spanel"
              role="region"
              aria-label={stages[os].n}
              data-testid="cleanup-stage-panel"
            >
              <div class="cb-ph">
                <div>
                  <h3>Stage {os + 1} · {stages[os].n}</h3>
                  <p>
                    {stages[os].d}{stageState(os) === 'done' &&
                    stageTime(stages[os], view.running ? arrivals.run?.times : lastDetail?.times)
                      ? ` Took ${stageTime(stages[os], view.running ? arrivals.run?.times : lastDetail?.times)}.`
                      : ''}
                  </p>
                </div>
                <button
                  class="cb-x"
                  aria-label="Close this stage"
                  on:click={() => (stageOpen = pickStage(stageOpen, null))}>✕</button
                >
              </div>
              {#each openRows as { id, state, val, need, stopped } (id)}
                <svelte:element
                  this={flat(id) ? 'div' : 'button'}
                  class="cb-sr is-{state}"
                  class:is-flat={flat(id)}
                  role={flat(id) ? undefined : 'button'}
                  on:click={() => {
                    if (!flat(id)) panel = { kind: 'step', key: id };
                  }}
                  data-testid="cleanup-step-{id}"
                >
                  <span>
                    <span class="cb-n">{stepName(id)}</span>
                    <span class="cb-w">{flat(id) ? stepWhat(id) : first(stepWhat(id))}</span>
                  </span>
                  <span class="cb-v">
                    {#if val.lead}<b>{val.lead}</b>{/if}{val.rest}
                    {#if stopped || held[id] || modeTag(id) || need}
                      <span class="cb-tags">
                        {#if stopped}
                          <span class="cb-tag is-bad">stopped, needs you</span>
                        {:else if held[id]}
                          <span class="cb-tag is-warn">held by a check</span>
                        {/if}
                        {#if modeTag(id)}<span class="cb-tag is-pre">{modeTag(id)}</span>{/if}
                        {#if need}
                          <span class="cb-tag is-warn">{n(need.count)} wait for you</span>
                        {/if}
                      </span>
                    {/if}
                  </span>
                  <span class="cb-chev" aria-hidden="true">{flat(id) ? '' : '›'}</span>
                </svelte:element>
              {/each}
            </div>
          {/if}
        </div>
      </section>
    {/if}

    <section aria-label="Needs you" data-testid="cleanup-needs">
      <div class="cb-sh">
        <h2>Needs you</h2>
        <p>
          {needs.length === 1
            ? '1 question waits for you. It does not hold up the daily run, and it says what stays as it is until you decide.'
            : needs.length
              ? `${n(needs.length)} questions wait for you. None of them holds up the daily run; each says what stays as it is until you decide.`
              : ''}
        </p>
      </div>
      {#if !needs.length && !guesses}
        <div class="cb-card cb-empty">
          <b>Nothing waits for you</b>The cleanup needs no decision from you in this library.
        </div>
      {:else}
        {#if needs.length}
          <div class="cb-inbox">
            {#each needs as need (need.step)}
              <button
                class="cb-ibx"
                on:click={() => openNeed(need)}
                data-testid="cleanup-need-{need.step}"
              >
                <b>{n(need.count)}</b>
                <div><span>{need.title}</span><small>{need.until}</small></div>
              </button>
            {/each}
          </div>
        {/if}
        {#if guesses}
          <button
            class="cb-optline"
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
          <h2>Jobs outside the daily run</h2>
          <p>
            They work on books you already have, at their own pace, and never hold up the daily run.
          </p>
        </div>
        <div class="cb-card cb-rows">
          {#each other as id (id)}
            <button
              class="cb-srow"
              on:click={() => (panel = { kind: 'step', key: id })}
              data-testid="cleanup-job-{id}"
            >
              <div>
                <div class="cb-n">{stepName(id)}</div>
                <div class="cb-d">{stepWhat(id)}</div>
              </div>
              <div class="cb-r">
                {#if needOf(id)}
                  <span class="cb-sub">{n(needOf(id)?.count ?? 0)} wait for you</span>
                {/if}
              </div>
              <span class="cb-chev" aria-hidden="true">›</span>
            </button>
          {/each}
        </div>
      </section>
    {/if}

    <section aria-label="Safety and history">
      <div class="cb-sh">
        <h2>Safety and history</h2>
        <p>What protects your library, and a record of what was done. Nothing here needs you.</p>
      </div>
      <div class="cb-card cb-rows">
        {#each safetyRows as r (r.key)}
          <button
            class="cb-srow"
            on:click={() => (panel = { kind: 'safety', key: r.key })}
            data-testid="cleanup-safety-{r.key}"
          >
            <div>
              <div class="cb-n">{r.title}</div>
              <div class="cb-d">{r.what}</div>
            </div>
            <div class="cb-r">
              {#if r.key === 'checks'}
                <StepPill tone={failing.length ? 'bad' : 'ok'}>{safetyFigure(r.key)}</StepPill>
              {:else}
                <span class="cb-sub">{safetyFigure(r.key)}</span>
              {/if}
            </div>
            <span class="cb-chev" aria-hidden="true">›</span>
          </button>
        {/each}
      </div>
    </section>
  </div>

  {#if panel}
    <StepPanel title={panelTitle} subtitle={panelSub} testid="cleanup-panel" on:close={closePanel}>
      {#if panel.kind === 'step'}
        {#each stops.filter((x) => x.step === panelKey) as stop (stop.key)}
          <StepNote title="Stopped until you act" text="{stop.title}. {stop.detail}">
            {#if stop.resume}
              <button
                class="c-btn c-btn-primary c-btn-sm"
                disabled={busy}
                on:click={() => resume(stop)}>{stop.resumeLabel}</button
              >
            {/if}
          </StepNote>
        {/each}
        {#if held[panelKey]}
          <StepNote kind="held" title="Held by a check" text={held[panelKey].join(' ')} />
        {/if}
        {#if panelAt && panelLast}
          <StepBlock title={view?.running ? 'In this run' : 'In the last run'}>
            <p class="cb-big">{panelLast}</p>
            {#if panelHere && view && view.fraction !== null}
              <div class="cb-bar"><i style="width: {view.fraction * 100}%" /></div>
            {/if}
          </StepBlock>
        {/if}
        {#if RUN_ONLY_STEPS.includes(panelKey)}
          <ArrivalsCard {api} step={panelKey} {settleMinutes} libraryId={library.id} />
        {:else if panelKey === 'lm'}
          {#if !library.primary}
            <p class="cb-sub">
              This step is run from the first library and reads every library’s books.
            </p>
          {/if}
          <CleanupLibrary api={primaryApi} primary only="lm" />
        {:else}
          <CleanupLibrary {api} primary={library.primary} only={panelKey} />
        {/if}
      {:else if panel.kind === 'question'}
        <Question {api} libraryId={library.id} />
      {:else if panel.kind === 'switch'}
        <ArrivalsCard {api} only={['switch']} libraryId={library.id} />
      {:else if panel.kind === 'tile'}
        {#if view?.runId}
          <Tile
            {api}
            tile={panel.key}
            runId={view.runId}
            pictures={converts}
            libraryId={library.id}
          />
        {/if}
      {:else if panel.key === 'runs'}
        <Runs {api} {settleMinutes} libraryId={library.id} />
      {:else}
        <CleanupLibrary {api} primary={library.primary} only={panel.key} />
      {/if}
    </StepPanel>
  {/if}
{/if}

<style>
  .cb {
    margin-top: 4px;
  }
  .cb-wait {
    margin-top: 24px;
    color: var(--c-muted);
    font-size: 14px;
  }
  .cb section {
    margin-top: 28px;
  }
  .cb h2 {
    margin: 0;
    font-family: 'Shippori Mincho', serif;
    font-size: 20px;
    font-weight: 700;
  }
  .cb-sub {
    color: var(--c-muted);
    font-size: 14px;
  }
  .cb-grow {
    flex: 1;
  }
  .cb-card {
    border: var(--c-border-width, 1px) solid var(--c-line);
    border-radius: 10px;
    background: var(--c-raised);
  }
  .cb-chev {
    color: var(--c-muted);
    font-size: 18px;
  }
  .cb-alert {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    margin-top: 14px;
    border: var(--c-border-width, 1px) solid var(--c-danger);
    border-radius: 10px;
    padding: 12px 14px;
    background: color-mix(in srgb, var(--c-danger) 12%, var(--c-raised));
  }
  .cb-alert b {
    color: var(--c-danger);
  }
  .cb-alert span {
    flex: 1 1 320px;
    font-size: 14px;
  }
  .cb-stopwrap {
    margin-top: 14px;
  }
  .cb-sublab {
    margin: 0 0 8px;
    color: var(--c-danger);
    font-size: 13px;
    font-weight: 600;
  }
  .cb-stop,
  .cb-held {
    margin-bottom: 10px;
    border-radius: 10px;
    padding: 12px 14px;
  }
  .cb-stop {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    border: var(--c-border-width, 1px) solid var(--c-danger);
    background: color-mix(in srgb, var(--c-danger) 10%, var(--c-raised));
  }
  .cb-stop:last-child {
    margin-bottom: 0;
  }
  .cb-stop > div:first-child {
    flex: 1 1 320px;
    min-width: 0;
  }
  .cb-stop b,
  .cb-held b {
    display: block;
  }
  .cb-stop b {
    color: var(--c-danger);
  }
  .cb-stop span,
  .cb-held span {
    color: var(--c-muted);
    font-size: 14px;
  }
  .cb-held {
    margin: 10px 0 0;
    border: var(--c-border-width, 1px) solid var(--c-line-strong);
    background: var(--c-raised);
  }
  .cb-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .cb-hero {
    padding: 20px;
  }
  .cb-hhead {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 14px;
  }
  .cb-status {
    display: flex;
    align-items: center;
    gap: 14px;
    margin: 12px 0 2px;
    border-radius: 10px;
    padding: 14px 16px;
    background: var(--c-tint);
  }
  .cb-status > div {
    flex: 1;
    min-width: 0;
  }
  .cb-ic {
    display: grid;
    place-items: center;
    flex: none;
    border-radius: 50%;
    width: 34px;
    height: 34px;
    background: var(--c-ok);
    color: var(--c-bg);
    font-size: 18px;
    font-weight: 700;
  }
  .cb-status.is-run .cb-ic {
    border: 2px solid var(--c-fill);
    background: none;
    color: var(--c-fill);
  }
  .cb-status.is-bad .cb-ic {
    background: var(--c-danger);
  }
  .cb-status b {
    display: block;
    font-size: 18px;
    line-height: 1.3;
  }
  .cb-status .cb-sub {
    display: block;
    margin-top: 2px;
  }
  .cb-status .cb-runline {
    margin-top: 6px;
  }
  .cb-bar {
    border-radius: 99px;
    height: 8px;
    overflow: hidden;
    background: var(--c-track);
  }
  .cb-status .cb-bar,
  .cb-big + .cb-bar {
    margin-top: 10px;
  }
  .cb-bar i {
    display: block;
    border-radius: 99px;
    height: 100%;
    background: var(--c-fill);
    transition: width 0.4s;
  }
  @media (prefers-reduced-motion: reduce) {
    .cb-bar i {
      transition: none;
    }
  }
  .cb-lab {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px 14px;
    margin: 16px 0 8px;
    font-size: 14px;
    font-weight: 600;
  }
  .cb-lab .cb-sub {
    font-size: 13px;
    font-weight: 400;
  }
  .cb-figs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
  }
  .cb-fig {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: center;
    column-gap: 12px;
    border: var(--c-border-width, 1px) solid var(--c-line);
    border-radius: 10px;
    padding: 8px 12px;
    width: 100%;
    background: none;
    text-align: left;
  }
  button.cb-fig:hover {
    border-color: var(--c-line-strong);
    background: var(--c-tint);
  }
  .cb-fig b {
    grid-row: 1 / 3;
    font-size: 26px;
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
  }
  .cb-fig span {
    color: var(--c-muted);
    font-size: 13px;
  }
  .cb-fig em {
    display: block;
    margin-top: 2px;
    color: var(--c-link);
    font-size: 12px;
    font-style: normal;
  }
  .cb-fig.is-act {
    border-color: var(--c-warn);
  }
  .cb-fig.is-act b {
    color: var(--c-warn);
  }
  .cb-fig.is-zero {
    opacity: 0.7;
  }
  .cb-fig.is-zero b {
    color: var(--c-muted);
  }
  .cb-strip {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 6px;
  }
  .cb-strip.cb-n4 {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .cb-strip.cb-n5 {
    grid-template-columns: repeat(5, minmax(0, 1fr));
  }
  .cb-stg {
    display: flex;
    flex-direction: column;
    gap: 6px;
    border: var(--c-border-width, 1px) solid var(--c-line);
    border-radius: 10px;
    padding: 10px;
    min-height: 104px;
    background: none;
    text-align: left;
  }
  .cb-stg:hover {
    border-color: var(--c-line-strong);
    background: var(--c-tint);
  }
  .cb-stg[aria-expanded='true'],
  .cb-stg.is-cur {
    border-color: var(--c-fill);
  }
  .cb-stg[aria-expanded='true'] {
    background: var(--c-tint);
  }
  .cb-dot {
    display: grid;
    place-items: center;
    flex: none;
    border: var(--c-border-width, 1px) solid var(--c-line-strong);
    border-radius: 50%;
    width: 22px;
    height: 22px;
    color: var(--c-muted);
    font-size: 11px;
    font-weight: 700;
  }
  .cb-stg.is-done .cb-dot {
    border-color: var(--c-ok);
    background: var(--c-ok);
    color: var(--c-bg);
  }
  .cb-stg.is-cur .cb-dot {
    border: 2px solid var(--c-fill);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--c-fill) 25%, transparent);
    color: var(--c-fill);
  }
  .cb-tx {
    display: grid;
    gap: 2px;
    min-width: 0;
  }
  .cb-nm {
    font-size: 14px;
    font-weight: 700;
    line-height: 1.25;
  }
  .cb-rs {
    color: var(--c-muted);
    font-size: 13px;
  }
  .cb-rs b {
    color: var(--c-ink);
  }
  .cb-stg.is-todo .cb-nm,
  .cb-stg.is-todo .cb-rs {
    color: var(--c-muted);
  }
  .cb-at {
    color: var(--c-warn);
    font-size: 13px;
    font-weight: 600;
  }
  .cb-spanel {
    margin-top: 10px;
    border: var(--c-border-width, 1px) solid var(--c-fill);
    border-radius: 10px;
    padding: 6px 16px 12px;
    background: var(--c-bg);
  }
  .cb-ph {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 6px 0;
  }
  .cb-ph h3 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
  }
  .cb-ph p {
    margin: 2px 0 0;
    color: var(--c-muted);
    font-size: 14px;
  }
  .cb-x {
    flex: none;
    border-radius: 10px;
    width: 44px;
    height: 44px;
    color: var(--c-muted);
    font-size: 22px;
  }
  .cb-x:hover {
    background: var(--c-soft-bg);
  }
  .cb-sr {
    display: grid;
    grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr) 16px;
    align-items: center;
    gap: 4px 14px;
    border-top: var(--c-border-width, 1px) solid var(--c-line);
    padding: 10px 4px;
    width: 100%;
    min-height: 52px;
    background: none;
    font-size: 14px;
    text-align: left;
  }
  .cb-sr:not(.is-flat):hover {
    background: var(--c-tint);
  }
  .cb-n {
    display: block;
    font-weight: 600;
  }
  .cb-w {
    display: block;
    color: var(--c-muted);
    font-size: 13px;
  }
  .cb-v {
    color: var(--c-muted);
  }
  .cb-v b {
    color: var(--c-ink);
    font-weight: 600;
  }
  .cb-sr.is-cur .cb-n::before {
    content: '▸ ';
    color: var(--c-fill);
  }
  .cb-sr.is-todo .cb-v {
    font-style: italic;
  }
  .cb-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
    font-style: normal;
  }
  .cb-tag {
    border-radius: 6px;
    padding: 1px 7px;
    background: var(--c-soft-bg);
    color: var(--c-muted);
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
  }
  .cb-tag.is-bad {
    background: color-mix(in srgb, var(--c-danger) 18%, var(--c-raised));
    color: var(--c-danger);
  }
  .cb-tag.is-warn {
    background: color-mix(in srgb, var(--c-warn) 16%, var(--c-raised));
    color: var(--c-warn);
  }
  .cb-tag.is-pre {
    border: var(--c-border-width, 1px) solid var(--c-line-strong);
    background: none;
  }
  .cb-sh {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
  }
  .cb-sh p {
    margin: 0;
    color: var(--c-muted);
    font-size: 14px;
  }
  .cb-empty {
    padding: 22px;
    color: var(--c-muted);
    text-align: center;
  }
  .cb-empty b {
    display: block;
    margin-bottom: 2px;
    color: var(--c-ok);
    font-size: 18px;
  }
  .cb-inbox {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(270px, 1fr));
    gap: 10px;
  }
  .cb-ibx {
    display: flex;
    align-items: center;
    gap: 12px;
    border: var(--c-border-width, 1px) solid var(--c-line);
    border-radius: 10px;
    padding: 12px 14px;
    min-height: 60px;
    background: var(--c-raised);
    text-align: left;
  }
  .cb-ibx:hover {
    border-color: var(--c-line-strong);
    background: var(--c-tint);
  }
  .cb-ibx b {
    min-width: 60px;
    color: var(--c-warn);
    font-size: 20px;
    text-align: right;
  }
  .cb-ibx span {
    display: block;
    font-weight: 600;
  }
  .cb-ibx small {
    display: block;
    color: var(--c-muted);
    font-size: 13px;
  }
  .cb-optline {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: 10px;
    border: var(--c-border-width, 1px) dashed var(--c-line-strong);
    border-radius: 10px;
    padding: 10px 14px;
    width: 100%;
    min-height: 44px;
    background: none;
    color: var(--c-muted);
    font-size: 14px;
    text-align: left;
  }
  .cb-optline:hover {
    background: var(--c-tint);
  }
  .cb-optline b {
    color: var(--c-ink);
  }
  .cb-rows {
    overflow: hidden;
  }
  .cb-srow {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 14px;
    border-top: var(--c-border-width, 1px) solid var(--c-line);
    padding: 12px 16px;
    width: 100%;
    min-height: 56px;
    background: none;
    text-align: left;
  }
  .cb-srow:first-child {
    border-top: 0;
  }
  .cb-srow:hover {
    background: var(--c-tint);
  }
  .cb-d {
    max-width: 78ch;
    color: var(--c-muted);
    font-size: 13px;
  }
  .cb-r {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
  }
  .cb-big {
    margin: 0;
    font-size: 17px;
  }
  @media (max-width: 900px) {
    .cb-strip,
    .cb-strip.cb-n4,
    .cb-strip.cb-n5 {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .cb-stg {
      min-height: 96px;
    }
  }
  @media (max-width: 640px) {
    .cb-sr {
      grid-template-columns: minmax(0, 1fr) 16px;
    }
    .cb-sr .cb-v {
      grid-column: 1;
    }
    .cb-sr .cb-chev {
      grid-row: 1;
      grid-column: 2;
    }
    .cb-srow {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .cb-srow .cb-r {
      grid-column: 1 / -1;
      justify-content: flex-start;
    }
    .cb-srow .cb-chev {
      grid-row: 1;
      grid-column: 2;
    }
  }
  @media (max-width: 560px) {
    .cb-figs {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .cb-fig {
      column-gap: 8px;
      padding: 8px 10px;
    }
    .cb-fig b {
      min-width: 3ch;
      font-size: 22px;
    }
    .cb-strip,
    .cb-strip.cb-n4,
    .cb-strip.cb-n5 {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .cb-stg {
      flex-direction: row;
      align-items: flex-start;
      gap: 8px;
      padding: 8px 10px;
      min-height: 56px;
    }
    .cb-nm {
      font-size: 13px;
    }
    .cb-status {
      gap: 10px;
      padding: 12px;
    }
    .cb-status b {
      font-size: 16px;
    }
    .cb-hero {
      padding: 14px;
    }
  }
</style>
