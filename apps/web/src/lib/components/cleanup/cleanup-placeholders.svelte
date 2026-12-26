<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Converted books' placeholders on /cleanup (placeholders/pass.ts): the values stage 2 took
   * from calibre's placeholder metadata of a converted EPUB, put back as they were. Off /
   * Preview / On (On asks first), the counts per field, stage 4's look again, the list (paged).
   * Below it, "Converted EPUBs follow Calibre" (epub-follow/follow.ts) with its own mode: Calibre's
   * values written into the converted books' EPUBs, and again when they change.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    placeholderItemLine,
    placeholderLines,
    placeholderState,
    epubFollowLine,
    epubFollowLines,
    type PlaceholderMode,
    type PlaceholderStatus
  } from '$lib/cleanup/placeholders-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { STEP } from '$lib/cleanup/run-steps';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { epubFollowOnCopy, placeholdersOnCopy } from '$lib/confirm/confirm-copy';
  import StepBlock from './step/step-block.svelte';
  import StepList from './step/step-list.svelte';
  import StepStats from './step/step-stats.svelte';
  import StepSwitch from './step/step-switch.svelte';

  export let api: CleanupApi;
  /** Which of the two jobs to show: the finished repair, the EPUBs that follow Calibre, or both. */
  export let part: 'placeholders' | 'epub' | null = null;

  const asMode = (v: string) => v as PlaceholderMode;
  /** The totals: how many values of each kind were written back. */
  const PUT_BACK: Record<string, string> = {
    title: 'titles put back',
    authors: 'authors put back',
    publisher: 'publishers put back',
    identifiers: 'store ids put back',
    languages: 'languages put back',
    cover: 'covers put back'
  };
  const POLL_MS = 5000;
  const PAGE = 50;

  let status: PlaceholderStatus | null = null;
  let error = '';
  let busy = false;
  let offset = 0;
  let epubOffset = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  $: lines = placeholderLines(status);
  $: epub = status?.epub ?? null;
  $: epubLines = epubFollowLines(epub);
  $: putBack = status
    ? [
        { n: `${n(status.looked)} of ${n(status.books)}`, label: 'converted books looked at' },
        ...Object.entries(PUT_BACK)
          .map(([field, label]) => ({ n: status?.changes[`${field}:applied`] ?? 0, label }))
          .filter((x) => x.n > 0)
          .map((x) => ({ n: n(x.n), label: x.label }))
      ]
    : [];

  async function refresh() {
    clearTimeout(timer);
    try {
      status = await api.placeholders(offset, epubOffset);
      error = '';
    } catch (err) {
      error = (err as Error).message;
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
    if (mode === 'on') {
      const ok = await confirmDestructive(placeholdersOnCopy(status.open));
      if (!ok) return;
    }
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
    if (mode === 'on') {
      const c = epub.counts;
      const ok = await confirmDestructive(epubFollowOnCopy((c.due ?? 0) + (c.claimed ?? 0)));
      if (!ok) return;
    }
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
    void refresh();
  }

  function epubPage(to: number) {
    epubOffset = Math.max(0, to);
    void refresh();
  }
</script>

{#if status && (status.books > 0 || (status.epub?.books ?? 0) > 0)}
  <div class="flex flex-col gap-4" data-testid="placeholders-card">
    {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}

    {#if status.books > 0 && part !== 'epub'}
      {#if !part}<p class="font-bold">Converted books’ titles and covers</p>{/if}
      <p class="text-sm text-c-muted">
        Books converted from pictures or text files once carried the converter’s placeholder title
        “in”, its language and a generated cover, and the cleanup had written those over the real
        ones. Each value it wrote that Calibre still holds is put back as it was.
      </p>

      {#if status.waiting && status.mode === 'on'}
        <StepBlock title="Where it stands">
          <p class="text-sm" data-testid="placeholders-waiting">Waiting: {status.waiting}</p>
        </StepBlock>
      {/if}

      <StepBlock title="All your books so far">
        <StepStats items={putBack} />
      </StepBlock>

      <StepBlock title="Its lists">
        <StepList
          name={status.open === 0 ? 'The values it put back' : 'The values'}
          count={status.listTotal}
          testid="placeholders-list"
        >
          <ul class="flex flex-col gap-1 text-sm">
            {#each status.list as item, i (`${item.calibreId}:${item.field}:${i}`)}
              <li class="flex flex-col">
                <span class="font-bold"
                  >{item.title ?? ''} <span class="text-c-muted">({item.calibreId})</span></span
                >
                <span>{placeholderItemLine(item)} · {placeholderState(item)}</span>
              </li>
            {/each}
          </ul>
          {#if status.listTotal > PAGE}
            <div class="flex items-center gap-2 text-sm">
              <button
                class="c-btn c-btn-ghost c-btn-sm"
                disabled={offset === 0}
                on:click={() => page(offset - PAGE)}>Previous</button
              >
              <span
                >{n(offset + 1)}–{n(Math.min(offset + PAGE, status.listTotal))} of {n(
                  status.listTotal
                )}</span
              >
              <button
                class="c-btn c-btn-ghost c-btn-sm"
                disabled={offset + PAGE >= status.listTotal}
                on:click={() => page(offset + PAGE)}>Next</button
              >
            </div>
          {/if}
        </StepList>
      </StepBlock>

      <StepBlock title="Its switch">
        <StepSwitch
          label="Converted books"
          value={status.mode}
          {busy}
          testid="placeholders-mode"
          options={[
            { value: 'off', label: 'Off', what: 'The converted books are not looked at.' },
            {
              value: 'analyse',
              label: 'Preview',
              what: 'Lists what would be put back. Writes nothing.'
            },
            {
              value: 'on',
              label: 'On',
              what: 'Writes the listed values back to Calibre, then has each book looked up online again. Each batch can be undone.'
            }
          ]}
          on:pick={(e) => setMode(asMode(e.detail))}
        />
      </StepBlock>

      <details class="text-sm">
        <summary class="cursor-pointer"
          >Every number of this job{#if lines.length > 0}{' '}({n(lines.length)}){/if}</summary
        >
        <p class="mt-1">
          A converted book that needs nothing put back is looked up again by “{STEP.s4.n}” too, on
          Preview as well.
        </p>
        <ul class="mt-1" data-testid="placeholders-lines">
          {#each lines as line (line)}<li>{line}</li>{/each}
        </ul>
      </details>
    {/if}

    {#if epub && epub.books > 0 && part !== 'placeholders'}
      <div
        class="flex flex-col gap-4 {status.books > 0 && !part ? 'border-t pt-4' : ''}"
        data-testid="epub-follow"
      >
        {#if !part}<p class="font-bold">Converted EPUBs follow Calibre</p>{/if}

        <StepBlock title="All your books so far">
          <StepStats
            items={[
              { n: n((epub.counts.due ?? 0) + (epub.counts.claimed ?? 0)), label: 'to write' },
              {
                n: n(epub.counts.held ?? 0),
                label: 'held until Calibre names every author'
              },
              { n: n(epub.counts.gone ?? 0), label: 'no longer in Calibre' }
            ]}
          />
        </StepBlock>

        <StepBlock title="Its lists">
          <StepList name="The EPUBs" count={epub.listTotal} testid="epub-follow-list">
            <ul class="flex flex-col gap-1 text-sm">
              {#each epub.list as item (item.calibreId)}
                <li class="flex flex-col">
                  <span class="font-bold"
                    >{item.title ?? item.fileTitle ?? ''}
                    <span class="text-c-muted">({item.calibreId})</span></span
                  >
                  <span>{epubFollowLine(item)}</span>
                </li>
              {/each}
            </ul>
            {#if epub.listTotal > PAGE}
              <div class="flex items-center gap-2 text-sm">
                <button
                  class="c-btn c-btn-ghost c-btn-sm"
                  disabled={epubOffset === 0}
                  on:click={() => epubPage(epubOffset - PAGE)}>Previous</button
                >
                <span
                  >{n(epubOffset + 1)}–{n(Math.min(epubOffset + PAGE, epub.listTotal))} of {n(
                    epub.listTotal
                  )}</span
                >
                <button
                  class="c-btn c-btn-ghost c-btn-sm"
                  disabled={epubOffset + PAGE >= epub.listTotal}
                  on:click={() => epubPage(epubOffset + PAGE)}>Next</button
                >
              </div>
            {/if}
          </StepList>
        </StepBlock>

        <StepBlock title="Its switch">
          <StepSwitch
            label="Converted EPUBs"
            value={epub.mode}
            {busy}
            testid="epub-follow-mode"
            options={[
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
            ]}
            on:pick={(e) => setEpubMode(asMode(e.detail))}
          />
        </StepBlock>

        <details class="text-sm">
          <summary class="cursor-pointer"
            >Every number of this step{#if epubLines.length > 0}{' '}({n(
                epubLines.length
              )}){/if}</summary
          >
          <p class="mt-1">
            What is compared with Calibre: the title, authors, series, language and cover inside
            each converted EPUB.
          </p>
          <ul class="mt-1" data-testid="epub-follow-lines">
            {#each epubLines as line (line)}<li>{line}</li>{/each}
          </ul>
        </details>
      </div>
    {/if}
  </div>
{/if}
