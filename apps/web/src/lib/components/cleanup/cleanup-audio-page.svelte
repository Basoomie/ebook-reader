<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The cleanup page of one audiobook library: what is stopped until you act, the daily run (what
   * it did, its stages and their steps), what waits for you, and the records under "Safety and
   * history". Every step, list and record opens in a panel at the side, which shows that piece of
   * `cleanup-audiobooks.svelte`. Asks the server again every few seconds while open.
   */
  import { onDestroy, onMount } from 'svelte';
  import CleanupAudioArrivals from '$lib/components/cleanup/cleanup-audio-arrivals.svelte';
  import CleanupAudiobooks from '$lib/components/cleanup/cleanup-audiobooks.svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import { SITE_LABELS } from '$lib/cleanup/audio-online-text';
  import {
    AUDIO_STEP,
    audioHeld,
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
    undecidedDups,
    countsOpenDups,
    type AudioStop
  } from '$lib/cleanup/audio-run';
  import type { AudioStatus, CleanupApi } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import type { RunStage } from '$lib/cleanup/run-steps';
  import { dayAt } from '$lib/cleanup/run-view';
  import { LibraryApiError } from '$lib/library/api';

  /** The server's requests, bound to this audiobook library. */
  export let api: CleanupApi;
  /** The library's key ('japanese' or 'english') and the name the page shows for it. */
  export let library = 'japanese';
  export let name = '';

  const POLL_MS = 5000;
  const SLOW_MS = 60_000;
  const MODE_WORD: Record<string, string> = { off: 'Off', analyse: 'Preview', on: 'On' };

  let status: AudioStatus | null = null;
  /** Pairs of "Same recording twice?" with no choice yet, and library changes that wait. */
  let dups: number | null = null;
  let changes: number | null = null;
  let loadError = '';
  let actionError = '';
  let busy = false;
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let slowAt = 0;

  /** The stage whose steps are shown (null: none). */
  let openStage: number | null = null;
  /** What the side panel shows. */
  let panel: {
    kind: 'step' | 'safety' | 'switch' | 'lists';
    key: string;
    lists?: string[];
  } | null = null;

  $: stages = audioStagesOf(!!status?.stage8?.available);
  $: stage7 = status?.stages.find((s) => s.stage === 7) ?? null;
  $: s7 = status?.stage7?.available ? status.stage7 : null;
  $: view = status ? audioRunView(status, stages) : null;
  $: lines = view?.running && view.at ? audioRunningLines(stages, view.at) : null;
  $: times = status ? audioTimes(status) : {};
  $: stops = status ? audioStops(status, (site) => SITE_LABELS[site] ?? site) : [];
  $: held = status ? audioHeld(status) : {};
  $: needs = status ? audioNeeds(status, dups, changes) : [];
  /** While a run waits for the steps it does together, the one that is working. */
  $: working = [1, 2, 3, 4, 5].find(
    (k) => status?.stages.find((s) => s.stage === k)?.state === 'analysing'
  );

  const SAFETY: { key: string; title: string; what: string }[] = [
    {
      key: 'a_safe',
      title: 'Your downloads are never changed',
      what: 'The library is made of links to your download files. A run only adds folders and links.'
    },
    {
      key: 'snapshot',
      title: 'Audiobookshelf snapshot',
      what: 'A copy of Audiobookshelf’s libraries and everyone’s listening progress, to download.'
    },
    { key: 'aruns', title: 'Daily runs', what: 'Every run: when, how long, and what it did.' },
    {
      key: 'built',
      title: 'How this library was built',
      what: 'The one-time build from your downloads and the switch to it.'
    }
  ];

  $: safetyFigure = (key: string): string => {
    if (!status) return '';
    if (key === 'snapshot') {
      const at = status.stage0.latest?.summary.takenAt;
      return at ? `taken ${dayAt(at, Date.now())}` : 'none yet';
    }
    if (key === 'aruns') return view?.runId ? `last: run ${view.runId}` : 'none yet';
    if (key === 'a_safe')
      return status.available && !status.roots.ok ? 'a folder can’t be read' : '';
    return '';
  };

  $: panelTitle = !panel
    ? ''
    : panel.kind === 'switch'
      ? 'Adding new audiobooks'
      : panel.kind === 'lists'
        ? (view?.tiles.find((t) => t.key === panel?.key)?.label ?? 'The last run')
        : panel.kind === 'safety'
          ? (SAFETY.find((r) => r.key === panel?.key)?.title ?? '')
          : (AUDIO_STEP[panel.key]?.n ?? '');
  $: panelLast = panel?.kind === 'step' && status ? audioRowResult(panel.key, status) : '';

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
      loadError = status.available
        ? ''
        : `The audiobook cleanup is off on the server: ${status.error ?? ''}`;
      if (Date.now() - slowAt > SLOW_MS) void loadSlow();
    } catch (err) {
      if (!destroyed) loadError = describe(err);
    }
    if (!destroyed) {
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState !== 'hidden' ? POLL_MS : POLL_MS * 6
      );
    }
  }

  /** The two counts the status does not carry, read from their lists once a minute. */
  async function loadSlow() {
    slowAt = Date.now();
    // An older server does not count the groups with no choice: read them from the list.
    const open = countsOpenDups(status) ? null : await undecidedDups(api);
    if (destroyed) return;
    dups = open;
    try {
      changes = (await api.audioArrivals('library_review', 0, 1)).total;
    } catch {
      changes = null;
    }
  }

  async function resume(stop: AudioStop) {
    if (!stop.resume) return;
    actionError = '';
    busy = true;
    try {
      if (stop.resume.kind === 'run') status = await api.audioArrivalsResume();
      else for (const site of stop.resume.sites) await api.resumeSite(site);
      await refresh();
    } catch (err) {
      actionError = describe(err);
    } finally {
      busy = false;
    }
  }

  function stageState(i: number): 'done' | 'cur' | 'todo' {
    if (!view?.running || !view.at) return 'done';
    return i < view.at.stage ? 'done' : i === view.at.stage ? 'cur' : 'todo';
  }
  function rowState(i: number, j: number): 'done' | 'cur' | 'todo' {
    const s = stageState(i);
    if (s !== 'cur' || !view?.at) return s;
    return j < view.at.row ? 'done' : j === view.at.row ? 'cur' : 'todo';
  }

  $: stageLine = (g: RunStage, i: number): string => {
    if (!status) return '';
    const s = stageState(i);
    if (s === 'todo') return 'not yet';
    if (s === 'cur' && view?.at) return `step ${view.at.row + 1} of ${g.steps.length}`;
    if (view?.running) return audioStageTime(g, times) || 'done';
    return audioStageResult(g, status);
  };
  $: rowLine = (id: string, i: number, j: number): string => {
    if (!status) return '';
    const s = rowState(i, j);
    if (s === 'todo') return 'not yet';
    if (s === 'cur') return 'working now';
    const took = audioRowTime(id, times);
    return [audioRowResult(id, status), took].filter(Boolean).join(' · ');
  };
  $: stageNote = (g: RunStage): string => {
    const stopped = g.steps.filter((id) => stops.some((x) => x.step === id)).length;
    const waits = g.steps.filter((id) => needs.some((x) => x.step === id)).length;
    return [
      stopped ? `${n(stopped)} stopped` : '',
      waits ? `${n(waits)} ${waits === 1 ? 'waits' : 'wait'} for you` : ''
    ]
      .filter(Boolean)
      .join(' · ');
  };
