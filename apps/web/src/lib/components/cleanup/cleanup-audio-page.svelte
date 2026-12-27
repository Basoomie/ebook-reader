<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One audiobook library's cleanup page (the redesign approved 2026-12-25), drawn as the
   * prototype's `pageHTML` and laid out exactly as a Calibre library's page: the markup and the
   * styles below are cleanup-books.svelte's, copied, so the two tabs cannot differ (they belong in
   * one shared component). What is stopped until you act, the daily run with its stages as a strip
   * and each stage's steps under it, what needs you, and the safety records. Everything opens in
   * the side panel (step/step-panel.svelte): a step, a record and the run's switch are pieces of
   * cleanup-audiobooks.svelte; a tile's books and a question are the lists' own components.
   */
  import { onDestroy, onMount } from 'svelte';
  import CleanupAudioArrivalsLists from '$lib/components/cleanup/cleanup-audio-arrivals-lists.svelte';
  import CleanupAudioDups from '$lib/components/cleanup/cleanup-audio-dups.svelte';
  import CleanupAudioEbooksLists from '$lib/components/cleanup/cleanup-audio-ebooks-lists.svelte';
  import CleanupAudiobooks from '$lib/components/cleanup/cleanup-audiobooks.svelte';
  import StepHint from '$lib/components/cleanup/step/step-hint.svelte';
  import StepPanel from '$lib/components/cleanup/step/step-panel.svelte';
  import StepPill from '$lib/components/cleanup/step/step-pill.svelte';
  import { pageAcross, tileSub } from '$lib/cleanup/arrivals-text';
  import { SITE_LABELS } from '$lib/cleanup/audio-online-text';
  import {
    AUDIO_NEEDS,
    AUDIO_STEP,
    AUDIO_TILE_PANELS,
    audioHeldWhy,
    audioNeeds,
    audioRowResult,
    audioRowTime,
    audioRunView,
    audioRunningLines,
    audioStageResult,
    audioStageTime,
    audioStagesOf,
    audioStops,
    audioTimes,
    countsOpenDups,
    undecidedDups,
    type AudioRunBefore,
    type AudioStop
  } from '$lib/cleanup/audio-run';
  import type { AudioStatus, CleanupApi } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import type { Need } from '$lib/cleanup/needs';
  import type { RunStage } from '$lib/cleanup/run-steps';
  import {
    NO_STAGE,
    dayWord,
    followStage,
    leadNumber,
    pickStage,
    type StageOpen
  } from '$lib/cleanup/run-view';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { LibraryApiError } from '$lib/library/api';

  /** The server's requests, bound to this audiobook library. */
  export let api: CleanupApi;
  /** The library's key ('japanese' or 'english') and the name the page shows for it. */
  export let library = 'japanese';
  export let name = '';

  const POLL_MS = 5000;
  const SLOW_MS = 60_000;
  const DETAIL_MS = 30_000;

  let status: AudioStatus | null = null;
  let loadError = '';
  let actionError = '';
  let busy = false;
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  let now = Date.now();

  /** Pairs of "Same recording twice?" with no choice yet, and library changes that wait. */
  let dups: number | null = null;
  let changes: number | null = null;
  /** The run before the one that is working (the list of runs gives it). */
  let before: AudioRunBefore | null = null;
  let beforeFor: number | null = null;

  /** The stage whose steps are open under the strip, and whether it opened by itself. */
  let stageOpen: StageOpen = NO_STAGE;
  /** The setting "Open the working stage by itself"; null until the server said. */
  let autoOpen: boolean | null = null;
  /** The panel that is open: a step, a question, a safety record, the run's switch or a tile's books. */
  let panel: { kind: 'step' | 'question' | 'safety' | 'switch' | 'tile'; key: string } | null =
    null;

  $: english = library === 'english';
  $: stages = audioStagesOf(!!status?.stage8?.available);
  $: stage7 = status?.stages.find((s) => s.stage === 7) ?? null;
  $: s7 = status?.stage7?.available ? status.stage7 : null;
  $: mode = stage7?.mode ?? 'off';
  $: view = status ? audioRunView(status, stages, now, undefined, before) : null;
  $: lines = view?.running && view.at ? audioRunningLines(stages, view.at) : null;
  // The working stage opens by itself and follows the run, unless the user chose during the run.
  $: if (view && autoOpen !== null)
    stageOpen = followStage(stageOpen, view.running && view.at ? view.at.stage : null, autoOpen);
  $: openStage = stageOpen.open !== null && stages[stageOpen.open] ? stageOpen.open : null;
  $: times = status ? audioTimes(status) : null;
  $: stops = status ? audioStops(status, (site) => SITE_LABELS[site] ?? site) : [];
  $: held = status ? audioHeldWhy(status) : {};
  $: needs = status ? audioNeeds(status, dups, changes) : [];
  $: rootsBad = !!status?.available && !status.roots.ok;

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
      const s = await api.audioStatus();
      if (destroyed) return;
      status = s;
      now = Date.now();
      loadError = s.available ? '' : `The audiobook cleanup is off on the server: ${s.error ?? ''}`;
      void loadRun();
    } catch (err) {
      if (!destroyed) loadError = describe(err);
    }
    if (!destroyed)
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState !== 'hidden' ? POLL_MS : POLL_MS * 6
      );
  }

  /** Per tile, the total of its panel's lists for one run (the tile's panel pages through the same). */
  let tileTotals: { run: number; n: Record<string, number> } | null = null;
  let tilesAt = 0;
  /** The run's own lists: once per finished run, and slowly while a run works. */
  async function loadRun() {
    const s = status?.stage7?.available ? status.stage7 : null;
    const run = s?.run?.runId ?? null;
    if (run === null) return;
    if (s?.running && beforeFor !== run) {
      beforeFor = run;
      try {
        const rows = (await api.audioArrivals('runs', 0, 3)).items;
        const prev = rows.find((r) => Number(r.id) !== run && Number(r.id) < run);
        before = prev
          ? {
              id: Number(prev.id),
              startedAt: Number(prev.started_at),
              finishedAt: prev.finished_at ? Number(prev.finished_at) : null
            }
          : null;
      } catch {
        before = null;
      }
    }
    const fresh = tileTotals?.run === run && (!s?.running || Date.now() - tilesAt < DETAIL_MS);
    if (fresh) return;
    tilesAt = Date.now();
    try {
      const found: Record<string, number> = {};
      for (const [key, def] of Object.entries(AUDIO_TILE_PANELS))
        found[key] = (
          await pageAcross(def.lists, 0, 1, (list, o, l) => api.audioArrivals(list, o, l, { run }))
        ).total;
      if (!destroyed) tileTotals = { run, n: found };
    } catch {
      // The tiles keep the run's own counts.
    }
  }

  /** The two counts the status does not carry, read from their lists once a minute. */
  async function loadSlow() {
    if (destroyed) return;
    clearTimeout(slowTimer);
    // An older server does not count the groups with no choice: read them from the list.
    const open = countsOpenDups(status) ? null : await undecidedDups(api);
    if (destroyed) return;
    dups = open;
    try {
      changes = (await api.audioArrivals('library_review', 0, 1)).total;
    } catch {
      changes = null;
    }
    await loadSettings();
    if (destroyed) return;
    slowTimer = setTimeout(
      () => void loadSlow(),
      document.visibilityState !== 'hidden' ? SLOW_MS : SLOW_MS * 6
    );
  }

  async function loadSettings() {
    try {
      const s = (await api.settings()).settings as unknown as {
        arrivals?: { openWorkingStage?: boolean };
      };
      // An older server has no such setting: it starts on.
      autoOpen = s.arrivals?.openWorkingStage ?? true;
    } catch {
      // The stage opens as the setting starts.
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
    const ok = await confirmDestructive({
      title: 'Run now?',
      message: [
        'Starts the daily run now instead of waiting. It does exactly what the scheduled run does.',
        ...(mode === 'analyse'
          ? [
              'Adding new audiobooks is in Preview: the run lists what it would add and adds nothing.'
            ]
          : [])
      ],
      confirmLabel: 'Run now',
      irreversible: false
    });
    if (!ok) return;
    await act(() => api.audioAnalyseAgain(7));
    asked = !actionError;
  }

  /**
   * "Stop the run" needs the server's own request for it, which the audiobook cleanup does not
   * have yet (a run ends early only when adding new audiobooks is switched Off, which also ends
   * the daily runs). The button is drawn as soon as the client has the request.
   */
  $: stopRequest = (api as unknown as { audioArrivalsStop?: () => Promise<unknown> })
    .audioArrivalsStop;
  async function stopRun() {
    const ok = await confirmDestructive({
      title: 'Stop the run?',
      message: [
        'The run stops after the step it is on. Books it already added stay added; the next run picks up the rest.'
      ],
      confirmLabel: 'Stop the run',
      irreversible: false
    });
    if (ok && stopRequest) await act(() => stopRequest.call(api));
  }

  async function resume(stop: AudioStop) {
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
        ? api.audioArrivalsResume()
        : Promise.all(r.sites.map((site) => api.resumeSite(site)))
    );
  }

  const MODE_WORD: Record<string, string> = { off: 'Off', analyse: 'Preview', on: 'On' };

  /** Where a stage stands while a run works: done, the one it is on, or not reached yet. */
  // These are reactive on purpose: the template calls them with only a stage or a row, so as
  // plain functions their lines would not follow the run when its state arrives.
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
    if (!status) return '';
    const s = stageState(i);
    if (s === 'todo') return 'not yet';
    if (s === 'cur' && view?.at)
      return `step ${view.at.row + 1} of ${g.steps.length}${view.progress ? ` · ${view.progress}` : ''}`;
    if (view?.running) return audioStageTime(g, times) || 'done';
    return audioStageResult(g, status);
  };

  $: rowLine = (id: string, i: number, j: number): string => {
    if (!status) return '';
    const s = rowState(i, j);
    if (s === 'todo') return 'not yet';
    if (s === 'cur')
      return [view?.at?.part || 'working', view?.progress ?? ''].filter(Boolean).join(' · ');
    const line = [audioRowResult(id, status), audioRowTime(id, times)].filter(Boolean).join(' · ');
    return line || (view?.running ? 'done' : '');
  };

  $: stageNote = (g: RunStage): string => {
    const stopped = stops.filter((x) => g.steps.includes(x.step)).length;
    if (stopped) return `${n(stopped)} stopped, needs you`;
    const h = g.steps.filter((id) => held[id]).length;
    return h ? `${n(h)} held by a check` : '';
  };

  /** A step of the run that has nothing to open: its row is a line, not a button. */
  const flat = (id: string) => id === 'a_abs';
  /** A step whose switch is not On: what that means. */
  $: modeTag = (id: string): string => {
    const k = Object.entries({ a1: 1, a2: 2, a3: 3, a4: 4, a5: 5, a8: 8 }).find(
      ([key]) => key === id
    )?.[1];
    const m =
      id === 'a_chg'
        ? (s7?.libraryChanges ?? null)
        : k
          ? (status?.stages.find((x) => x.stage === k)?.mode ?? null)
          : null;
    if (m === 'off') return 'off';
    return m === 'analyse' && (id === 'a8' || id === 'a_chg') ? 'Preview' : '';
  };
  $: needOf = (id: string) => needs.find((x) => x.step === id);
  const first = (text: string) => `${text.split('. ')[0].replace(/\.$/, '')}.`;
  const stepName = (id: string) => AUDIO_STEP[id]?.n ?? id;
  const stepWhat = (id: string) => AUDIO_STEP[id]?.w ?? '';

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
    panel = { kind: 'question', key: need.step };
  }
  function closePanel() {
    panel = null;
    void refresh();
    void loadSlow();
  }

  /** When the library was switched to (the switch's own record), or null. */
  $: switchedAt =
    [...(status?.switch?.progress?.history ?? [])]
      .reverse()
      .find((h) => h.action === 'switch' && h.result === 'done')?.finishedAt ?? null;
  $: switchState = status?.switch?.state ?? 'none';
  $: builtDone = switchState === 'switched' || switchState === 'deleted';
  $: builtBooks = status?.stage6?.available
    ? (status.stage6.progress?.counts?.books ?? null)
    : null;

  $: SAFETY = [
    {
      key: 'a_safe',
      title: 'Your downloads are never changed',
      what: 'The library is made of links to your download files. A run only adds folders and links; while it changes folders, the reader’s audiobooks are on hold.'
    },
    {
      key: 'snapshot',
      title: 'Audiobookshelf snapshot',
      what: `A read-only safety copy of Audiobookshelf’s libraries and everyone’s listening progress. Take a new one any time.${english ? ' One snapshot covers both audiobook libraries.' : ''}`
    },
    {
      key: 'aruns',
      title: 'Daily runs',
      what: 'Every run, with what it added, skipped and left for you.'
    },
    {
      key: 'built',
      title: 'How the library was built',
      what: builtDone
        ? `Built and switched to${switchedAt ? ` on ${dayWord(switchedAt, now)}` : ''}. A finished one-time job, kept as a record.`
        : 'The one-time build of the library from your downloads, and the switch to it.'
    }
  ] as { key: string; title: string; what: string }[];
  $: safetyFigure = (key: string): string => {
    if (!status) return '';
    if (key === 'a_safe') return rootsBad ? 'A folder can’t be read' : 'Links only';
    if (key === 'snapshot') {
      const at = status.stage0.latest?.summary.takenAt;
      return at ? `Taken ${dayWord(at, now)}` : 'None yet';
    }
    if (key === 'aruns') {
      const run = s7?.run;
      if (!run) return 'None yet';
      return `Run ${run.runId} · ${s7?.running ? 'running' : dayWord(run.startedAt, now)}`;
    }
    if (key === 'built') {
      if (builtBooks) return `${n(builtBooks.main)} ${builtBooks.main === 1 ? 'book' : 'books'}`;
      return builtDone ? '' : 'Not switched yet';
    }
    return '';
  };

  // A tile's number is the total of the very lists its panel pages through, asked of the server
  // for the same run, so the two can't differ; until that answer is in it is the run's own count.
  $: tiles = (view?.tiles ?? []).map((t) => ({
    ...t,
    count: tileTotals && tileTotals.run === view?.runId ? (tileTotals.n[t.key] ?? t.count) : t.count
  }));
  $: tileCount = (key: string) => tiles.find((t) => t.key === key)?.count ?? 0;
  $: tileKey = (panel?.kind === 'tile' ? panel.key : 'new') as keyof typeof AUDIO_TILE_PANELS;
  $: panelNeed = panel?.kind === 'question' ? needOf(panel.key) : undefined;
  $: panelTitle = !panel
    ? ''
    : panel.kind === 'step'
      ? stepName(panel.key)
      : panel.kind === 'question'
        ? (AUDIO_NEEDS[panel.key]?.title ?? '')
        : panel.kind === 'switch'
          ? 'The daily run’s switch'
          : panel.kind === 'tile'
            ? AUDIO_TILE_PANELS[tileKey].title
            : (SAFETY.find((r) => r.key === panel?.key)?.title ?? '');
  $: snapshotAt = status?.stage0.latest?.summary.takenAt ?? null;
  $: panelSub = !panel
    ? ''
    : panel.kind === 'step'
      ? stepWhat(panel.key)
      : panel.kind === 'question'
        ? `${n(panelNeed?.count ?? 0)} to decide · ${AUDIO_NEEDS[panel.key]?.until ?? ''} · from the step “${stepName(panel.key)}”`
        : panel.kind === 'switch'
          ? 'Whether the run adds new audiobooks at all'
          : panel.kind === 'tile'
            ? tileSub(tileCount(panel.key), !!view?.running)
            : panel.key === 'a_safe'
              ? 'What protects the audiobook library'
              : panel.key === 'snapshot'
                ? snapshotAt
                  ? `Taken ${dayWord(snapshotAt, now)} · read only`
                  : 'None taken yet · read only'
                : panel.key === 'aruns'
                  ? `Every run of ${name || library}, newest first`
                  : switchState === 'deleted'
                    ? `A finished one-time job · built and switched to${switchedAt ? ` on ${dayWord(switchedAt, now)}` : ''} · the old library is deleted, so the switch can’t be undone`
                    : switchState === 'switched'
                      ? `A finished one-time job · built and switched to${switchedAt ? ` on ${dayWord(switchedAt, now)}` : ''}`
                      : 'A one-time job: the build of the library, and the switch to it';
  /** The open step's place in the run. */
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
{:else}
  <div class="cb" data-testid="audio-page">
    {#if loadError}<p class="c-notice" role="alert">{loadError}</p>{/if}
    {#if actionError}<p class="c-notice font-bold" role="alert">{actionError}</p>{/if}

    {#if rootsBad}
      <div class="cb-alert" role="alert" data-testid="audio-not-reading">
        <b>An audiobook folder can’t be read.</b>
        <span
          >{status.roots.problem} Nothing runs until it is fixed. Listening is not affected.</span
        >
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          on:click={() => (panel = { kind: 'safety', key: 'a_safe' })}>See more</button
        >
      </div>
    {/if}

    {#if stops.length}
      <div class="cb-stopwrap" role="alert" aria-label="Stopped until you act">
        <div class="cb-sublab">Stopped until you act</div>
        {#each stops as stop (stop.key)}
          <div class="cb-stop" data-testid="audio-stop">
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
              {#if stop.panel !== 'run'}
                <button
                  class="c-btn c-btn-ghost c-btn-sm"
                  on:click={() =>
                    (panel = {
                      kind: stop.panel === 'safety' ? 'safety' : 'step',
                      key: stop.step
                    })}>{stop.panel === 'safety' ? 'Open the record ›' : 'Open the step ›'}</button
                >
              {/if}
            </div>
          </div>
        {/each}
      </div>
    {/if}

    {#if view && stage7 && s7}
      <section aria-label="Daily run" data-testid="audio-daily-run">
        <div class="cb-card cb-hero">
          <div class="cb-hhead">
            <h2>Daily run</h2>
            <span class="cb-grow"></span>
            <button
              class="c-btn c-btn-ghost c-btn-sm"
              on:click={() => (panel = { kind: 'switch', key: 'switch' })}
              data-testid="audio-run-switch">Adds new audiobooks: {MODE_WORD[mode] ?? mode}</button
            >
            {#if view.running}
              {#if stopRequest}
                <button
                  class="c-btn c-btn-secondary"
                  disabled={busy}
                  on:click={stopRun}
                  data-testid="audio-run-stop">Stop the run</button
                >
              {/if}
            {:else if mode !== 'off' && !view.blocked}
              <button
                class="c-btn c-btn-primary"
                disabled={busy}
                on:click={runNow}
                data-testid="audio-arrivals-run-now">Run now</button
              >
            {/if}
          </div>

          <div class="cb-status" class:is-run={view.running} class:is-bad={view.bad}>
            <span class="cb-ic" aria-hidden="true">{view.running ? '…' : view.bad ? '!' : '✓'}</span
            >
            <div>
              {#if view.running && lines}
                <b data-testid="audio-run-head">{view.head} · {lines.stage}</b>
                <span class="cb-sub" data-testid="audio-run-step"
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
                <b data-testid="audio-run-head">{view.head}</b>
                <span class="cb-sub">{view.sub}</span>
                {#if asked}
                  <span class="cb-sub cb-runline" role="status" data-testid="audio-run-asked"
                    >You asked for a run now. It starts as soon as the cleanup is free.</span
                  >
                {/if}
              {/if}
            </div>
          </div>

          {#if view.blocked}
            <div class="cb-held" data-testid="audio-run-blocked">
              <b>The daily run can’t work yet</b>
              <span
                >{view.blocked}
                <button class="c-link" on:click={() => (panel = { kind: 'safety', key: 'built' })}
                  >How the library was built ›</button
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
                  class:is-act={t.key === 'better'}
                  on:click={() => (panel = { kind: 'tile', key: t.key })}
                  data-testid="audio-tile-{t.key}"
                >
                  <b>{n(t.count)}</b><span>{t.label}</span><em>See them ›</em>
                </button>
              {:else}
                <div class="cb-fig is-zero" data-testid="audio-tile-{t.key}">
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
                data-testid="audio-stage-{i + 1}"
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
              data-testid="audio-stage-panel"
            >
              <div class="cb-ph">
                <div>
                  <h3>Stage {os + 1} · {stages[os].n}</h3>
                  <p>
                    {stages[os].d}{stageState(os) === 'done' && audioStageTime(stages[os], times)
                      ? ` Took ${audioStageTime(stages[os], times)}.`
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
                  data-testid="audio-step-{id}"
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
    {:else if view}
      <section aria-label="Daily run" data-testid="audio-daily-run">
        <div class="cb-card cb-empty" data-testid="audio-run-blocked">
          <b>No daily run in this library yet</b>{view.blocked}
        </div>
      </section>
    {/if}

    <section aria-label="Needs you" data-testid="audio-needs">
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
      {#if !needs.length}
        <div class="cb-card cb-empty">
          <b>Nothing waits for you</b>The cleanup needs no decision from you in this library.
        </div>
      {:else}
        <div class="cb-inbox">
          {#each needs as need (need.step)}
            <button
              class="cb-ibx"
              on:click={() => openNeed(need)}
              data-testid="audio-need-{need.step}"
            >
              <b>{n(need.count)}</b>
              <div><span>{need.title}</span><small>{need.until}</small></div>
            </button>
          {/each}
        </div>
      {/if}
    </section>

    <section aria-label="Safety and history">
      <div class="cb-sh">
        <h2>Safety and history</h2>
        <p>What protects your library, and a record of what was done. Nothing here needs you.</p>
      </div>
      <div class="cb-card cb-rows">
        {#each SAFETY as r (r.key)}
          <button
            class="cb-srow"
            on:click={() => (panel = { kind: 'safety', key: r.key })}
            data-testid="audio-safety-{r.key}"
          >
            <div>
              <div class="cb-n">{r.title}</div>
              <div class="cb-d">{r.what}</div>
            </div>
            <div class="cb-r">
              {#if r.key === 'a_safe'}
                <StepPill tone={rootsBad ? 'bad' : 'ok'}>{safetyFigure(r.key)}</StepPill>
              {:else}
                <span class="cb-sub">{safetyFigure(r.key)}</span>
              {/if}
            </div>
            <span class="cb-chev" aria-hidden="true">›</span>
          </button>
        {/each}
      </div>
      <StepHint>
        <b>How this page differs from Books, and why.</b> There is no “Jobs outside the daily run” section:
        every audiobook job is a step of the daily run. There is no “Changes made” with Undo: audiobook
        changes are renames and links, and the app has no Undo for them. There is no “Removed books”:
        nothing is ever deleted. Audiobookshelf’s own data is protected by the snapshot instead.
      </StepHint>
    </section>
  </div>

  {#if panel}
    <StepPanel title={panelTitle} subtitle={panelSub} testid="audio-panel" on:close={closePanel}>
      {#if panel.kind === 'step'}
        <CleanupAudiobooks
          {api}
          {library}
          only={panel.key}
          runTitle={view?.running ? 'In this run' : 'In the last run'}
          runLine={panelLast}
          runFraction={panelHere ? (view?.fraction ?? null) : null}
        />
      {:else if panel.kind === 'question'}
        {#if panel.key === 'a3'}
          <CleanupAudioDups {api} {library} ask />
        {:else if panel.key === 'a8'}
          <CleanupAudioEbooksLists {api} {library} ask />
        {:else}
          <CleanupAudioArrivalsLists
            {api}
            {library}
            ask={panel.key === 'a_chg' ? 'changes' : 'arrivals'}
          />
        {/if}
      {:else if panel.kind === 'tile'}
        {#if view?.runId}
          <CleanupAudioArrivalsLists {api} {library} tile={tileKey} runId={view.runId} />
        {/if}
      {:else}
        <CleanupAudiobooks {api} {library} only={panel.kind === 'switch' ? 'switch' : panel.key} />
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
