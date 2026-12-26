<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Stage 4 on /cleanup (WP20d; On and the AI check from WP20e): the online sources. The fetch container's queues
   * (per site: answered, left, challenge pages, measured pace, time left, back-off or pause), the
   * books looked up, the author readings and Natively, the check on the labeled books per field
   * beside the measured numbers, and what it would change, field by field, with each value's
   * source; the AI check (both models, setup E) and its gate; On once the AI check is done.
   */
  import { createEventDispatcher } from 'svelte';
  import type {
    AuthorReading,
    CleanupApi,
    CleanupStage,
    Stage4Gate,
    Stage4GuessOther,
    Stage4GuessSeries,
    Stage4Proposal,
    Stage4Status,
    StageMode
  } from '$lib/cleanup/cleanup-api';
  import { n, pauseTitle } from '$lib/cleanup/cleanup-text';
  import {
    FIELD_NAMES,
    SITE_NAMES,
    readingLine,
    timeLeftLine,
    aiBooksLine,
    aiGateRows,
    aiMangaGateRows,
    aiBar,
    writeBar,
    writtenLine,
    aiLine,
    booksLine,
    lookupBar,
    rereadBar,
    fieldCounts,
    gateRows,
    mangaGateRows,
    nativelyLine,
    readingsLine,
    siteLine,
    sourceName,
    valueText,
    GUESS_FIELDS,
    seriesNumberText,
    seriesOrderLine
  } from '$lib/cleanup/stage4-text';
  import ListPager from '$lib/components/list-pager.svelte';
  import { formatWhen } from '$lib/notes/notes-format';
  import StepBlock from './step/step-block.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepList from './step/step-list.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  export let stage: CleanupStage;
  export let status: Stage4Status | null;
  export let setMode: (stage: CleanupStage, mode: StageMode) => void;
  export let analyseAgain: (stage: number) => void;

  const dispatch = createEventDispatcher<{ changed: void }>();

  // On waits for the AI check (WP20e): the confirmed values and best guesses come from it.
  $: aiDone = status?.ai?.phase === 'done' && !status.ai.error;
  $: aiProgress = aiBar(status?.ai);
  $: writeProgress = writeBar(status?.write, stage.mode);
  $: lookupProgress = status ? lookupBar(status) : null;
  $: rereadProgress = status ? rereadBar(status) : null;
  $: written = writtenLine(status?.write, stage.mode);
  $: unconfirmedTotal = (status?.unconfirmed ?? []).reduce((a, u) => a + u.n, 0);

  $: gate = ((stage.precision as { gate?: Stage4Gate }).gate ?? null) as Stage4Gate | null;
  $: progress = stage.progress as {
    phase?: string;
    readDone?: number;
    readTotal?: number;
    error?: string | null;
  };

  let busySite = '';
  let message = '';
  // Stage 4's own pause (its batches' planner, e.g. Calibre changed under the next books).
  let resuming = false;
  async function resumeStage() {
    resuming = true;
    try {
      await api.resumeStage(4);
      dispatch('changed');
    } catch (err) {
      message = (err as Error).message;
    } finally {
      resuming = false;
    }
  }
  async function resumeSite(site: string) {
    busySite = site;
    try {
      await api.resumeSite(site);
      dispatch('changed');
    } finally {
      busySite = '';
    }
  }
  async function retrySite(site: string) {
    busySite = site;
    try {
      const r = await api.retrySite(site);
      message = `${SITE_NAMES[site] ?? site}: ${n(r.retried.requests)} requests asked again, ${n(r.retried.books)} books looked up again.`;
      dispatch('changed');
    } finally {
      busySite = '';
    }
  }

  let askingAgain = false;
  async function askAiAgain() {
    askingAgain = true;
    try {
      const r = await api.askAiAgain();
      message = `AI check: ${n(r.questions)} given-up questions asked again; every book is then decided again.`;
      dispatch('changed');
    } finally {
      askingAgain = false;
    }
  }

  // What it would change: one field and class at a time, 50 per page.
  let field = 'title';
  let cls = '';
  let offset = 0;
  let items: Stage4Proposal[] = [];
  let total = 0;
  let loading = false;
  let listError = '';
  async function load() {
    loading = true;
    listError = '';
    try {
      const r = await api.stage4Proposals({ field, cls: cls || undefined, offset });
      items = r.items;
      total = r.total;
    } catch (err) {
      listError = (err as Error).message;
    } finally {
      loading = false;
    }
  }

  // Best guesses (series-order follow-up): every value written as a best guess, so none goes
  // unnoticed: series whole and in order, then books outside a series.
  const GUESS_PAGE = 20;
  let guessKind: 'series' | 'other' = 'series';
  let guessPage = 1;
  let guessTotal = 0;
  let guessSeries: Stage4GuessSeries[] = [];
  let guessOther: Stage4GuessOther[] = [];
  let guessLoading = false;
  let guessError = '';
  $: guessPages = Math.max(1, Math.ceil(guessTotal / GUESS_PAGE));
  $: seriesLine = seriesOrderLine(status?.ai?.seriesOrder);
  async function loadGuesses() {
    guessLoading = true;
    guessError = '';
    try {
      const offset = (guessPage - 1) * GUESS_PAGE;
      if (guessKind === 'series') {
        const r = await api.stage4GuessSeries(offset, GUESS_PAGE);
        guessSeries = r.series;
        guessTotal = r.total;
      } else {
        const r = await api.stage4GuessOther(offset, GUESS_PAGE);
        guessOther = r.books;
        guessTotal = r.total;
      }
    } catch (err) {
      guessError = (err as Error).message;
    } finally {
      guessLoading = false;
    }
  }

  let readingState = 'generated';
  let readings: AuthorReading[] = [];
  let readingsTotal = 0;
  // The server gives the names 100 at a time.
  const READINGS_PAGE = 100;
  let readingsOffset = 0;
  async function loadReadings(offset = 0) {
    readingsOffset = offset;
    try {
      const r = await api.stage4Readings(readingState, offset);
      readings = r.items;
      readingsTotal = r.total;
    } catch (err) {
      listError = (err as Error).message;
    }
  }

  // What the panel's blocks show, all made from the same status.
  const asMode = (v: string) => v as StageMode;
  const percentText = (v: number | null) => (v === null ? '–' : `${v.toFixed(1)} %`);

  $: off = stage.mode === 'off';
  $: timeLeft = status && !off ? timeLeftLine(status) : '';
  // The lookups' bar ends with the same time as the line above it: said once, by the line.
  $: bars = [
    { id: 'write', bar: writeProgress },
    { id: 'reread', bar: rereadProgress },
    {
      id: 'lookup',
      bar: lookupProgress && timeLeft ? { ...lookupProgress, eta: null } : lookupProgress
    },
    { id: 'ai', bar: aiProgress }
  ].flatMap((b) => (b.bar ? [{ id: b.id, bar: b.bar }] : []));
  $: reading = status && !off && progress.phase === 'read' ? readingLine(status) : '';
  $: aiWorking = !!status?.ai && status.ai.phase !== 'done';
  $: standing =
    !off &&
    !!(timeLeft || reading || status?.waiting || bars.length || aiWorking || status?.ai?.wait);
  $: pausedSites = (status?.sites ?? []).filter((s) => s.enabled && s.pausedReason);
  /** Stores stopped for one reason are one note (Amazon's pages, search and covers stop together). */
  $: pausedGroups = [...new Set(pausedSites.map((s) => s.pausedReason))].map((reason) => {
    const sites = pausedSites.filter((s) => s.pausedReason === reason);
    const names = sites.map((s) => SITE_NAMES[s.site] ?? s.site);
    const waits = sites.reduce((a, s) => a + s.queued + s.leased, 0);
    return {
      reason,
      sites,
      names:
        names.length < 2
          ? names.join('')
          : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`,
      waits
    };
  });
  $: readingCount = status
    ? status.readings
        .filter((r) => ['found', 'generated', 'none'].includes(r.state))
        .reduce((a, r) => a + r.n, 0)
    : null;
  $: labeled = labeledRows(gate);
  $: heldBack = labeled.filter((r) => !r.ok).map((r) => r.name);
  $: tech = techLines(status, written, seriesLine);

  /** The labeled books' table: each field (the manga and picture-only books' group after), right against its bar. */
  function labeledRows(g: Stage4Gate | null) {
    if (!g) return [];
    const fields = Object.values(g.fields);
    const text = gateRows(g).map((row, i) => ({
      name: row.field,
      right: percentText(fields[i].percent),
      bar: `${fields[i].bar} %`,
      more: `${row.auto} · ${row.the600} · ${row.checkD}`,
      ok: !row.below
    }));
    const mangaFields = fields.filter((f) => f.manga);
    const manga = mangaGateRows(g).map((row, i) => ({
      name: `${row.field} (manga)`,
      right: percentText(mangaFields[i].manga?.percent ?? null),
      bar: `${mangaFields[i].bar} %`,
      more: row.auto,
      ok: !row.below
    }));
    return [...text, ...manga];
  }

  function trustText(names: string[], books: number): string {
    if (!names.length)
      return `On the ${n(books)} labeled books every field is at or above its bar.`;
    return names.length === 1
      ? `One field is below its bar on the labeled books: ${names[0]}, ${n(books)} checked. Only that field is held back.`
      : `${n(names.length)} fields are below their bar on the labeled books: ${names.join(', ')}, ${n(books)} checked. Only those fields are held back.`;
  }

  /** What the step does that its switch does not say. */
  const FACTS = [
    'The stores are asked through the VPN.',
    'A book’s format and edition are not written by this step: “Genres and tags” writes them.'
  ];
  /** What happens to a value no source confirms: said the same way wherever it is said. */
  const BEST_GUESS_RULE =
    'A best guess is not written: it waits for you in Review. The one exception is a title change that only drops a series tag or an edition word, which is written.';

  /** Every remaining status line, for "Every number of this step". */
  function techLines(s: Stage4Status | null, writtenText: string | null, series: string | null) {
    const lines: { id: string; text: string }[] = [];
    const add = (id: string, text: string | null) => {
      if (text) lines.push({ id, text });
    };
    add('cleanup-stage-4-written', writtenText);
    if (!s) return lines;
    add('cleanup-stage-4-books', booksLine(s));
    if (s.ai && s.ai.phase === 'done') add('cleanup-stage-4-ai', aiLine(s.ai));
    add('cleanup-stage-4-series-order', series);
    add('', readingsLine(s));
    add('', nativelyLine(s));
    if (s.fields.length)
      add(
        'cleanup-stage-4-fields',
        `Would change: ${fieldCounts(s)
          .map((f) => `${f.label} ${n(f.auto)} automatically, ${n(f.review)} for review`)
          .join(' · ')}`
      );
    const f = s.fetcher;
    add(
      'cleanup-fetcher',
      [
        `The program that asks the stores: ${f.online ? 'running' : 'not running'}`,
        f.lastSeenAt ? `last seen ${formatWhen(f.lastSeenAt)}` : '',
        f.version ?? '',
        f.sudachi ?? '',
        f.problem ?? '',
        `Amazon pace: ${s.amazonPace}`
      ]
        .filter(Boolean)
        .join(' · ')
    );
    return lines;
  }

  $: aiMangaBooks = status?.ai?.gate?.manga?.books ?? 0;
  $: totals = totalsOf(status, unconfirmedTotal);

  /** "All your books so far": what is written, what is left to write, the best guesses. */
  function totalsOf(s: Stage4Status | null, guesses: number) {
    const w = s?.write;
    const items: { n: string; label: string }[] = [];
    if (w) {
      items.push({ n: n(w.changes.done), label: 'changes written' });
      items.push({ n: n(w.books.done), label: 'books changed' });
      if (w.changes.total > w.changes.done)
        items.push({ n: n(w.changes.total - w.changes.done), label: 'changes left to write' });
    }
    items.push({ n: n(guesses), label: 'best guesses, marked' });
    return items;
  }
</script>

<div class="flex flex-col gap-4" data-testid="cleanup-stage-4">
  {#if !off}
    {#if stage.pauseReason}
      <StepNote
        text="{pauseTitle(stage.pauseReason)}. {stage.pauseDetail ?? ''}"
        testid="cleanup-paused-4"
      >
        <button class="c-btn c-btn-primary c-btn-sm" disabled={resuming} on:click={resumeStage}>
          Resume
        </button>
        {#if stage.pauseReason === 'library_changed'}
          <button class="c-btn c-btn-secondary c-btn-sm" on:click={() => analyseAgain(4)}>
            Run again over every book
          </button>
        {/if}
      </StepNote>
    {/if}
    {#if status && !status.fetcher.online}
      <StepNote
        text="The program that asks the stores is not running: nothing is looked up until it is back."
        testid="cleanup-fetcher-offline"
      />
    {/if}
    {#each pausedGroups as g (g.reason)}
      <StepNote
        text="Not asking {g.names}: {g.reason}. Until you resume, {g.waits === 1
          ? '1 lookup waits'
          : `${n(g.waits)} lookups wait`}."
        testid="cleanup-site-problem-{g.sites[0].site}"
      >
        <button
          class="c-btn c-btn-primary c-btn-sm"
          disabled={busySite !== ''}
          on:click={async () => {
            for (const s of g.sites) await resumeSite(s.site);
          }}>Resume</button
        >
      </StepNote>
    {/each}
    {#if progress.error}
      <p class="c-notice text-sm" role="alert">This step failed: {progress.error}</p>
    {/if}
    {#if status?.ai?.error}
      <p class="c-notice text-sm" role="alert">
        The AI models’ check failed: {status.ai.error}
      </p>
    {/if}
  {/if}
  {#if message}<p class="text-sm">{message}</p>{/if}

  {#if standing && status}
    <StepBlock title="Where it stands">
      {#if timeLeft}
        <p class="text-sm font-medium" data-testid="cleanup-stage-4-time-left">{timeLeft}</p>
      {/if}
      {#if reading}
        <p class="text-sm" data-testid="cleanup-stage-4-reading">{reading}</p>
      {/if}
      {#if status.waiting && !progress.error}
        <p class="text-sm text-c-muted" data-testid="cleanup-waiting-4">{status.waiting}</p>
      {/if}
      {#if status.ai && aiWorking}
        <p class="text-sm" data-testid="cleanup-stage-4-ai">{aiLine(status.ai)}</p>
      {/if}
      {#each bars as b (b.id)}
        <div class="flex flex-col gap-1" data-testid="cleanup-stage-4-{b.id}-progress">
          <div class="flex flex-wrap justify-between gap-x-4 text-sm">
            <span>{b.bar.label}</span>
            <span>{Math.floor(b.bar.fraction * 100)} %{b.bar.eta ? ` · ${b.bar.eta}` : ''}</span>
          </div>
          <div
            class="c-progress h-2 overflow-hidden rounded-full bg-c-track"
            role="progressbar"
            aria-label={b.bar.label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.floor(b.bar.fraction * 100)}
          >
            <div class="h-full bg-c-fill" style="width: {b.bar.fraction * 100}%" />
          </div>
        </div>
      {/each}
      {#if status.ai?.wait}
        <p class="c-notice text-sm" role="alert" data-testid="cleanup-stage-4-ai-wait">
          {status.ai.wait}
        </p>
      {/if}
    </StepBlock>
  {/if}

  {#if status?.write || unconfirmedTotal}
    <StepBlock title="All your books so far">
      <StepStats items={totals} />
    </StepBlock>
  {/if}

  <StepBlock title="Its lists">
    <StepList
      name={stage.mode === 'on' ? 'What it changed' : 'What it would change'}
      count={null}
      sub="One field at a time: the old value, the new one, and where it came from."
      testid="cleanup-stage-4-list"
      on:open={() => load()}
    >
      <div class="flex flex-wrap gap-2">
        <label class="flex flex-col text-sm"
          >Field
          <select class="c-input" bind:value={field} on:change={() => ((offset = 0), load())}>
            {#each Object.entries(FIELD_NAMES) as [id, label] (id)}<option value={id}
                >{label}</option
              >{/each}
          </select>
        </label>
        <label class="flex flex-col text-sm"
          >Which
          <select class="c-input" bind:value={cls} on:change={() => ((offset = 0), load())}>
            <option value="">All</option>
            <option value="auto">Automatic</option>
            <option value="review">For review</option>
          </select>
        </label>
      </div>
      {#if listError}<p class="text-sm" role="alert">{listError}</p>{/if}
      <p class="text-sm text-c-muted">{loading ? 'Loading…' : `${n(total)} books`}</p>
      <ul class="flex flex-col gap-2 text-sm">
        {#each items as p (p.id)}
          <li class="flex flex-col gap-0.5 border-b py-2" style="border-color: var(--c-line)">
            <span class="font-medium">{p.title ?? `Calibre ${p.calibreId}`}</span>
            <span>{valueText(p.old)} → <b>{valueText(p.new)}</b></span>
            <span class="text-c-muted"
              >{p.class === 'auto'
                ? p.evidence?.unconfirmed
                  ? 'Best guess, written'
                  : 'Automatic'
                : 'For review'} · from {sourceName(p.source)}{p.reason
                ? ` · ${p.reason}`
                : ''}</span
            >
          </li>
        {/each}
      </ul>
      {#if total > 50}
        <div class="flex items-center gap-2 text-sm">
          <button
            class="c-btn c-btn-ghost c-btn-sm"
            disabled={offset === 0}
            on:click={() => ((offset = Math.max(0, offset - 50)), load())}>Previous</button
          >
          <span>{n(offset + 1)}-{n(Math.min(total, offset + 50))} of {n(total)}</span>
          <button
            class="c-btn c-btn-ghost c-btn-sm"
            disabled={offset + 50 >= total}
            on:click={() => ((offset += 50), load())}>Next</button
          >
        </div>
      {/if}
    </StepList>

    <StepList
      name="Best guesses"
      count={unconfirmedTotal || null}
      sub="Values no source confirms. {BEST_GUESS_RULE} Those an earlier run wrote stay marked. Series are shown whole, in their order, with each guessed number marked."
      testid="cleanup-stage-4-guesses"
      on:open={() => loadGuesses()}
    >
      <label class="flex flex-col text-sm"
        >Show
        <select
          class="c-input"
          bind:value={guessKind}
          on:change={() => ((guessPage = 1), loadGuesses())}
          data-testid="cleanup-stage-4-guesses-kind"
        >
          <option value="series">Series</option>
          <option value="other">Books outside a series</option>
        </select>
      </label>
      {#if guessError}<p class="text-sm" role="alert">{guessError}</p>{/if}
      <p class="text-sm text-c-muted">
        {guessLoading
          ? 'Loading…'
          : guessKind === 'series'
            ? `${n(guessTotal)} series`
            : `${n(guessTotal)} books`}
      </p>
      {#if guessKind === 'series'}
        <ul class="flex flex-col gap-3 text-sm" data-testid="cleanup-stage-4-guesses-series">
          {#each guessSeries as s (s.series)}
            <li class="flex flex-col gap-1 border-b pb-2" style="border-color: var(--c-line)">
              <span class="font-medium">{s.series}</span>
              <ol class="flex flex-col gap-0.5">
                {#each s.books as b (b.calibreId)}
                  <li class={b.guess || b.review ? '' : 'text-c-muted'}>
                    <span class="tabular-nums">{seriesNumberText(b.index)}</span> · {b.title ||
                      `Calibre ${b.calibreId}`}
                    {#if b.review}<span class="font-medium">
                        · For review: {b.review}</span
                      >{:else if b.guess}<span class="font-medium">
                        · Best guess{b.reason ? `: ${b.reason}` : ''}</span
                      >{/if}
                    {#each b.fields as f (f.field)}
                      <span>{` · ${GUESS_FIELDS[f.field] ?? f.field} is a best guess`}</span>
                    {/each}
                  </li>
                {/each}
              </ol>
            </li>
          {/each}
        </ul>
      {:else}
        <ul class="flex flex-col gap-2 text-sm" data-testid="cleanup-stage-4-guesses-other">
          {#each guessOther as b (b.calibreId)}
            <li class="flex flex-col gap-0.5 border-b py-2" style="border-color: var(--c-line)">
              <span class="font-medium">{b.title || `Calibre ${b.calibreId}`}</span>
              {#each b.fields as f (f.field)}
                <span
                  >{GUESS_FIELDS[f.field] ?? f.field}: {valueText(f.value)}{f.reason
                    ? ` · ${f.reason}`
                    : ''}</span
                >
              {/each}
            </li>
          {/each}
        </ul>
      {/if}
      {#if guessPages > 1}
        <ListPager
          page={guessPage}
          pages={guessPages}
          label="Best guesses"
          testid="cleanup-stage-4-guesses"
          on:go={(e) => ((guessPage = e.detail), loadGuesses())}
        />
      {/if}
    </StepList>

    <StepList
      name="Author readings"
      count={readingCount}
      sub="How each author's name is read. Readings come from Web NDL Authorities (National Diet Library); a name it does not have gets a generated reading."
      testid="cleanup-stage-4-readings"
      on:open={() => loadReadings()}
    >
      <label class="flex flex-col text-sm"
        >Show
        <select class="c-input" bind:value={readingState} on:change={() => loadReadings()}>
          <option value="generated">Generated (to check by eye)</option>
          <option value="found">From Web NDL Authorities</option>
          <option value="none">Without a reading</option>
        </select>
      </label>
      {#if listError}<p class="text-sm" role="alert">{listError}</p>{/if}
      <p class="text-sm text-c-muted">{n(readingsTotal)} names</p>
      <ul class="flex flex-col gap-1 text-sm">
        {#each readings as r (r.name)}
          <li>
            {r.name}{r.reading ? ` · ${r.reading}` : ''}{r.ambiguous
              ? ' · several authorities'
              : ''}
          </li>
        {/each}
      </ul>
      {#if readingsTotal > READINGS_PAGE}
        <div class="flex items-center gap-2 text-sm">
          <button
            class="c-btn c-btn-ghost c-btn-sm"
            disabled={readingsOffset === 0}
            on:click={() => loadReadings(Math.max(0, readingsOffset - READINGS_PAGE))}
            >Previous</button
          >
          <span
            >{n(readingsOffset + 1)}-{n(Math.min(readingsTotal, readingsOffset + READINGS_PAGE))} of
            {n(readingsTotal)}</span
          >
          <button
            class="c-btn c-btn-ghost c-btn-sm"
            disabled={readingsOffset + READINGS_PAGE >= readingsTotal}
            on:click={() => loadReadings(readingsOffset + READINGS_PAGE)}>Next</button
          >
        </div>
      {/if}
    </StepList>

    {#if status}
      <StepList
        name="The stores, one by one"
        sub="Each store the cleanup asks, how many answers it holds, and whether it is working. An answer is stored for good and never asked or paid for twice."
        testid="cleanup-sites"
      >
        {#if message}<p class="text-sm">{message}</p>{/if}
        {#each status.sites as s (s.site)}
          <div
            data-testid={s.enabled && !s.pausedReason && s.failed > 0
              ? `cleanup-site-problem-${s.site}`
              : undefined}
          >
            <StepTool title={SITE_NAMES[s.site] ?? s.site} what={siteLine(s)}>
              <p slot="more" class="text-sm font-bold">
                {s.enabled ? (s.pausedReason ? 'Stopped' : 'Working') : ''}
              </p>
              {#if s.enabled && s.pausedReason}
                <button
                  class="c-btn c-btn-primary c-btn-sm"
                  disabled={busySite === s.site}
                  on:click={() => resumeSite(s.site)}>Resume</button
                >
              {/if}
              {#if s.enabled && s.failed > 0}
                <button
                  class="c-btn c-btn-secondary c-btn-sm"
                  disabled={busySite === s.site}
                  on:click={() => retrySite(s.site)}>Ask the given-up ones again</button
                >
              {/if}
            </StepTool>
          </div>
        {/each}
      </StepList>
    {/if}

    {#if gate || status?.ai?.gate}
      <StepList
        name="Checked on the labeled books"
        sub="Labeled books are books whose right answers were checked by hand. Before this step may write a field, it must get that field right on them at least as often as the bar says."
      >
        {#if gate}
          <div class="flex flex-col gap-2" data-testid="cleanup-gate-4">
            <p class="text-sm font-medium">
              By the rules, on {n(gate.books)} labeled books ({formatWhen(gate.at)}){gate.mangaBooks
                ? `, ${n(gate.mangaBooks)} of them manga and picture-only books`
                : ''}
            </p>
            <div class="overflow-x-auto">
              <table class="w-full text-left text-sm">
                <thead>
                  <tr>
                    <th class="pr-4">What is checked</th>
                    <th class="pr-4">Right</th>
                    <th class="pr-4">Needs at least</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {#each labeled as row (row.name)}
                    <tr class="border-t align-top" style="border-color: var(--c-line)">
                      <td class="py-1 pr-4">
                        {row.name}
                        <span class="block text-c-muted">{row.more}</span>
                      </td>
                      <td class="py-1 pr-4 tabular-nums">{row.right}</td>
                      <td class="py-1 pr-4 tabular-nums">{row.bar}</td>
                      <td class="py-1 {row.ok ? '' : 'font-bold'}"
                        >{row.ok ? '✓ passes' : '✗ held back'}</td
                      >
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            <p class="text-sm">
              Edition: {gate.kind.percent === null ? '–' : `${gate.kind.percent.toFixed(1)} %`} right
              ({n(gate.kind.right)} of {n(gate.kind.all)})
            </p>
          </div>
        {/if}
        {#if status?.ai?.gate}
          <div class="flex flex-col gap-2" data-testid="cleanup-ai-gate-4">
            <p class="text-sm font-medium">
              After the AI models’ check, on {n(status.ai.gate.books)} labeled books{aiMangaBooks
                ? `, ${n(aiMangaBooks)} of them manga and picture-only books`
                : ''}
            </p>
            <div class="overflow-x-auto">
              <table class="w-full text-left text-sm">
                <thead>
                  <tr>
                    <th class="pr-4">What is checked</th>
                    <th class="pr-4">Confirmed values</th>
                    <th class="pr-4">Every value</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {#each aiGateRows(status.ai) as row (row.field)}
                    <tr class="border-t align-top" style="border-color: var(--c-line)">
                      <td class="py-1 pr-4">{row.field}</td>
                      <td class="py-1 pr-4">{row.confirmed}</td>
                      <td class="py-1 pr-4">{row.all} · {row.checkD}</td>
                      <td class="py-1 {row.below ? 'font-bold' : ''}"
                        >{row.below ? '✗ held back' : '✓ passes'}</td
                      >
                    </tr>
                  {/each}
                  {#each aiMangaGateRows(status.ai) as row (row.field)}
                    <tr class="border-t align-top" style="border-color: var(--c-line)">
                      <td class="py-1 pr-4">{row.field} (manga)</td>
                      <td class="py-1 pr-4">{row.confirmed}</td>
                      <td class="py-1 pr-4">{row.all}</td>
                      <td class="py-1 {row.below ? 'font-bold' : ''}"
                        >{row.below ? '✗ held back' : '✓ passes'}</td
                      >
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            {#if aiBooksLine(status.ai)}<p class="text-sm">{aiBooksLine(status.ai)}</p>{/if}
            <p class="text-sm">
              Answers not in the evidence (dropped): {n(status.ai.invented)}
              {#if status.ai.flaggedAgainstRules}
                · both models against the rules:
                {Object.entries(status.ai.flaggedAgainstRules)
                  .map(([k, v]) => `${k} ${n(v)}`)
                  .join(', ') || 'none'}
              {/if}
            </p>
          </div>
        {/if}
      </StepList>
    {/if}
  </StepBlock>

  {#if gate || status?.ai?.gate}
    <StepBlock title="Can it be trusted?">
      {#if gate}
        <div data-testid="cleanup-gate-summary-4">
          <StepCheck ok={heldBack.length === 0} text={trustText(heldBack, gate.books)} />
        </div>
      {/if}
      {#if status?.ai?.gate}
        <div data-testid="cleanup-stage-4-ai-gate">
          <StepCheck
            ok={status.ai.gate.passed}
            text={status.ai.gate.passed
              ? 'The AI models’ check passes on the labeled books.'
              : `After the AI models’ check, held back: ${status.ai.gate.below.join(', ') || 'no labeled books'}.`}
          />
        </div>
      {/if}
    </StepBlock>
  {/if}

  {#if (status?.ai?.answers?.failed ?? 0) > 0}
    <StepBlock title="AI questions it gave up on">
      <StepTool
        title="Ask the given-up questions again"
        what="A question is given up after the model failed to answer several times. This asks those once more; answered questions are never asked or paid for again."
      >
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          data-testid="cleanup-stage-4-ai-ask-again"
          disabled={askingAgain}
          on:click={askAiAgain}>Ask again</button
        >
      </StepTool>
    </StepBlock>
  {/if}

  <StepBlock title="Its switch">
    <StepSwitch
      label="Details from the stores"
      value={stage.mode}
      testid="cleanup-stage-4"
      options={[
        {
          value: 'off',
          label: 'Off',
          what: 'Does nothing, and the daily run waits at this step.'
        },
        {
          value: 'analyse',
          label: 'Preview',
          what: 'Among the books you already had: looks every book up and lists what it would change, with where each value came from. Writes none of it.'
        },
        {
          value: 'on',
          label: 'On',
          what: 'Among the books you already had: writes the confirmed values too. Best guesses wait in “Best guesses you can check”.',
          disabled: !aiDone,
          why: 'On opens when the AI models’ check is done.'
        }
      ]}
      on:pick={(e) => setMode(stage, asMode(e.detail))}
    />
    <p class="text-sm text-c-muted">
      New books in the daily run get their changes either way: for them Preview and On are the same.
    </p>
  </StepBlock>

  {#if !off}
    <StepBlock title="Run it again">
      <StepTool
        title="Run again over every book"
        what="Decides every book again from the answers already stored. Nothing is asked twice and nothing is paid twice. New books never need this: the daily run does it for them."
      >
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          data-testid="cleanup-analyse-again-4"
          on:click={() => analyseAgain(4)}>Run again over every book</button
        >
      </StepTool>
    </StepBlock>
  {/if}

  <details class="text-sm" data-testid="cleanup-details-4">
    <summary class="cursor-pointer"
      >Every number of this step{#if tech.length > 0}{' '}({n(tech.length)}){/if}</summary
    >
    {#each FACTS as fact}<p class="mt-1">{fact}</p>{/each}
    {#each tech as line}
      <p class="mt-1" data-testid={line.id || undefined}>{line.text}</p>
    {/each}
  </details>
</div>
