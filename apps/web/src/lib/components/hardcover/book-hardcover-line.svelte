<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The book page's Hardcover line (Hardcover shelf sync, 2026-12-08): which of your shelves the
   * book is on ("Hardcover · Read 2026/10/17", linked to its page there), and "Log on Hardcover"
   * when you completed it here but it isn't on your Read shelf. Shown only once the shelves were
   * read (there are Hardcover records on this device).
   */
  import { onMount } from 'svelte';
  import { hardcoverApi } from '$lib/sync/sync-service';
  import { entriesOfBook } from '$lib/hardcover/plan';
  import {
    HARDCOVER_SHELF_NAMES,
    hardcoverDate,
    hardcoverSearchUrl
  } from '$lib/hardcover/hardcover-words';
  import type { BookStatus } from '$lib/sync/book-state';

  export let bookId: string;
  export let title: string;
  export let author: string | undefined = undefined;
  export let status: BookStatus | undefined;

  const api = hardcoverApi();
  const view = api.view;

  onMount(() => void api.reload());

  $: setUp = $view.entries.length > 0;
  $: mine = entriesOfBook($view.entries, bookId).sort((a, b) => b.rank - a.rank);
  $: read = mine.find((e) => e.list === 'read');
  $: showLog = setUp && status === 'completed' && !read;
  $: logUrl = mine[0]?.url ?? hardcoverSearchUrl(title, author);
</script>

{#if setUp && (mine.length || showLog)}
  <div class="flex flex-wrap items-center gap-2 text-sm" data-testid="details-hardcover">
    {#each mine as e (e.id)}
      <a
        class="c-chip c-chip-sm"
        href={e.url ?? hardcoverSearchUrl(title, author)}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="details-hardcover-list"
      >
        Hardcover · {HARDCOVER_SHELF_NAMES[
          e.list
        ]}{#if e.date && (e.list === 'read' || e.list === 'reading')}&nbsp;{hardcoverDate(
            e.date
          )}{/if}{#if e.list === 'read' && e.reads.filter((r) => r.finished).length > 1}&nbsp;({e.reads.filter(
            (r) => r.finished
          ).length} reads){/if}
      </a>
    {/each}
    {#if showLog}
      <a
        class="c-btn c-btn-secondary c-btn-sm"
        href={logUrl}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="details-hardcover-log"
      >
        Log on Hardcover
      </a>
    {/if}
  </div>
{/if}
