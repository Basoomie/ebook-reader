<script context="module" lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** One "Stopped until you act" box above the daily run. */
  export interface ShellStop {
    key: string;
    title: string;
    detail: string;
    /** The button that lifts the stop; null: none. */
    resumeLabel: string | null;
    /** "Open the step ›" / "Open the record ›"; null: nothing to open. */
    openLabel: string | null;
  }
  /** The red box at the top: nothing is written, or a folder can't be read. */
  export interface ShellAlert {
    title: string;
    text: string;
    button: string;
    testid: string;
  }
  /** The note under the run's status (the download folder is not read, the run can't work yet). */
  export interface ShellHeld {
    title: string;
    text: string;
    link: string;
    /** A link's address; without it the link is a button (`held` event). */
    href?: string;
    testid: string;
  }
  export interface ShellRun {
    /** "books" or "audiobooks": the switch reads "Adds new books: On". */
    noun: string;
    modeWord: string;
    running: boolean;
    bad: boolean;
    canStop: boolean;
    /** Asked to stop and still finishing: what it finishes first (the button reads "Stopping…"). */
    stopping?: string;
    canRunNow: boolean;
    head: string;
    sub: string;
    /** The run's steps done, 0 to 1; null: no bar. */
    fraction: number | null;
    /** "The run before: …", while a run works. */
    before: string;
    /** Lines under the status while no run works ("You asked for a run now. …"). */
    lines: { text: string; testid: string; status?: boolean }[];
    tilesLabel: string;
    runNowTestid: string;
  }
  export interface ShellTile {
    key: string;
    count: number;
    label: string;
    /** The tile that asks for the user (amber). */
    act: boolean;
  }
  export interface ShellStage {
    n: string;
    state: 'done' | 'cur' | 'todo';
    lead: string;
    rest: string;
    note: string;
  }
  export interface ShellStep {
    id: string;
    state: 'done' | 'cur' | 'todo';
    name: string;
    what: string;
    /** A step with nothing to open: a line, not a button. */
    flat: boolean;
    lead: string;
    rest: string;
    tags: { tone: 'bad' | 'warn' | 'pre'; text: string }[];
  }
  export interface ShellNeed {
    step: string;
    count: number;
    title: string;
    until: string;
  }
  /** A row of "Jobs outside the daily run" or "Safety and history". */
  export interface ShellRow {
    key: string;
    title: string;
    what: string;
    figure: string;
    /** The figure as a pill of this tone; without: plain grey text. */
    tone?: 'ok' | 'bad';
    /** A second grey figure ("3 wait for you"). */
    extra?: string;
  }
</script>

<script lang="ts">
  /**
   * The cleanup page of one library, as the prototype's `pageHTML` draws it, for Books and for
   * Audiobooks alike: what is stopped until you act, the daily run (status, tiles, the stages as a
   * strip and the open stage's steps), "Needs you", "Jobs outside the daily run" and "Safety and
   * history". The one markup and the one set of styles of the page: cleanup-books.svelte and
   * cleanup-audio-page.svelte only work out what it shows, so the two tabs cannot differ.
   * It draws; every click is an event for the page that owns the data.
   */
  import { createEventDispatcher } from 'svelte';
  import { n } from '$lib/cleanup/cleanup-text';
  import StepHint from './step/step-hint.svelte';
  import StepPill from './step/step-pill.svelte';

  /** "cleanup" or "audio": the start of every test id. */
  export let t: string;
  export let rootTestid: string;
  /** Nothing is known yet: only "Loading…". */
  export let loading = false;
  export let loadError = '';
  export let actionError = '';
  export let busy = false;
  export let alert: ShellAlert | null = null;
  export let stops: ShellStop[] = [];
  /** The daily run; null: this library has none to show. */
  export let run: ShellRun | null = null;
  /** In place of the daily run: why this library has none yet ('' with `run`). */
  export let noRun = '';
  export let held: ShellHeld | null = null;
  export let tiles: ShellTile[] = [];
  export let stages: ShellStage[] = [];
  /** The stage whose steps are open under the strip; null: none. */
  export let openStage: number | null = null;
  /** The open stage's sentence (with "Took …" when it is done). */
  export let stageText = '';
  export let steps: ShellStep[] = [];
  /** Under the strip: why this library has fewer stages than the first one; '' for none. */
  export let stagesWhy = '';
  export let needs: ShellNeed[] = [];
  /** False until the questions were counted: "nothing waits" is only said once that is known. */
  export let needsKnown = true;
  /** "14,644 best guesses you can check. …": the optional line under the questions; '' for none. */
  export let optional = '';
  export let jobs: ShellRow[] = [];
  export let safety: ShellRow[] = [];
  /** The paragraph under the safety rows. */
  export let safetyWhy: { lead: string; text: string } | null = null;

  const dispatch = createEventDispatcher<{
    alert: void;
    resume: string;
    openStop: string;
    switch: void;
    stop: void;
    runNow: void;
    held: void;
    tile: string;
    stage: number | null;
    step: string;
    need: ShellNeed;
    optional: void;
    job: string;
    safety: string;
  }>();

  $: os = openStage !== null && stages[openStage] ? openStage : null;
