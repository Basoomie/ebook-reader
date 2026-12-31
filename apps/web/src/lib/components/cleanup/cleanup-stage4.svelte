<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Details from the stores" in its step's panel (stage 4, WP20d-e; the redesign of 2026-12-27),
   * drawn as the prototype's `stepPage`: "Where it stands" only while it works over the library,
   * "All your books so far", "Its lists" (what it changed, the best guesses, the author readings,
   * the stores one by one, the labeled books), "Can it be trusted?", its switch, "Run it again",
   * the AI questions it gave up on, and every other figure in the fold. The page draws what
   * stopped the step and its last run above this; every acting button asks first.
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
  import { n } from '$lib/cleanup/cleanup-text';
  import {
    AGAIN_NEW_BOOKS,
    NEW_BOOKS_EITHER_WAY,
    STEP,
    STEP_AGAIN,
    STEP_SWITCH
  } from '$lib/cleanup/run-steps';
  import {
    FIELD_NAMES,
    SITE_NAMES,
    readingLine,
    readingRowLine,
    timeLeftLine,
    aiBooksLine,
    aiFieldName,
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
    storeState,
    trustLine,
    valueText,
    GUESS_FIELDS,
    seriesNumberText,
    seriesOrderLine
  } from '$lib/cleanup/stage4-text';
  import { askTool } from '$lib/cleanup/step-ask';
  import { formatWhen } from '$lib/notes/notes-format';
  import GateTable from './cleanup-gate-table.svelte';
  import StepWork from './cleanup-step-work.svelte';
  import StepBlock from './step/step-block.svelte';
  import StepChange from './step/step-change.svelte';
  import StepCheck from './step/step-check.svelte';
  import StepFile from './step/step-file.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepNote from './step/step-note.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTech from './step/step-tech.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  export let stage: CleanupStage;
  export let status: Stage4Status | null;
  export let setMode: (stage: CleanupStage, mode: StageMode) => void;
  export let analyseAgain: (stage: number) => void;
  /** Puts the safety checks' names in a waiting sentence into the page's plain words. */
  export let plain: (text: string) => string = (text) => text;

  /** A source's name inside a sentence ("from the order of the series", "from Amazon (search)"). */
  const fromName = (source: string) => {
    const name = sourceName(source);
    return /^(The|One|Both|Your|Generated) /.test(name)
      ? name.charAt(0).toLowerCase() + name.slice(1)
      : name;
  };

  const dispatch = createEventDispatcher<{ changed: void }>();
  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const stepName = STEP.s4.n;

  // On waits for the AI check (WP20e): the confirmed values and best guesses come from it.
  $: aiDone = status?.ai?.phase === 'done' && !status.ai.error;
  $: written = writtenLine(status?.write, stage.mode);
  $: unconfirmedTotal = (status?.unconfirmed ?? []).reduce((a, u) => a + u.n, 0);

  // While the page changes to an English library, `stage` is already that library's: its check has
  // another shape.
  $: stored = (stage.precision as { gate?: Stage4Gate }).gate;
  $: gate = stored?.kind ? stored : null;
  $: progress = stage.progress as {
    phase?: string;
    readDone?: number;
    readTotal?: number;
    error?: string | null;
  };

  let busySite = '';
  let message = '';
  let actionError = '';

  async function resumeSite(site: string) {
    const name = SITE_NAMES[site] ?? site;
    if (!(await askTool('Resume', `${name}: the cleanup starts asking this store again.`))) return;
    busySite = site;
    actionError = '';
    try {
      await api.resumeSite(site);
      dispatch('changed');
    } catch (err) {
      actionError = (err as Error).message;
    } finally {
      busySite = '';
    }
  }
  async function retrySite(site: string) {
    const name = SITE_NAMES[site] ?? site;
    if (
      !(await askTool(
        'Ask the given-up ones again',
        `${name}: the requests it gave up on are asked once more.`
      ))
    )
      return;
    busySite = site;
    actionError = '';
    try {
      const r = await api.retrySite(site);
      message = `${name}: ${n(r.retried.requests)} requests asked again, ${n(r.retried.books)} books looked up again.`;
      dispatch('changed');
    } catch (err) {
      actionError = (err as Error).message;
    } finally {
      busySite = '';
    }
  }

  let askingAgain = false;
  async function askAiAgain() {
    if (
      !(await askTool(
        'Ask the given-up questions again',
        'Only the questions that were given up are sent again.'
      ))
    )
      return;
    askingAgain = true;
    actionError = '';
    try {
      const r = await api.askAiAgain();
      message = `AI check: ${n(r.questions)} given-up questions asked again; every book is then decided again.`;
      dispatch('changed');
    } catch (err) {
      actionError = (err as Error).message;
    } finally {
      askingAgain = false;
    }
  }

  // What it changed: one field at a time (the server lists a field's changes), all of them or
  // only the automatic ones or those for review.
  const FIELD_CHIPS = Object.entries(FIELD_NAMES).map(([id, label]) => ({ id, label }));
  const CLASS_CHIPS = [
    { id: 'all', label: 'All' },
    { id: 'auto', label: 'Automatic' },
    { id: 'review', label: 'For review' }
  ];
  let changePick = ['title', 'all'];
  let changes: Stage4Proposal[] = [];
  let changesTotal: number | null = null;
  let changesOffset = 0;
  let changesError = '';
  let changesAsked = 0;
  async function loadChanges(offset = 0) {
    const mine = ++changesAsked;
    changesError = '';
    try {
      const r = await api.finding(finding).stage4Proposals({
        field: changePick[0],
        cls: changePick[1] === 'all' ? undefined : changePick[1],
        offset,
        limit: PAGE
      });
      if (mine !== changesAsked) return;
      changes = r.items;
      changesTotal = r.total;
      changesOffset = offset;
    } catch (err) {
      if (mine === changesAsked) changesError = (err as Error).message;
    }
  }
  const changeKind = (p: Stage4Proposal) =>
    p.class === 'auto'
      ? p.evidence?.unconfirmed
        ? 'Best guess, written'
        : 'Automatic'
      : 'For review';

  // Best guesses (series-order follow-up): every value written as a best guess, so none goes
  // unnoticed: series whole and in order, then books outside a series.
  const GUESS_CHIPS = [
    { id: 'series', label: 'Series' },
    { id: 'other', label: 'Books outside a series' }
  ];
  let guessPick = ['series'];
  let guessTotal: number | null = null;
  let guessOffset = 0;
  let guessSeries: Stage4GuessSeries[] = [];
  let guessOther: Stage4GuessOther[] = [];
  let guessError = '';
  let guessAsked = 0;
  $: seriesLine = seriesOrderLine(status?.ai?.seriesOrder);
  async function loadGuesses(offset = 0) {
    const mine = ++guessAsked;
    guessError = '';
    try {
      if (guessPick[0] === 'series') {
        const r = await api.finding(finding).stage4GuessSeries(offset, PAGE);
        if (mine !== guessAsked) return;
        guessSeries = r.series;
        guessTotal = r.total;
      } else {
        const r = await api.finding(finding).stage4GuessOther(offset, PAGE);
        if (mine !== guessAsked) return;
        guessOther = r.books;
        guessTotal = r.total;
      }
      guessOffset = offset;
    } catch (err) {
      if (mine === guessAsked) guessError = (err as Error).message;
    }
  }
  /** A series whole and in order (plain lines), then its guessed books with their covers. */
  $: seriesCards = guessSeries.map((s) => ({
    series: s.series,
    order: s.books.map((b) =>
      [
        seriesNumberText(b.index),
        b.title || `Calibre ${b.calibreId}`,
        b.review ? 'for review' : b.guess ? 'best guess' : ''
      ]
        .filter(Boolean)
        .join(' · ')
    ),
    marked: s.books
      .filter((b) => b.guess || b.review || b.fields.length)
      .map((b) => ({
        calibreId: b.calibreId,
        title: b.title || `Calibre ${b.calibreId}`,
        number: seriesNumberText(b.index),
        why: [
          b.review
            ? `For review: ${b.review}`
            : b.guess
              ? `Best guess${b.reason ? `: ${b.reason}` : ''}`
              : '',
          ...b.fields.map((f) => `${GUESS_FIELDS[f.field] ?? f.field} is a best guess`)
        ]
          .filter(Boolean)
          .join(' · ')
      }))
  }));
  $: otherRows = guessOther.flatMap((b) =>
    b.fields.map((f) => ({
      key: `${b.calibreId}:${f.field}`,
      calibreId: b.calibreId,
      title: b.title || `Calibre ${b.calibreId}`,
      field: GUESS_FIELDS[f.field] ?? f.field,
      value: valueText(f.value),
      reason: f.reason ?? ''
    }))
  );

  // Author readings: the server gives the names 100 at a time; the panel shows 20 of them.
  const READINGS_CHUNK = 100;
  const READING_CHIPS = [
    { id: 'generated', label: 'Generated' },
    { id: 'found', label: 'From Web NDL Authorities' },
    { id: 'none', label: 'Without a reading' }
  ];
  let readingPick = ['generated'];
  let readings: AuthorReading[] = [];
  let readingsTotal: number | null = null;
  let readingsOffset = 0;
  let readingsError = '';
  let readingsAsked = 0;
  async function loadReadings(offset = 0) {
    const mine = ++readingsAsked;
    readingsError = '';
    try {
      const chunk = Math.floor(offset / READINGS_CHUNK) * READINGS_CHUNK;
      const r = await api.finding(finding).stage4Readings(readingPick[0], chunk);
      if (mine !== readingsAsked) return;
      readings = r.items.slice(offset - chunk, offset - chunk + PAGE);
      readingsTotal = r.total;
      readingsOffset = offset;
    } catch (err) {
      if (mine === readingsAsked) readingsError = (err as Error).message;
    }
  }

  // What the panel's blocks show, all made from the same status.
  const asMode = (v: string) => v as StageMode;
  const percentText = (v: number | null) => (v === null ? '–' : `${v.toFixed(1)} %`);

  $: off = stage.mode === 'off';
  $: aiWorking = !!status?.ai && status.ai.phase !== 'done';
  $: bars = off
    ? []
    : [
        writeBar(status?.write, stage.mode),
        status ? rereadBar(status) : null,
        status ? lookupBar(status) : null,
        aiBar(status?.ai)
      ].flatMap((b) => (b ? [b] : []));
  $: reading = status && !off && progress.phase === 'read' ? readingLine(status) : '';
  /** What it waits for, in the block "Where it stands". */
  $: waitingText = off
    ? ''
    : [reading, progress.error ? '' : plain(status?.waiting ?? ''), status?.ai?.wait ?? '']
        .filter(Boolean)
        .join(' · ');
  $: working = !off && (bars.length > 0 || aiWorking);
  $: timeLeft = status && !off ? timeLeftLine(status) : '';
  $: changesCount = status ? status.fields.reduce((a, f) => a + f.n, 0) : null;
  $: readingCount = status
    ? status.readings
        .filter((r) => ['found', 'generated', 'none'].includes(r.state))
        .reduce((a, r) => a + r.n, 0)
    : null;
  $: labeled = labeledRows(gate);
  $: trust = trustLine(
    gate ? labeled.filter((r) => r.ok === false).map((r) => r.label) : null,
    gate?.books ?? 0,
    status?.ai?.gate ?? null
  );
  $: aiLabeled = status?.ai
    ? [
        ...aiGateRows(status.ai).map((row) => ({
          label: row.field,
          right: row.confirmed,
          bar: `${row.all} · ${row.checkD}`,
          ok: !row.below
        })),
        ...aiMangaGateRows(status.ai).map((row) => ({
          label: `${row.field} (manga)`,
          right: row.confirmed,
          bar: row.all,
          ok: !row.below
        }))
      ]
    : [];
  $: aiMangaBooks = status?.ai?.gate?.manga?.books ?? 0;
  $: givenUp = status?.ai?.answers?.failed ?? 0;
  $: totals = totalsOf(status, unconfirmedTotal);
  $: tech = techLines(status, written, seriesLine, timeLeft);

  /** The labeled books' table: each field (the manga and picture-only books' group after), right against its bar. */
  function labeledRows(g: Stage4Gate | null) {
    if (!g) return [];
    const fields = Object.values(g.fields);
    const text = gateRows(g).map((row, i) => ({
      label: row.field,
      right: percentText(fields[i].percent),
      bar: `${fields[i].bar} %`,
      detail: `${row.auto} · ${row.the600} · ${row.checkD}`,
      ok: !row.below
    }));
    const mangaFields = fields.filter((f) => f.manga);
    const manga = mangaGateRows(g).map((row, i) => ({
      label: `${row.field} (manga)`,
      right: percentText(mangaFields[i].manga?.percent ?? null),
      bar: `${mangaFields[i].bar} %`,
      detail: row.auto,
      ok: !row.below
    }));
    return [...text, ...manga];
  }

  /** What the step does that its switch does not say. */
  const FACTS = [
    'The stores are asked over a private connection.',
    'A book’s format and edition are not written by this step: “Genres and tags” writes them.',
    'A best guess is not written: it waits for you in “Best guesses you can check”. The one exception is a title change that only drops a series tag or an edition word, which is written.'
  ];

  /** Every remaining status line, for "Every number of this step". */
  function techLines(
    s: Stage4Status | null,
    writtenText: string | null,
    series: string | null,
    time: string
  ): string[] {
    const lines: string[] = [...FACTS];
    const add = (text: string | null | undefined) => {
      if (text) lines.push(text);
    };
    add(writtenText);
    if (!s) return lines;
    add(time);
    add(booksLine(s));
    if (s.ai) add(aiLine(s.ai));
    add(series);
    add(readingsLine(s));
    add(nativelyLine(s));
    if (s.fields.length)
      add(
        `${stage.mode === 'on' ? 'Changes' : 'Would change'}: ${fieldCounts(s)
          .map((f) => `${f.label} ${n(f.auto)} automatically, ${n(f.review)} for review`)
          .join(' · ')}`
      );
    const f = s.fetcher;
    add(
      [
        `The program that asks the stores: ${f.online ? 'running' : 'not running'}`,
        f.lastSeenAt ? `last seen ${formatWhen(f.lastSeenAt)}` : '',
        f.version ?? '',
        // The fetcher names its reading generator's program; the page says what it is.
        f.sudachi
          ? `reading generator ${f.sudachi
              .replace(/^sudachipy\s*/i, '')
              .replace(/,?\s*sudachidict[-\w]*\s*/i, ', its dictionary ')}`.trim()
          : '',
        f.problem ?? '',
        `Amazon pace: ${s.amazonPace}`
      ]
        .filter(Boolean)
        .join(' · ')
    );
    return lines;
  }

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

