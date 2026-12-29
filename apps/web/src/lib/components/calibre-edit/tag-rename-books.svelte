<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** The books that still have a renamed tag's earlier name: all of them, found by title. */
  import { onDestroy, onMount } from 'svelte';
  import type { CalibreEditApi } from '$lib/calibre-edit/api';

  export let api: CalibreEditApi;
  export let tagId: string;

  let q = '';
  let books: { title: string; library: string }[] = [];
  let total = -1;
  let error = '';
  let loading = false;
  let asked = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let more: HTMLElement | undefined;
  let observer: IntersectionObserver | undefined;

  async function load(from: number) {
    const mine = ++asked;
    loading = true;
    error = '';
    try {
      const page = await api.tagRenameBooks(tagId, q, from);
      if (mine !== asked) return;
      books = from === 0 ? page.books : [...books, ...page.books];
      total = page.total;
    } catch (err) {
      if (mine === asked) error = (err as Error).message;
    } finally {
      if (mine === asked) loading = false;
    }
  }

  function typed(value: string) {
    q = value;
    clearTimeout(timer);
    timer = setTimeout(() => load(0), 250);
  }

  // The next books come when the end of the list is reached; the button does the same.
  function watch(node: HTMLElement | undefined) {
    observer?.disconnect();
    if (!node || typeof IntersectionObserver === 'undefined') return;
    observer = new IntersectionObserver((e) => {
      if (e.some((x) => x.isIntersecting) && !loading) load(books.length);
    });
    observer.observe(node);
  }
  $: watch(more);

  onMount(() => load(0));
  onDestroy(() => {
    clearTimeout(timer);
    observer?.disconnect();
  });
</script>

<label class="block text-sm">
  <span class="font-semibold">Find a book</span>
  <input
    class="c-input mt-1 w-full"
    value={q}
    data-testid="tag-rename-find"
    on:input={(e) => typed(e.currentTarget.value)}
  />
</label>
<ul class="mt-2" data-testid="tag-rename-books">
  {#each books as b, i (i)}
    <li class="flex items-baseline justify-between gap-3 border-t border-c-line py-2 text-sm">
      <span class="min-w-0 break-words" lang="ja">{b.title}</span>
      <span class="shrink-0 text-c-muted">{b.library}</span>
    </li>
  {/each}
</ul>
{#if error}
  <p class="text-sm text-c-seal" role="alert">{error}</p>
{:else if total === 0}
  <p class="text-sm text-c-muted">No book found.</p>
{:else if books.length < total}
  {#key books.length}
    <div class="-ml-3" bind:this={more}>
      <button
        type="button"
        class="c-btn c-btn-ghost c-btn-sm"
        disabled={loading}
        on:click={() => load(books.length)}>Show more</button
      >
    </div>
  {/key}
{/if}