</script>

{#if loading}
  <p class="cb-wait">Loading…</p>
{:else}
  <div class="cb" data-testid={rootTestid}>
    {#if loadError}<p class="c-notice" role="alert">{loadError}</p>{/if}
    {#if actionError}<p class="c-notice font-bold" role="alert">{actionError}</p>{/if}

    {#if alert}
      <div class="cb-alert" role="alert" data-testid={alert.testid}>
        <b>{alert.title}</b>
        <span>{alert.text}</span>
        <button class="c-btn c-btn-secondary c-btn-sm" on:click={() => dispatch('alert')}
          >{alert.button}</button
        >
      </div>
    {/if}

    {#if stops.length}
      <div class="cb-stopwrap" role="alert" aria-label="Stopped until you act">
        <div class="cb-sublab">Stopped until you act</div>
        {#each stops as stop (stop.key)}
          <div class="cb-stop" data-testid="{t}-stop">
            <div>
              <b>{stop.title}</b>
              {#if stop.detail}<span>{stop.detail}</span>{/if}
            </div>
            <div class="cb-acts">
              {#if stop.resumeLabel}
                <button
                  class="c-btn c-btn-primary c-btn-sm"
                  disabled={busy}
                  on:click={() => dispatch('resume', stop.key)}>{stop.resumeLabel}</button
                >
              {/if}
              {#if stop.openLabel}
                <button
                  class="c-btn c-btn-ghost c-btn-sm"
                  on:click={() => dispatch('openStop', stop.key)}>{stop.openLabel}</button
                >
              {/if}
            </div>
          </div>
        {/each}
      </div>
    {/if}

    {#if run}
      <section aria-label="Daily run" data-testid="{t}-daily-run">
        <div class="cb-card cb-hero">
          <div class="cb-hhead">
            <h2>Daily run</h2>
            <span class="cb-grow"></span>
            <button
              class="c-btn c-btn-ghost c-btn-sm cb-mode"
              on:click={() => dispatch('switch')}
              data-testid="{t}-run-switch">Adds new {run.noun}: {run.modeWord}</button
            >
            {#if run.running}
              {#if run.stopping}
                <button class="c-btn c-btn-secondary" disabled data-testid="{t}-run-stop"
                  >Stopping…</button
                >
              {:else if run.canStop}
                <button
                  class="c-btn c-btn-secondary"
                  disabled={busy}
                  on:click={() => dispatch('stop')}
                  data-testid="{t}-run-stop">Stop the run</button
                >
              {/if}
            {:else if run.canRunNow}
              <button
                class="c-btn c-btn-primary"
                disabled={busy}
                on:click={() => dispatch('runNow')}
                data-testid={run.runNowTestid}>Run now</button
              >
            {/if}
          </div>

          <div class="cb-status" class:is-run={run.running} class:is-bad={run.bad}>
            <span class="cb-ic" aria-hidden="true">{run.running ? '…' : run.bad ? '!' : '✓'}</span>
            <div>
              <b data-testid="{t}-run-head">{run.head}</b>
              {#if run.running}
                <span class="cb-sub" data-testid="{t}-run-step">{run.sub}</span>
                {#if run.fraction !== null}
                  <div
                    class="cb-bar"
                    role="progressbar"
                    aria-label="The run's steps done"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.floor(run.fraction * 100)}
                  >
                    <i style="width: {run.fraction * 100}%" />
                  </div>
                {/if}
                {#if run.stopping}
                  <span class="cb-sub cb-runline" role="status" data-testid="{t}-run-stopping"
                    >{run.stopping}</span
                  >
                {/if}
                {#if run.before}<span class="cb-sub">{run.before}</span>{/if}
              {:else}
                <span class="cb-sub">{run.sub}</span>
                {#each run.lines as line (line.testid)}
                  <span
                    class="cb-sub cb-runline"
                    role={line.status ? 'status' : undefined}
                    data-testid={line.testid}>{line.text}</span
                  >
                {/each}
              {/if}
            </div>
          </div>

          {#if held}
            <div class="cb-held" data-testid={held.testid}>
              <b>{held.title}</b>
              <span
                >{held.text}
                {#if held.href}
                  <a class="c-link" href={held.href}>{held.link}</a>
                {:else}
                  <button class="c-link" on:click={() => dispatch('held')}>{held.link}</button>
                {/if}</span
              >
            </div>
          {/if}

          <div class="cb-lab"><span>{run.tilesLabel}</span></div>
          <div class="cb-figs">
            {#each tiles as tile (tile.key)}
              {#if tile.count}
                <button
                  class="cb-fig"
                  class:is-act={tile.act}
                  on:click={() => dispatch('tile', tile.key)}
                  data-testid="{t}-tile-{tile.key}"
                >
                  <b>{n(tile.count)}</b><span>{tile.label}</span><em>See them ›</em>
                </button>
              {:else}
                <div class="cb-fig is-zero" data-testid="{t}-tile-{tile.key}">
                  <b>0</b><span>{tile.label}</span><em aria-hidden="true">&nbsp;</em>
                </div>
              {/if}
            {/each}
          </div>

          <div class="cb-lab">
            <span>{run.running ? 'This run, stage by stage' : 'The run, stage by stage'}</span>
            <span class="cb-sub">Select a stage to see its steps</span>
          </div>
          <div class="cb-strip cb-n{stages.length}">
            {#each stages as g, i (g.n)}
              <button
                class="cb-stg is-{g.state}"
                aria-expanded={os === i}
                on:click={() => dispatch('stage', i)}
                data-testid="{t}-stage-{i + 1}"
              >
                <span class="cb-dot">{g.state === 'done' ? '✓' : i + 1}</span>
                <span class="cb-tx">
                  <span class="cb-nm">{g.n}</span>
                  <span class="cb-rs"
                    >{#if g.lead}<b>{g.lead}</b>{/if}{g.rest || '\u00a0'}</span
                  >
                  {#if g.note}<span class="cb-at">{g.note}</span>{/if}
                </span>
              </button>
            {/each}
          </div>

          {#if os !== null}
            <div
              class="cb-spanel"
              role="region"
              aria-label={stages[os].n}
              data-testid="{t}-stage-panel"
            >
              <div class="cb-ph">
                <div>
                  <h3>Stage {os + 1} · {stages[os].n}</h3>
                  <p>{stageText}</p>
                </div>
                <button
                  class="cb-x"
                  aria-label="Close this stage"
                  on:click={() => dispatch('stage', null)}>✕</button
                >
              </div>
              {#each steps as step (step.id)}
                <svelte:element
                  this={step.flat ? 'div' : 'button'}
                  class="cb-sr is-{step.state}"
                  class:is-flat={step.flat}
                  role={step.flat ? undefined : 'button'}
                  on:click={() => {
                    if (!step.flat) dispatch('step', step.id);
                  }}
                  data-testid="{t}-step-{step.id}"
                >
                  <span>
                    <span class="cb-n">{step.name}</span>
                    <span class="cb-w">{step.what}</span>
                  </span>
                  <span class="cb-v">
                    {#if step.lead}<b>{step.lead}</b>{/if}{step.rest}
                    {#if step.tags.length}
                      <span class="cb-tags">
                        {#each step.tags as tag (tag.text)}
                          <span class="cb-tag is-{tag.tone}">{tag.text}</span>
                        {/each}
                      </span>
                    {/if}
                  </span>
                  <span class="cb-chev" aria-hidden="true">{step.flat ? '' : '›'}</span>
                </svelte:element>
              {/each}
            </div>
          {/if}
          {#if stagesWhy}<p class="cb-why" data-testid="{t}-stages-why">{stagesWhy}</p>{/if}
        </div>
      </section>
    {:else if noRun}
      <section aria-label="Daily run" data-testid="{t}-daily-run">
        <div class="cb-card cb-empty" data-testid="{t}-run-blocked">
          <b>No daily run in this library yet</b>{noRun}
        </div>
      </section>
    {/if}

    <section aria-label="Needs you" data-testid="{t}-needs">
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
      {#if !needs.length && !optional}
        <div class="cb-card cb-empty">
          {#if needsKnown}
            <b>Nothing waits for you</b>The cleanup needs no decision from you in this library.
          {:else}
            Checking what waits for you…
          {/if}
        </div>
      {:else}
        {#if needs.length}
          <div class="cb-inbox">
            {#each needs as need (need.step)}
              <button
                class="cb-ibx"
                on:click={() => dispatch('need', need)}
                data-testid="{t}-need-{need.step}"
              >
                <b>{n(need.count)}</b>
                <div><span>{need.title}</span><small>{need.until}</small></div>
              </button>
            {/each}
          </div>
        {/if}
        {#if optional}
          <button
            class="cb-optline"
            on:click={() => dispatch('optional')}
            data-testid="{t}-guesses"
          >
            <span><b>Optional:</b> {optional}</span>
            <span class="cb-chev" aria-hidden="true">›</span>
          </button>
        {/if}
      {/if}
    </section>

    {#if jobs.length}
      <section aria-label="Jobs outside the daily run">
        <div class="cb-sh">
          <h2>Jobs outside the daily run</h2>
          <p>
            They work on books you already have, at their own pace, and never hold up the daily run.
          </p>
        </div>
        <div class="cb-card cb-rows">
          {#each jobs as r (r.key)}
            <button
              class="cb-srow"
              on:click={() => dispatch('job', r.key)}
              data-testid="{t}-job-{r.key}"
            >
              <div>
                <div class="cb-n">{r.title}</div>
                <div class="cb-d">{r.what}</div>
              </div>
              <div class="cb-r">
                {#if r.figure}<span class="cb-sub" data-testid="{t}-job-{r.key}-state"
                    >{r.figure}</span
                  >{/if}
                {#if r.extra}<span class="cb-sub">{r.extra}</span>{/if}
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
        {#each safety as r (r.key)}
          <button
            class="cb-srow"
            on:click={() => dispatch('safety', r.key)}
            data-testid="{t}-safety-{r.key}"
          >
            <div>
              <div class="cb-n">{r.title}</div>
              <div class="cb-d">{r.what}</div>
            </div>
            <div class="cb-r">
              {#if r.tone}
                <StepPill tone={r.tone}>{r.figure}</StepPill>
              {:else}
                <span class="cb-sub">{r.figure}</span>
              {/if}
            </div>
            <span class="cb-chev" aria-hidden="true">›</span>
          </button>
        {/each}
      </div>
      {#if safetyWhy}
        <StepHint><b>{safetyWhy.lead}</b> {safetyWhy.text}</StepHint>
      {/if}
    </section>
  </div>
{/if}

<style>
  .cb {
    margin-top: 4px;
    font-size: 15px;
    line-height: 1.5;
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
    font-size: 22px;
    font-weight: 700;
    line-height: 1.15;
  }
  /* The run's switch: a plain link-coloured button (the prototype's `.btn.g`). */
  .cb-mode {
    color: var(--c-link);
    font-weight: 600;
  }
  /* "Run now" and "Stop the run": the page's own text size (the prototype's `.btn`). */
  .cb-hhead .c-btn-primary,
  .cb-hhead .c-btn-secondary {
    font-size: 15px;
  }
  .cb-why {
    margin: 12px 0 0;
    max-width: 86ch;
    color: var(--c-muted);
    font-size: 13px;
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
  .cb-status .cb-bar {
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
    border: 2px solid var(--c-line-strong);
    border-radius: 50%;
    width: 22px;
    height: 22px;
    background: var(--c-bg);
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
    border-color: var(--c-fill);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--c-fill) 30%, transparent);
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
    font-family: 'Shippori Mincho', serif;
    font-size: 17px;
    font-weight: 700;
    line-height: 1.15;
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
  }
</style>
