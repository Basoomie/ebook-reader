<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "What readers say" on the book page (2026-12-06, per device, off by default): one line after
   * the description with the card's first point and a way into the reviews panel. Only a card
   * already made shows (opened in the panel before, or written ahead); this line never asks for
   * one. Nothing at all otherwise.
   */
  import { createEventDispatcher } from 'svelte';
  import type { LibraryApi, ReadersSayView } from '$lib/library/api';
  import { bookPageLine } from '$lib/reviews/readers-say';

  export let api: LibraryApi;
  export let bookId: string;

  const dispatch = createEventDispatcher<{ open: void }>();

  let view: ReadersSayView | null = null;
  let loadedFor = '';

  async function load(forBook: string) {
    try {
      const v = await api.readersSay(forBook, false, { timeoutSeconds: 20 });
      if (forBook === bookId) view = v;
    } catch {
      // An older server or no AI layer: no line.
    }
  }

  $: if (bookId !== loadedFor) {
    loadedFor = bookId;
    view = null;
    void load(bookId);
  }
  $: line = bookPageLine(view);
</script>

{#if line && view}
  <div
    class="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1"
    data-testid="readers-say-book-line"
  >
    <span class="font-mincho text-sm font-bold text-c-label">読者の声</span>
    <span class="min-w-0 flex-1 text-sm" lang={view.lang}>{line}</span>
    <button
      type="button"
      class="c-btn c-btn-ghost c-btn-sm"
      data-testid="readers-say-book-open"
      on:click={() => dispatch('open')}>What readers say ›</button
    >
  </div>
{/if}
