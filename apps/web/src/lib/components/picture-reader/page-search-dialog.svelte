<script lang="ts">
  /**
   * Search in a picture book (docs/design/picture-reader.md, package 2): the words are looked
   * for in the text of the book's pages and on its pages of words; a result goes to its page.
   */
  import { createEventDispatcher, onMount } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import {
    hitSnippet,
    searchPageText,
    type PageText,
    type PageTextHit,
    type ServerPageText
  } from '$lib/picture-reader/page-text';

  export let title = '';
  export let text: Pick<ServerPageText, 'pages'> | null = null;
  /** The book's pages of words, read from the device (or fetched) while the dialog is open. */
  export let words: (() => Promise<PageText[]>) | null = null;
  /** How many results are listed at most. */
  export let limit = 200;
  export let resolver: (arg0: number | undefined) => void;

  const dispatch = createEventDispatcher<{ close: void }>();
  let query = '';
  let input: HTMLInputElement | undefined;
  let hits: PageTextHit[] = [];
  let wordPages: PageText[] = [];
  let reading = false;
  $: all = wordPages.length > 0 ? { pages: [...(text?.pages ?? []), ...wordPages] } : text;
  $: hits = searchPageText(all, query, limit);
  $: searched = query.trim() !== '';

  onMount(() => {
    input?.focus();
    if (!words) return;
    reading = true;
    words()
      .then((pages) => (wordPages = pages))
      .catch(() => undefined)
      .finally(() => (reading = false));
  });

  function pick(n: number) {
    resolver(n);
    dispatch('close');
  }

  function close() {
    resolver(undefined);
    dispatch('close');
  }
</script>

<Modal
  title="Search in this book"
  subtitle={title}
  size="md"
  dirty={false}
  testid="page-search-dialog"
  on:close={close}
>
  <div class="p-4">
    <input
      bind:this={input}
      bind:value={query}
      type="search"
      class="c-input w-full"
      lang="ja"
      placeholder="Words on the pages"
      aria-label="Words to look for on the pages"
      data-testid="page-search-input"
    />
    {#if searched}
      <p class="mt-3 text-sm opacity-70" data-testid="page-search-count">
        {#if reading}
          Still reading the pages of words…
        {/if}
        {#if hits.length === 0}
          Nothing found on the pages.
        {:else if hits.length >= limit}
          The first {limit} places.
        {:else}
          {hits.length} {hits.length === 1 ? 'place' : 'places'}.
        {/if}
      </p>
      <ul class="psd-list" data-testid="page-search-results">
        {#each hits as hit}
          {#each [hitSnippet(hit)] as cut}
            <li>
              <button
                type="button"
                class="c-btn c-btn-ghost psd-hit"
                data-testid="page-search-hit"
                data-n={hit.n}
                on:click={() => pick(hit.n)}
              >
                <span class="psd-page">Page {hit.n + 1}</span>
                <span class="psd-text" lang="ja"
                  >{cut.before}<mark>{cut.match}</mark>{cut.after}</span
                >
              </button>
            </li>
          {/each}
        {/each}
      </ul>
    {/if}
  </div>
</Modal>

<style>
  .psd-list {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    margin: 0.5rem 0 0;
    padding: 0;
    list-style: none;
  }

  .psd-hit {
    display: flex;
    width: 100%;
    height: auto;
    min-height: var(--c-btn-h);
    align-items: baseline;
    justify-content: flex-start;
    gap: 0.75rem;
    padding-block: 0.5rem;
    text-align: left;
    white-space: normal;
  }

  .psd-page {
    flex: none;
    min-width: 4.5rem;
    font-size: 0.85rem;
    opacity: 0.7;
    font-variant-numeric: tabular-nums;
  }

  .psd-text {
    font-size: 1.05rem;
    line-height: 1.5;
  }
</style>