<div data-testid="cleanup-stage-4">
  {#if !off}
    {#if status && !status.fetcher.online}
      <StepNote
        title="Nothing is being looked up"
        text="The program that asks the stores is not running: nothing is looked up until it is back."
        testid="cleanup-fetcher-offline"
      />
    {/if}
    {#if progress.error}
      <p class="c-notice" role="alert">This step failed: {progress.error}</p>
    {/if}
    {#if status?.ai?.error}
      <p class="c-notice" role="alert">The AI models’ check failed: {status.ai.error}</p>
    {/if}
  {/if}
  {#if actionError}<p class="c-notice" role="alert">{actionError}</p>{/if}
  {#if message}<StepHint>{message}</StepHint>{/if}

  <StepWork {bars} text={waitingText} testid="cleanup-stage-4-progress" />

  {#if status?.write || unconfirmedTotal}
    <StepBlock title="All your books so far">
      <StepStats items={totals} />
    </StepBlock>
  {/if}

  <StepBlock title="Its lists">
    <StepList
      name="What it changed"
      count={changesCount}
      step={stepName}
      testid="cleanup-stage-4-list"
      on:open={() => {
        changesTotal = null;
        void loadChanges();
      }}
    >
      {#if stage.mode !== 'on'}
        <StepHint>
          The step is on Preview: for the books you already had, these are listed and not written.
        </StepHint>
      {/if}
      <StepListView
        chips={[FIELD_CHIPS, CLASS_CHIPS]}
        bind:picked={changePick}
        total={changesTotal}
        offset={changesOffset}
        pageSize={PAGE}
        error={changesError}
        search={(q) => {
          finding = q;
          return loadChanges();
        }}
        on:pick={() => {
          changesTotal = null;
          void loadChanges();
        }}
        on:page={(e) => void loadChanges(e.detail)}
      >
        {#each changes as p (p.id)}
          <StepChange
            book={{
              title: p.title ?? `Calibre ${p.calibreId}`,
              library: api.libraryId,
              calibreId: p.calibreId
            }}
            field={FIELD_NAMES[p.field] ?? p.field}
            old={valueText(p.old)}
            now={valueText(p.new)}
            source="{changeKind(p)} · from {fromName(p.source)}{p.reason ? ` · ${p.reason}` : ''}"
          />
        {/each}
      </StepListView>
    </StepList>

    <StepList
      name="Best guesses"
      count={status ? unconfirmedTotal : null}
      step={stepName}
      testid="cleanup-stage-4-guesses"
      on:open={() => {
        guessTotal = null;
        void loadGuesses();
      }}
    >
      <StepHint>
        Values no source confirms, each marked. A series is shown whole and in its order, then its
        guessed books.
      </StepHint>
      <StepListView
        chips={[GUESS_CHIPS]}
        bind:picked={guessPick}
        total={guessTotal}
        offset={guessOffset}
        pageSize={PAGE}
        error={guessError}
        testid="cleanup-stage-4-guesses-{guessPick[0]}"
        search={(q) => {
          finding = q;
          return loadGuesses();
        }}
        on:pick={() => {
          guessTotal = null;
          void loadGuesses();
        }}
        on:page={(e) => void loadGuesses(e.detail)}
      >
        {#if guessPick[0] === 'series'}
          {#each seriesCards as s (s.series)}
            <StepFile name={s.series} lines={s.order} />
            {#each s.marked as b (b.calibreId)}
              <StepChange
                book={{
                  title: b.title,
                  lines: [s.series],
                  library: api.libraryId,
                  calibreId: b.calibreId
                }}
                field="Number in the series"
                now={b.number}
                source={b.why}
              />
            {/each}
          {/each}
        {:else}
          {#each otherRows as r (r.key)}
            <StepChange
              book={{ title: r.title, library: api.libraryId, calibreId: r.calibreId }}
              field={r.field}
              now={r.value}
              source={r.reason}
            />
          {/each}
        {/if}
      </StepListView>
    </StepList>

    <StepList
      name="Author readings"
      count={readingCount}
      step={stepName}
      testid="cleanup-stage-4-readings"
      on:open={() => {
        readingsTotal = null;
        void loadReadings();
      }}
    >
      <StepHint>
        How each author’s name is read. Readings come from Web NDL Authorities (National Diet
        Library); a name it does not have gets a generated reading, to check by eye.
      </StepHint>
      <StepListView
        chips={[READING_CHIPS]}
        bind:picked={readingPick}
        total={readingsTotal}
        offset={readingsOffset}
        pageSize={PAGE}
        error={readingsError}
        searchBy="authors"
        search={(q) => {
          finding = q;
          return loadReadings();
        }}
        on:pick={() => {
          readingsTotal = null;
          void loadReadings();
        }}
        on:page={(e) => void loadReadings(e.detail)}
      >
        {#each readings as r (r.name)}
          <StepFile name={r.name} lines={[readingRowLine(r)]} />
        {/each}
      </StepListView>
    </StepList>

    {#if status}
      <StepList name="The stores, one by one" step={stepName} testid="cleanup-sites">
        <StepHint>
          Each store the cleanup asks, how many answers it holds, and whether it is working. An
          answer is stored for good and never asked or paid for twice.
        </StepHint>
        {#if actionError}<p class="c-notice" role="alert">{actionError}</p>{/if}
        {#if message}<StepHint>{message}</StepHint>{/if}
        {#each status.sites as s (s.site)}
          <StepTool
            title={SITE_NAMES[s.site] ?? s.site}
            what={siteLine(s, Date.now(), false)}
            testid={s.enabled && s.pausedReason ? `cleanup-site-problem-${s.site}` : ''}
          >
            <p slot="more" class="s4-state" class:is-bad={storeState(s)?.ok === false}>
              {storeState(s)?.text ?? ''}
            </p>
            {#if s.enabled && s.pausedReason}
              <button
                class="c-btn c-btn-secondary c-btn-sm"
                disabled={busySite !== ''}
                on:click={() => resumeSite(s.site)}>Resume</button
              >
            {/if}
            {#if s.enabled && s.failed > 0}
              <button
                class="c-btn c-btn-secondary c-btn-sm"
                disabled={busySite !== ''}
                on:click={() => retrySite(s.site)}>Ask the given-up ones again</button
              >
            {/if}
          </StepTool>
        {/each}
      </StepList>
    {/if}

    {#if gate?.books || status?.ai?.gate?.books}
      <StepList name="Checked on the labeled books" step={stepName} testid="cleanup-gate-4-list">
        {#if gate}
          <GateTable rows={labeled} testid="cleanup-gate-4" />
          <StepHint>
            By the rules, on {n(gate.books)} labeled books ({formatWhen(gate.at)}){gate.mangaBooks
              ? `, ${n(gate.mangaBooks)} of them manga and picture-only books`
              : ''}. Edition: {percentText(gate.kind.percent)} right ({n(gate.kind.right)} of {n(
              gate.kind.all
            )}).
          </StepHint>
          {#each labeled as row (row.label)}
            <StepHint><b>{row.label}:</b> {row.detail}</StepHint>
          {/each}
        {/if}
        {#if status?.ai?.gate}
          <StepHint>
            After the AI models’ check, on {n(status.ai.gate.books)} labeled books{aiMangaBooks
              ? `, ${n(aiMangaBooks)} of them manga and picture-only books`
              : ''}:
          </StepHint>
          <GateTable
            rows={aiLabeled}
            heads={['What is checked', 'Confirmed values', 'Every value']}
            hint=""
            testid="cleanup-ai-gate-4"
          />
          {#if aiBooksLine(status.ai)}<StepHint>{aiBooksLine(status.ai)}</StepHint>{/if}
          <StepHint>
            Answers not in the evidence (dropped): {n(status.ai.invented)}{status.ai
              .flaggedAgainstRules
              ? ` · both models against the rules: ${
                  Object.entries(status.ai.flaggedAgainstRules)
                    .map(([k, v]) => `${aiFieldName(k)} ${n(v)}`)
                    .join(', ') || 'none'
                }`
              : ''}
          </StepHint>
        {/if}
      </StepList>
    {/if}
  </StepBlock>

  {#if trust}
    <StepBlock title="Can it be trusted?" testid="cleanup-gate-summary-4">
      <StepCheck ok={trust.ok} text={trust.text} />
    </StepBlock>
  {/if}

  <StepBlock title="Its switch">
    <StepSwitch
      label={stepName}
      value={stage.mode}
      testid="cleanup-stage-4"
      options={[
        { value: 'off', label: 'Off', what: STEP_SWITCH.s4[0] },
        { value: 'analyse', label: 'Preview', what: STEP_SWITCH.s4[1] ?? '' },
        {
          value: 'on',
          label: 'On',
          what: STEP_SWITCH.s4[2] ?? '',
          disabled: !aiDone,
          why: 'On opens when the AI models’ check is done.'
        }
      ]}
      on:pick={(e) => setMode(stage, asMode(e.detail))}
    />
    <StepHint>{NEW_BOOKS_EITHER_WAY}</StepHint>
  </StepBlock>

  <StepBlock title="Run it again">
    <StepTool title={STEP_AGAIN.s4[0]} what="{STEP_AGAIN.s4[1]} {AGAIN_NEW_BOOKS}">
      <button
        class="c-btn c-btn-secondary c-btn-sm"
        data-testid="cleanup-analyse-again-4"
        disabled={working}
        on:click={() => analyseAgain(4)}>{working ? 'Working…' : STEP_AGAIN.s4[0]}</button
      >
    </StepTool>
  </StepBlock>

  {#if status?.ai}
    <StepBlock title="AI questions it gave up on">
      <StepTool
        title="Ask the given-up questions again"
        what="A question is given up after the model failed to answer several times. This asks those once more; answered questions are never asked or paid for again."
      >
        <button
          class="c-btn c-btn-secondary c-btn-sm"
          data-testid="cleanup-stage-4-ai-ask-again"
          disabled={askingAgain || givenUp === 0}
          on:click={askAiAgain}>Ask again</button
        >
      </StepTool>
    </StepBlock>
  {/if}

  <StepTech lines={tech} testid="cleanup-details-4" />
</div>

<style>
  .s4-state {
    margin: 2px 0 0;
    color: var(--c-ok);
    font-size: 13px;
  }
  .s4-state.is-bad {
    color: var(--c-danger);
  }
</style>