</script>

{#if loadError && !status}
  <p class="c-notice mt-6" role="alert">{loadError}</p>
{:else if !status}
  <p class="c-rule-text mt-6 text-sm text-c-muted">Loading…</p>
{:else}
  <div class="cb" data-testid="audio-page">
    {#if loadError}<p class="c-notice" role="alert">{loadError}</p>{/if}
    {#if actionError}<p class="c-notice font-bold" role="alert">{actionError}</p>{/if}

    {#if status.available && !status.roots.ok}
      <div class="cb-alert" role="alert" data-testid="audio-not-reading">
        <b>An audiobook folder can’t be read.</b>
        <span>{status.roots.problem} Listening is not affected.</span>
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          on:click={() => (panel = { kind: 'safety', key: 'a_safe' })}>See more</button
        >
      </div>
    {/if}

    {#if stops.length}
      <section class="cb-stops" role="alert" aria-label="Stopped until you act">
        <h2 class="cb-sublabel">Stopped until you act</h2>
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
                  on:click={() => resume(stop)}
                  >{stop.resume.kind === 'run' ? 'Resume the run' : 'Resume'}</button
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
      </section>
    {/if}

    {#if view && stage7 && s7}
      <section class="c-tile cb-hero" aria-label="Daily run" data-testid="audio-daily-run">
        <div class="cb-hhead">
          <h2 class="font-mincho text-xl font-bold">Daily run</h2>
          <span class="cb-grow"></span>
          <button
            class="c-btn c-btn-ghost c-btn-sm"
            on:click={() => (panel = { kind: 'switch', key: 'switch' })}
            data-testid="audio-run-switch"
            >Adds new audiobooks: {MODE_WORD[stage7.mode] ?? stage7.mode}</button
          >
          <CleanupAudioArrivals
            {api}
            {library}
            {status}
            stage={stage7}
            pieces={['run']}
            onStatus={(next) => (status = next)}
          />
        </div>

        {#if view.blocked}
          <p class="cb-sub" data-testid="audio-run-blocked">
            {view.blocked}
            <button class="c-link" on:click={() => (panel = { kind: 'safety', key: 'built' })}
              >How this library was built ›</button
            >
          </p>
        {/if}

        <div class="cb-status" class:is-run={view.running} class:is-bad={view.bad}>
          <span class="cb-ic" aria-hidden="true">{view.running ? '…' : view.bad ? '!' : '✓'}</span>
          <div class="cb-statustext">
            {#if view.running && lines}
              <b data-testid="audio-run-head">{view.head} · {lines.stage}</b>
              <span class="cb-sub" data-testid="audio-run-step"
                >{lines.step}{view.sub ? ` · ${view.sub}` : ''}</span
              >
            {:else}
              <b data-testid="audio-run-head">{view.head}</b>
              <span class="cb-sub">{view.sub}</span>
            {/if}
          </div>
        </div>
        {#if view.running}
          <CleanupAudioArrivals
            {api}
            {library}
            {status}
            stage={stage7}
            pieces={['stands']}
            onStatus={(next) => (status = next)}
          />
        {/if}

        <div class="cb-lab"><span>{view.tilesLabel}</span></div>
        <div class="cb-figs">
          {#each view.tiles as t (t.key)}
            {#if t.count}
              <button
                class="cb-fig"
                class:is-act={t.key === 'better' || t.key === 'held'}
                on:click={() => (panel = { kind: 'lists', key: t.key, lists: t.lists })}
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
        <div class="cb-strip" style="--cb-stages: {stages.length}">
          {#each stages as g, i (g.n)}
            <button
              class="cb-stg is-{stageState(i)}"
              aria-expanded={openStage === i}
              on:click={() => (openStage = openStage === i ? null : i)}
              data-testid="audio-stage-strip-{i + 1}"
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
                  {stages[openStage].d}{!view.running && audioStageTime(stages[openStage], times)
                    ? ` Took ${audioStageTime(stages[openStage], times)}.`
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
                data-testid="audio-step-row-{id}"
              >
                <span class="cb-srmain">
                  <span class="cb-nm">{AUDIO_STEP[id].n}</span>
                  <span class="cb-w">{AUDIO_STEP[id].w.split('. ')[0].replace(/\.$/, '')}.</span>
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
    {:else}
      <div class="c-tile cb-empty" data-testid="audio-no-run">
        <b>No daily run in this library</b>The audiobook folders are not set up on the server.
      </div>
    {/if}

    <section aria-label="Needs you" data-testid="audio-needs">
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
      {#if !needs.length}
        <div class="c-tile cb-empty">
          <b>Nothing waits for you</b>The cleanup needs no decision from you in this library.
        </div>
      {:else}
        <div class="cb-inbox">
          {#each needs as need (need.step)}
            <button
              class="cb-ibx"
              on:click={() => (panel = { kind: 'step', key: need.step })}
              data-testid="audio-need-{need.step}"
            >
              <b>{n(need.count)}</b>
              <span><span>{need.title}</span><small>{need.until}</small></span>
            </button>
          {/each}
        </div>
      {/if}
    </section>

    <section aria-label="Safety and history">
      <div class="cb-sh">
        <h2 class="font-mincho text-xl font-bold">Safety and history</h2>
        <p class="cb-sub">
          What protects your library, and a record of what was done. Nothing here needs you.
        </p>
      </div>
      <div class="c-tile cb-rows">
        {#each SAFETY as r (r.key)}
          <button
            class="cb-srow"
            on:click={() => (panel = { kind: 'safety', key: r.key })}
            data-testid="audio-safety-{r.key}"
          >
            <span class="cb-srmain">
              <span class="cb-nm">{r.title}</span>
              <span class="cb-w">{r.what}</span>
            </span>
            <span
              class="cb-v"
              class:is-bad={(r.key === 'a_safe' && !status.roots.ok) ||
                (r.key === 'built' && stops.some((x) => x.step === 'built'))}
              >{r.key === 'built' && stops.some((x) => x.step === 'built')
                ? 'stopped, needs you'
                : safetyFigure(r.key)}</span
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
      subtitle={name}
      size="xl"
      placement="side"
      testid="audio-panel"
      on:close={() => {
        panel = null;
        void refresh();
        void loadSlow();
      }}
    >
      <div class="cb-panel">
        {#if panel.kind === 'step'}
          <p class="cb-what">{AUDIO_STEP[panel.key]?.w ?? ''}</p>
          {#if panelLast}
            <div class="cb-block">
              <h4>{panel.key.startsWith('a_') ? 'In the last run' : 'As it stands'}</h4>
              <p class="cb-big">{panelLast}</p>
            </div>
          {/if}
          {#if panel.key === 'a2' || panel.key === 'a3' || panel.key === 'a4' || panel.key === 'a5'}
            <p class="cb-sub">
              The run does this step and the three beside it in one go, so they share one time{audioStageTime(
                stages[1],
                times
              )
                ? `: ${audioStageTime(stages[1], times).split(',')[0]}`
                : ''}.
            </p>
          {/if}
          {#if working && view?.running && view.at && stages[view.at.stage]?.steps[view.at.row] === panel.key}
            <p class="cb-sub">The daily run is working on this step now.</p>
          {/if}
        {:else if panel.kind === 'switch'}
          <p class="cb-what">
            Whether the daily run adds new audiobooks to the library. Preview checks the new audio
            in your downloads and lists what it would add; On adds them.
          </p>
        {/if}
        <CleanupAudiobooks
          {api}
          {library}
          only={panel.kind === 'lists' ? 'lists' : panel.key}
          lists={panel.lists ?? []}
        />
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
