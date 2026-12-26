<script context="module" lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */
  import { STEP } from '$lib/cleanup/run-steps';

  /** A line of a run's report with each step called by its name on the page. */
  export function plainLine(line: string): string {
    return line
      .replace('(stage 4’s Best guesses list)', '(the list “Best guesses you can check”)')
      .replace('under stage 4’s Best guesses', 'under “Best guesses you can check”')
      .replace('stage 4’s own On', `the On of “${STEP.s4.n}”`)
      .replace(/stage ([1-5])/g, (all, k: string) =>
        STEP[`s${k}`] ? `“${STEP[`s${k}`].n}”:` : all
      );
  }
</script>

<script lang="ts">
  /**
   * The rows of one list of the new arrivals card (cleanup-arrivals.svelte), a page at a time:
   * each kind of list has its own row, the books to look at with their choices, the add batches
   * with Undo, the runs with what each did. The card owns the data and every action.
   */
  import {
    OUTCOME_LABELS,
    PICTURE_KIND_LABELS,
    PICTURE_STATE_LABELS,
    arrivalsReportLines,
    extrasLine,
    type ArrivalsReport,
    type ArrivalsStatus
  } from '$lib/cleanup/arrivals-text';
  import { bytesText, n } from '$lib/cleanup/cleanup-text';
  import { dayAt } from '$lib/cleanup/run-view';
  import { tookText } from '$lib/cleanup/run-steps';
  import { formatWhen } from '$lib/notes/notes-format';

  /** The list's id (reviews, chosen, pictures, archives, hand, batches, runs, or a files list). */
  export let id: string;
  export let list: { total: number; items: Record<string, unknown>[]; offset: number };
  export let page: number;
  /** The library the card is of: a book of another library is named with its library. */
  export let libraryId: string | null | undefined;
  export let load: (id: string, offset: number) => void;
  export let decide: (reviewId: number, decision: string) => void;
  export let undo: (batchId: number, books: number) => void;

  /** A choice made on the books to look at, as the list of choices not carried out yet shows it. */
  const CHOICE_LABELS: Record<string, string> = {
    add: 'Add it',
    leave: 'Leave it',
    convert: 'Convert it',
    keep_library: 'Keep the library’s',
    add_new: 'Use the new copy',
    keep_both: 'Keep both',
    seen: 'Seen',
    retry: 'Add it again'
  };
  /** Why a new file was left for the user. */
  const REVIEW_KINDS: Record<string, string> = {
    better_copy: 'A better copy of a book you have',
    cross_copy: 'A copy of a book in another library',
    convert: 'Pictures held before they are converted',
    identify: 'Not identified',
    add_failed: 'Could not be added'
  };
  /** How a book of "Books added in Calibre" came to be there (older servers don't say). */
  const ORIGINS: Record<string, string> = {
    hand: 'added by hand in Calibre',
    format: 'made by “Books without an EPUB”',
    'lang-move': 'moved here from another library by its language'
  };
  /** Why a run started. */
  const TRIGGERS: Record<string, string> = {
    schedule: 'on schedule',
    now: 'Run now',
    hand: 'a book added in Calibre',
    'files settled': 'after new files settled'
  };

  const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
  const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);
  /** A volume's extras as the Picture books list sends them (manga part C). */
  const extrasOf = (v: unknown) =>
    v ? (v as { total: number; added: number | null; coloured: number | null }) : null;
  function source(item: Record<string, unknown>): string {
    const k = str(item.pair_key);
    return k.slice(k.indexOf('|') + 1);
  }
  function detailOf(item: Record<string, unknown>): Record<string, unknown> {
    try {
      return JSON.parse(str(item.detail_json) || '{}') as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  const reportOf = (item: Record<string, unknown>) =>
    item.report && typeof item.report === 'object' ? (item.report as ArrivalsReport) : null;

  /** "Run 109 · yesterday at 7:41 AM · took 1 h 52 min", as far as the run has them. */
  function runHead(item: Record<string, unknown>): string {
    const start = num(item.started_at);
    const end = num(item.finished_at);
    return [
      `Run ${str(item.id)}`,
      start ? dayAt(start) : '',
      start && end ? `took ${tookText(end - start) || 'under a second'}` : ''
    ]
      .filter(Boolean)
      .join(' · ');
  }
  /** What a run did, from its own report; a figure the report doesn't hold is left out. */
  function runDid(item: Record<string, unknown>): string {
    const state = str(item.state);
    if (state === 'running') return 'running now';
    if (state === 'failed') return `stopped: ${str(item.error) || 'an error'}`;
    if (state === 'stopped') return 'was stopped';
    const r = reportOf(item);
    if (!r) return state === 'done' ? 'finished' : state;
    const o = r.outcomes;
    const copies = o ? (o.identical ?? 0) + (o.duplicate ?? 0) : null;
    return [
      r.mode === 'on'
        ? typeof r.added === 'number'
          ? `${n(r.added)} added`
          : ''
        : r.estimate || o
          ? `${n(r.estimate?.books ?? (o?.new ?? 0) + (o?.better ?? 0))} would be added`
          : '',
      copies === null ? '' : `${n(copies)} ${copies === 1 ? 'copy' : 'copies'}`,
      typeof r.newReview === 'number' ? `${n(r.newReview)} left for you` : '',
      o ? `${n(o.failed ?? 0)} failed` : ''
    ]
      .filter(Boolean)
      .join(', ');
  }
  /** Why it ran, and whether it could add. */
  function runWhy(item: Record<string, unknown>): string {
    const t = str(item.trigger);
    return [
      TRIGGERS[t] ?? t,
      str(item.mode) === 'on' ? 'adding was On' : 'a Preview: added nothing'
    ]
      .filter(Boolean)
      .join(' · ');
  }
  function runLines(item: Record<string, unknown>): string[] {
    const report = reportOf(item);
    if (!report) return [];
    return arrivalsReportLines({ last: { report } } as unknown as ArrivalsStatus).map(plainLine);
  }
</script>

<div class="flex flex-col gap-1 text-sm">
  {#each list.items as item, i (i)}
    <div class="c-row flex flex-col gap-1 border-b border-c-line py-2">
      {#if id === 'reviews'}
        <span class="break-all"
          ><b>{REVIEW_KINDS[str(item.kind)] ?? str(item.kind).replace(/_/g, ' ')}:</b>
          {str(item.rel_path)}</span
        >
        {#if item.calibre_id}<span class="text-c-muted"
            >{item.kind === 'cross_copy'
              ? `${str(detailOf(item).libraryName)} book`
              : 'Library book'}
            {str(item.calibre_id)}
            {str(detailOf(item).title)}{item.kind === 'cross_copy' && detailOf(item).reason
              ? ` · ${str(detailOf(item).reason)}`
              : ''}</span
          >{/if}
        <div class="flex flex-wrap gap-2">
          {#if item.kind === 'better_copy'}
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => decide(num(item.id), 'keep_library')}>Keep the library’s</button
            >
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => decide(num(item.id), 'add_new')}>Use the new copy</button
            >
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => decide(num(item.id), 'keep_both')}>Keep both</button
            >
          {:else if item.kind === 'cross_copy'}
            <!-- Manga part B: a copy across the libraries is only recorded; nothing
                 is removed from one library because of another. -->
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => decide(num(item.id), 'keep_library')}
              >Keep only the other library’s</button
            >
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => decide(num(item.id), 'keep_both')}>Keep both</button
            >
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => decide(num(item.id), 'seen')}>Seen</button
            >
          {:else if item.kind === 'convert'}
            <!-- Manga part C: a folder held before it is converted. -->
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => decide(num(item.id), 'convert')}>Convert it</button
            >
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => decide(num(item.id), 'leave')}>Leave it</button
            >
          {:else if item.kind === 'identify'}
            <!-- Manga part C: a converted book not identified (never added by itself). -->
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => decide(num(item.id), 'add')}
              >Add it as {str(detailOf(item).title) || 'named'}</button
            >
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => decide(num(item.id), 'leave')}>Leave it</button
            >
          {:else if item.kind === 'add_failed'}
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => decide(num(item.id), 'retry')}>Add it again</button
            >
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => decide(num(item.id), 'seen')}>Seen</button
            >
          {:else}
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => decide(num(item.id), 'seen')}>Seen</button
            >
          {/if}
        </div>
      {:else if id === 'chosen'}
        <span class="break-all"
          ><b>{CHOICE_LABELS[str(item.decision)] ?? str(item.decision)}:</b>
          {str(item.rel_path)}</span
        >
        <div class="flex flex-wrap gap-2">
          <button
            class="c-btn c-btn-secondary c-btn-sm"
            on:click={() => decide(num(item.id), 'clear')}>Change my choice</button
          >
        </div>
      {:else if id === 'pictures'}
        <span class="break-all"
          >{item.parent_id ? '↳ ' : ''}{str(item.rel_path)}{item.entry_prefix
            ? ` › ${str(item.entry_prefix)}`
            : ''}</span
        >
        <span class="text-c-muted"
          >{PICTURE_KIND_LABELS[str(item.kind)] ?? str(item.kind)}{item.mokuro
            ? ' (with its .mokuro)'
            : ''}{item.pages ? ` · ${n(num(item.pages))} pages` : ''}{extrasLine(
            extrasOf(item.extras)
          )} · {PICTURE_STATE_LABELS[str(item.state)] ?? str(item.state)}{item.split
            ? ` into ${n(num(item.split))} volumes`
            : ''}{item.outcome
            ? ` · ${OUTCOME_LABELS[str(item.outcome)] ?? str(item.outcome)}`
            : ''}{item.title ? ` · as “${str(item.title)}”` : ''}</span
        >
        {#if item.detail || item.file_detail}<span class="text-c-muted"
            >{str(item.detail || item.file_detail)}</span
          >{/if}
      {:else if id === 'archives'}
        <span class="break-all">{str(item.rel_path)} · {bytesText(item.size)}</span>
        <span class="text-c-muted"
          >{str(item.state).replace(/_/g, ' ')}{item.books
            ? ` · ${n(item.books)} EPUB`
            : ''}{item.detail ? ` · ${str(item.detail)}` : ''}</span
        >
      {:else if id === 'hand'}
        <span
          >Calibre book {str(item.calibre_id)}{formatWhen(num(item.added_at))
            ? ` · added ${formatWhen(num(item.added_at))}`
            : ''}{ORIGINS[str(item.origin)] ? ` · ${ORIGINS[str(item.origin)]}` : ''}</span
        >
        <span class="text-c-muted"
          >{item.run_id
            ? `checked in run ${str(item.run_id)}`
            : 'waits until unchanged for a while'}</span
        >
      {:else if id === 'batches'}
        <span
          >{str(item.kind) === 'add' ? 'Add' : 'Undo'} batch {str(item.id)} · {str(item.state)} ·
          {n(num(item.done))} of {n(num(item.item_count))}{num(item.failed)
            ? ` · ${n(num(item.failed))} failed`
            : ''}</span
        >
        {#if item.kind === 'add' && item.state === 'done' && !item.undone && num(item.done) > 0}
          <div>
            <button
              class="c-btn c-btn-secondary c-btn-sm"
              on:click={() => undo(num(item.id), num(item.done))}
              data-testid="arrivals-undo">Undo…</button
            >
          </div>
        {/if}
      {:else if id === 'runs'}
        <b data-testid="arrivals-run">{runHead(item)}</b>
        {#if runDid(item)}<span>{runDid(item)}</span>{/if}
        <span class="text-c-muted">{runWhy(item)}</span>
        {#if item.error && item.state !== 'failed'}<span class="text-c-muted"
            >{str(item.error)}</span
          >{/if}
        {#if runLines(item).length}
          <details>
            <summary class="cursor-pointer text-c-muted"
              >Everything it reported ({n(runLines(item).length)})</summary
            >
            {#each runLines(item) as line}<p class="mt-1" data-testid="arrivals-report">
                {line}
              </p>{/each}
          </details>
        {/if}
      {:else}
        <span class="break-all">{str(item.rel_path)}</span>
        <span class="text-c-muted"
          >{source(item)} · {str(item.format)} · {bytesText(item.size)} ·
          {OUTCOME_LABELS[str(item.outcome)] ?? str(item.outcome)}{item.title
            ? ` · ${str(item.title)}`
            : ''}{item.calibre_id
            ? item.calibre_library_id && item.calibre_library_id !== libraryId
              ? ` · ${str(item.calibre_library_name)} book ${str(item.calibre_id)}`
              : ` · Calibre book ${str(item.calibre_id)}`
            : ''}{item.added_as ? ` · added as ${str(item.added_as)}` : ''}</span
        >
        {#if item.detail}<span class="text-c-muted">{str(item.detail)}</span>{/if}
      {/if}
    </div>
  {:else}
    <p class="text-c-muted">Nothing here.</p>
  {/each}
  {#if id === 'runs' && list.items.some((r) => r.trigger === 'files settled')}
    <p class="text-c-muted">
      “After new files settled” is a follow-up run: a file is taken only once it has stopped
      changing for a while, so a second run adds the files the first one found still changing.
    </p>
  {/if}
  {#if list.total > page}
    <div class="flex flex-wrap items-center gap-2">
      <button
        class="c-btn c-btn-ghost c-btn-sm"
        disabled={list.offset === 0}
        on:click={() => load(id, Math.max(0, list.offset - page))}>Previous</button
      >
      <span
        >{n(list.offset + 1)}-{n(Math.min(list.total, list.offset + page))} of {n(list.total)}</span
      >
      <button
        class="c-btn c-btn-ghost c-btn-sm"
        disabled={list.offset + page >= list.total}
        on:click={() => load(id, list.offset + page)}>Next</button
      >
    </div>
  {/if}
</div>
