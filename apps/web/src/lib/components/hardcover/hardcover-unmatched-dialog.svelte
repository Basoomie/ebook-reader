<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Hardcover shelf sync's "Not matched" (2026-12-08, design goodreads-hardcover.md part C): the
   * books on your Hardcover shelves no English reader book matched, read books first (with the
   * day you finished them). Each shows the closest books by the same author or title; Link makes it that
   * book, Not in my library stops asking. Your choice is never decided again; Forget my choice
   * (under "Not in my library") lets the rules try again.
   */
  import { createEventDispatcher, onMount } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import { hardcoverDate } from '$lib/hardcover/hardcover-words';
  import type {
    BookmeterNearBook,
    HardcoverUnmatchedAnswer,
    HardcoverUnmatchedEntry,
    LibraryApi
  } from '$lib/library/api';

  export let api: LibraryApi;
  export let resolver: (changed: boolean | undefined) => void;

  const dispatch = createEventDispatcher<{ close: void }>();
  const LIST: Record<string, string> = {
    read: 'Read',
    reading: 'Currently Reading',
    wish: 'Want to Read',
    paused: 'Paused',
    dnf: 'Did Not Finish'
  };

  let answer: HardcoverUnmatchedAnswer | null = null;
  let error = '';
  let busy: number | null = null;
  let changed = false;
  /** The entry whose search box is open, its text and results. */
  let searching: number | null = null;
  let query = '';
  let results: BookmeterNearBook[] = [];
  let searchTimer: ReturnType<typeof setTimeout> | undefined;

  async function load() {
    try {
      answer = await api.hardcoverUnmatched();
      error = '';
    } catch (err) {
      error = `Can't be shown: ${(err as Error).message}`;
    }
  }

  onMount(load);

  async function choose(e: HardcoverUnmatchedEntry, bookId: string | null | undefined) {
    busy = e.hcBookId;
    try {
      await api.hardcoverChoose(e.hcBookId, bookId);
      changed = true;
      searching = null;
      await load();
    } catch (err) {
      error = `Not saved: ${(err as Error).message}`;
    } finally {
      busy = null;
    }
  }

  function openSearch(e: HardcoverUnmatchedEntry) {
    searching = e.hcBookId;
    query = e.title.replace(/\s*[(（][^)）]*[)）]\s*$/u, '').split(':')[0];
    results = [];
    void search();
  }

  function typed() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void search(), 300);
  }

  async function search() {
    const q = query.trim();
    if (!q) {
      results = [];
      return;
    }
    try {
      results = (await api.hardcoverSearchBooks(q)).books;
    } catch (err) {
      error = `Search failed: ${(err as Error).message}`;
    }
  }

  function close() {
    resolver(changed);
    dispatch('close');
  }

  function when(e: HardcoverUnmatchedEntry): string {
    return e.date && e.list === 'read'
      ? `${LIST[e.list]} · finished ${hardcoverDate(e.date)}`
      : LIST[e.list];
  }
</script>

<Modal
  title="Not matched"
  subtitle="Books on your Hardcover shelves that no English book in the library matched"
  size="lg"
  testid="hardcover-unmatched"
  on:close={close}
