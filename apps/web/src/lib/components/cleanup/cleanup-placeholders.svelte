<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Two jobs of the converted books, each a panel of its own:
   * "Finished one-time jobs" (`part="placeholders"`, the prototype's `SAFE.once`;
   * placeholders/pass.ts): the values stage 2 took from calibre's placeholder metadata of a
   * converted EPUB, put back as they were: the record, the list of values, and its switch
   * (it stays On so a converted book that turns up later is repaired too).
   * "Converted EPUBs follow Calibre" (`part="epub"`, a job outside the daily run;
   * epub-follow/follow.ts): Calibre's values written into the converted books' EPUBs, and again
   * when they change. Without `part` both are drawn, one under the other.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    epubFollowChange,
    epubFollowLines,
    epubFollowState,
    epubFollowStats,
    placeholderChange,
    placeholderLines,
    placeholderState,
    placeholderStats,
    type PlaceholderMode,
    type PlaceholderStatus
  } from '$lib/cleanup/placeholders-text';
  import { STEP } from '$lib/cleanup/run-steps';
  import { askSwitchTo } from '$lib/cleanup/safety-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { epubFollowOnCopy, placeholdersOnCopy } from '$lib/confirm/confirm-copy';
  import StepBlock from './step/step-block.svelte';
  import StepRun from './step/step-run.svelte';
  import StepChange from './step/step-change.svelte';
  import StepEmpty from './step/step-empty.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepList from './step/step-list.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';
  import StepTech from './step/step-tech.svelte';

  export let api: CleanupApi;
  /** Which of the two jobs to show: the finished repair, the EPUBs that follow Calibre, or both. */
  export let part: 'placeholders' | 'epub' | null = null;
  /** The library the page is of (its books' covers are asked for there). */
  export let libraryId: string | null = api.libraryId;
  /** The line under the panel's title (read by the panel of the finished repair). */
  export let subtitle = '';
  // Set here and not as the default: the panel binds its own (empty) line, which would win.
  $: subtitle = 'A record of a repair whose cause is fixed.';

  const asMode = (v: string) => v as PlaceholderMode;
  const POLL_MS = 5000;
  const PAGE = 50;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  /** What the two lists hold in all, whatever is searched for. */
  let listed: { values: number; epubs: number } | null = null;
  const newest = newestOnly();
  /** The EPUBs' list shows 20 a page, as every list; the server sends up to 50 from the offset. */
  const EPUB_PAGE = 20;
  const REPAIR = 'Converted books’ titles and covers';
  const REPAIR_OPTIONS = [
    { value: 'off', label: 'Off', what: 'The converted books are not looked at.' },
    { value: 'analyse', label: 'Preview', what: 'Lists what would be put back. Writes nothing.' },
    {
      value: 'on',
      label: 'On',
      what: 'Writes the listed values back to Calibre, then has each book looked up online again. Each batch can be undone.'
    }
  ];
  const EPUB_OPTIONS = [
    { value: 'off', label: 'Off', what: 'The converted EPUBs are not looked at.' },
    {
      value: 'analyse',
      label: 'Preview',
      what: 'Lists the EPUBs that differ from Calibre. Writes nothing.'
    },
    {
      value: 'on',
      label: 'On',
      what: 'Writes Calibre’s values into each listed EPUB, and again whenever they change in Calibre.'
    }
  ];

  let status: PlaceholderStatus | null = null;
  let error = '';
  let busy = false;
  let offset = 0;
  let epubOffset = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: lines = status
    ? [
        ...placeholderLines(status),
        `A converted book that needs nothing put back is looked up again by “${STEP.s4.n}” too, on Preview as well.`
      ]
    : [];
  $: epub = status?.epub ?? null;
  $: epubLines = epub
    ? [
        ...epubFollowLines(epub),
        'What is compared with Calibre: the title, authors, series, language and cover inside each converted EPUB.'
      ]
    : [];
  $: both = part === null;

  async function refresh() {
    clearTimeout(timer);
    const fresh = newest();
    try {
      const got = await api.finding(finding).placeholders(offset, epubOffset);
      if (fresh()) {
        status = got;
        if (!finding) listed = { values: got.listTotal, epubs: got.epub?.listTotal ?? 0 };
        error = '';
      }
    } catch (err) {
      if (fresh()) error = (err as Error).message;
    }
    if (!destroyed)
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState === 'hidden' ? POLL_MS * 6 : POLL_MS
      );
  }

  onMount(() => void refresh());
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  async function setMode(mode: PlaceholderMode) {
    if (!status || status.mode === mode || busy) return;
    const ok =
      mode === 'on'
        ? await confirmDestructive(placeholdersOnCopy(status.open))
        : await askSwitchTo(REPAIR, mode, REPAIR_OPTIONS.find((o) => o.value === mode)?.what ?? '');
    if (!ok) return;
    error = '';
    busy = true;
    try {
      status = await api.setPlaceholdersMode(mode);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function setEpubMode(mode: PlaceholderMode) {
    if (!epub || epub.mode === mode || busy) return;
    const c = epub.counts;
    const ok =
      mode === 'on'
        ? await confirmDestructive(epubFollowOnCopy((c.due ?? 0) + (c.claimed ?? 0)))
        : await askSwitchTo(
            STEP.ef?.n ?? 'Converted EPUBs follow Calibre',
            mode,
            EPUB_OPTIONS.find((o) => o.value === mode)?.what ?? ''
          );
    if (!ok) return;
    error = '';
    busy = true;
    try {
      status = await api.setEpubFollowMode(mode);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  function page(to: number) {
    offset = Math.max(0, to);
    return refresh();
  }

  function epubPage(to: number) {
    epubOffset = Math.max(0, to);
    return refresh();
  }
</script>

<div data-testid="placeholders-card">
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if !status}
    {#if !error}<p class="ph-wait">Loading…</p>{/if}
  {:else}
    {#if part !== 'epub'}
      {#if status.waiting && status.mode === 'on'}
        <StepBlock title="Where it stands">
          <p data-testid="placeholders-waiting">Waiting: {status.waiting}</p>
        </StepBlock>
      {/if}

      <StepBlock title={REPAIR}>
        <p>
          Books converted from pictures or text files once carried the converter’s placeholder title
          “in” and a generated cover, and the cleanup had written those over the real ones. This
          repair put each value back. Its cause is fixed, so a new book can’t get a placeholder
          again.
        </p>
        {#if status.books > 0}
          <StepStats items={placeholderStats(status)} />
          <StepList
            name={status.open === 0 ? 'The values it put back' : 'The values'}
            count={listed?.values ?? status.listTotal}
            testid="placeholders-list"
          >
            <StepListView
              total={status.listTotal}
              {offset}
              pageSize={PAGE}
              search={(q) => {
                finding = q;
                return page(0);
              }}
              on:page={(e) => void page(e.detail)}
            >
              {#each status.list as item, i (`${item.calibreId}:${item.field}:${i}`)}
                <StepChange
                  book={{
                    title: item.title ?? `Calibre #${item.calibreId}`,
                    library: libraryId,
                    calibreId: item.calibreId
                  }}
                  {...placeholderChange(item)}
                  source={placeholderState(item)}
                />
              {/each}
            </StepListView>
          </StepList>
        {:else}
          <StepEmpty title="None" text="This library has no converted book to repair." />
        {/if}
      </StepBlock>

      <StepBlock title="Its switch">
        <StepSwitch
          label={REPAIR}
          value={status.mode}
          {busy}
          testid="placeholders-mode"
          options={REPAIR_OPTIONS}
          on:pick={(e) => setMode(asMode(e.detail))}
        />
        {#if status.mode === 'on'}
          <StepHint>It stays On so a converted book that turns up later is repaired too.</StepHint>
        {/if}
      </StepBlock>

      <StepTech {lines} label="Every number of this job" testid="placeholders-lines" />
    {/if}

    {#if part !== 'placeholders'}
      <div class:ph-next={both} data-testid="epub-follow">
        {#if both}<p class="ph-name">{STEP.ef?.n ?? 'Converted EPUBs follow Calibre'}</p>{/if}

        <StepBlock title="Where it stands">
          {#if epub && epub.books > 0}
            <StepRun line={epubFollowState(epub)} testid="epub-follow-state" />
          {:else}
            <StepRun line="Nothing to do" />
            <StepHint>This library has no converted EPUB.</StepHint>
          {/if}
        </StepBlock>

        {#if epub}
          {#if epub.books > 0}
            <StepBlock title="So far">
              <StepStats items={epubFollowStats(epub)} />
            </StepBlock>

            <StepBlock title="Its lists">
              <StepList
                name="The EPUBs"
                count={listed?.epubs ?? epub.listTotal}
                step={STEP.ef?.n ?? ''}
                testid="epub-follow-list"
              >
                <StepListView
                  total={epub.listTotal}
                  offset={epubOffset}
                  pageSize={EPUB_PAGE}
                  search={(q) => {
                    finding = q;
                    return epubPage(0);
                  }}
                  on:page={(e) => void epubPage(e.detail)}
                >
                  {#each epub.list.slice(0, EPUB_PAGE) as item (item.calibreId)}
                    <StepChange
                      book={{
                        title: item.title ?? item.fileTitle ?? `Calibre #${item.calibreId}`,
                        library: libraryId,
                        calibreId: item.calibreId
                      }}
                      {...epubFollowChange(item)}
                    />
                  {/each}
                </StepListView>
              </StepList>
            </StepBlock>
          {/if}

          <StepBlock title="Its switch">
            <StepSwitch
              label="Converted EPUBs"
              value={epub.mode}
              {busy}
              testid="epub-follow-mode"
              options={EPUB_OPTIONS}
              on:pick={(e) => setEpubMode(asMode(e.detail))}
            />
          </StepBlock>

          <StepTech lines={epubLines} testid="epub-follow-lines" />
        {/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .ph-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
  .ph-next {
    margin-top: 22px;
    border-top: var(--c-border-width) solid var(--c-line);
    padding-top: 18px;
  }
  .ph-name {
    margin: 0 0 12px;
    font-weight: 700;
  }
</style>