>
  {#if error}<ModalSection>
      <div class="min-w-0"><p class="text-red-500" role="alert">{error}</p></div>
    </ModalSection>{/if}
  {#if !answer}
    <ModalSection>
      <div class="min-w-0"><p class="text-sm text-c-muted">Loading…</p></div>
    </ModalSection>
  {:else}
    <ModalSection title="To match ({answer.unmatched.length})">
      <div class="min-w-0">
        {#if answer.unmatched.length === 0}
          <p class="text-sm text-c-muted" data-testid="hardcover-unmatched-none">
            Every book on your shelves is matched or marked Not in my library.
          </p>
        {/if}
        <ul class="flex flex-col divide-y divide-c-line" data-testid="hardcover-unmatched-list">
          {#each answer.unmatched as e (e.hcBookId)}
            <li class="flex gap-3 py-3" data-testid="hardcover-unmatched-item">
              {#if e.cover}
                <img
                  src={e.cover}
                  alt=""
                  class="h-20 w-14 shrink-0 rounded object-cover"
                  loading="lazy"
                />
              {/if}
              <div class="min-w-0 grow">
                <a
                  class="font-medium hover:underline"
                  href={e.url}
                  target="_blank"
                  rel="noopener noreferrer">{e.title}</a
                >
                <div class="text-sm text-c-muted">
                  {e.authors.join(', ')} · {when(e)}
                </div>
                {#if e.near.length}
                  <div class="mt-2 flex flex-col gap-1">
                    {#each e.near as b (b.id)}
                      <div class="flex items-start gap-2">
                        <button
                          type="button"
                          class="c-btn c-btn-secondary c-btn-sm shrink-0"
                          disabled={busy === e.hcBookId}
                          data-testid="hardcover-link-near"
                          on:click={() => choose(e, b.id)}
                        >
                          Link
                        </button>
                        <a
                          class="min-w-0 break-words text-sm underline-offset-2 hover:underline"
                          href="/library/book?id={encodeURIComponent(b.id)}"
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Open this book in a new tab"
                          >{b.title}
                          <span class="text-c-muted">· {b.authors.join(', ')}</span></a
                        >
                      </div>
                    {/each}
                  </div>
                {/if}
                {#if searching === e.hcBookId}
                  <div class="mt-2">
                    <input
                      type="search"
                      class="c-input w-full"
                      placeholder="Search the library by title"
                      aria-label="Search the library by title"
                      bind:value={query}
                      on:input={typed}
                    />
                    <div class="mt-1 flex flex-col gap-1">
                      {#each results as b (b.id)}
                        <div class="flex items-start gap-2">
                          <button
                            type="button"
                            class="c-btn c-btn-secondary c-btn-sm shrink-0"
                            disabled={busy === e.hcBookId}
                            on:click={() => choose(e, b.id)}
                          >
                            Link
                          </button>
                          <a
                            class="min-w-0 break-words text-sm underline-offset-2 hover:underline"
                            href="/library/book?id={encodeURIComponent(b.id)}"
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Open this book in a new tab"
                            >{b.title}
                            <span class="text-c-muted">· {b.authors.join(', ')}</span></a
                          >
                        </div>
                      {:else}
                        {#if query.trim()}<p class="text-sm text-c-muted">
                            No book with that title.
                          </p>{/if}
                      {/each}
                    </div>
                  </div>
                {/if}
                <div class="mt-2 flex flex-wrap gap-2">
                  {#if searching !== e.hcBookId}
                    <button
                      type="button"
                      class="c-btn c-btn-ghost c-btn-sm"
                      on:click={() => openSearch(e)}
                    >
                      Find another book…
                    </button>
                  {/if}
                  <button
                    type="button"
                    class="c-btn c-btn-ghost c-btn-sm"
                    disabled={busy === e.hcBookId}
                    data-testid="hardcover-not-in-library"
                    on:click={() => choose(e, null)}
                  >
                    Not in my library
                  </button>
                </div>
              </div>
            </li>
          {/each}
        </ul>
      </div>
    </ModalSection>
    {#if answer.notInLibrary.length}
      <ModalSection title="Not in my library ({answer.notInLibrary.length})">
        <div class="min-w-0">
          <ul class="flex flex-col divide-y divide-c-line">
            {#each answer.notInLibrary as e (e.hcBookId)}
              <li class="flex items-center gap-3 py-2">
                <div class="min-w-0 grow">
                  <a class="hover:underline" href={e.url} target="_blank" rel="noopener noreferrer"
                    >{e.title}</a
                  >
                  <div class="text-sm text-c-muted">{when(e)}</div>
                </div>
                <button
                  type="button"
                  class="c-btn c-btn-ghost c-btn-sm shrink-0"
                  disabled={busy === e.hcBookId}
                  on:click={() => choose(e, undefined)}
                >
                  Forget my choice
                </button>
              </li>
            {/each}
          </ul>
        </div>
      </ModalSection>
    {/if}
  {/if}
</Modal>
