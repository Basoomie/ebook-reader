<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The Overview's finished books behind one red bar (docs/design/library-overview.md), as a
   * modal (a sheet on phones): exactly the books counted in the bar, the most recently finished
   * first; a book opens its page. Looked up 100 at a time as the list scrolls.
   */
  import { createEventDispatcher, onDestroy } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import CoverImage from '$lib/components/library/cover-image.svelte';
  import { pagePath } from '$lib/data/env';
  import type { LibraryApi } from '$lib/library/api';
  import { bookDetailsHref } from '$lib/library/format';
  import { charsJa } from '$lib/library/overview-text';
  import type { CatalogBook } from '$lib/library/types';

  export let title: string;
  export let subtitle: string;
  export let ids: string[];
  export let api: LibraryApi;
  /** The right-hand line of a book ("Finished 2026-11-10", "Not started"). */
  export let note: (id: string) => string;
  /** Books shown greyed (a series' books you haven't finished). */
  export let dim: (id: string) => boolean = () => false;
  /** Show each book's number in its series. */
  export let numbered = false;
  /** A link under the list ("Open the series in the Library →"). */
  export let footer: { href: string; text: string } | null = null;
  /** Set by dialogManager.open (no answer). */
  export let resolver: (value: undefined) => void = () => {};

  const PAGE = 100;
  const dispatch = createEventDispatcher<{ close: void }>();
  const controller = new AbortController();

  let books: CatalogBook[] = [];
  let asked = 0;
  let loading = false;
  let error = '';

  async function more() {
    if (loading || asked >= ids.length) return;
    loading = true;
    error = '';
    const chunk = ids.slice(asked, asked + PAGE);
    try {
      const got = await api.lookup(chunk, undefined, { signal: controller.signal });
      const byId = new Map(got.books.map((b) => [b.id, b]));
      // In the bar's order; a book the Library no longer shows is left out.
      books = [...books, ...chunk.map((id) => byId.get(id)).filter((b): b is CatalogBook => !!b)];
      asked += chunk.length;
    } catch (err) {
      if (!controller.signal.aborted) error = `Couldn't load the books: ${(err as Error).message}`;
    } finally {
      loading = false;
    }
  }

  void more();
  onDestroy(() => controller.abort());

  function close() {
    resolver(undefined);
    dispatch('close');
  }

  function sentinel(node: HTMLElement) {
    if (typeof IntersectionObserver === 'undefined') return {};
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) void more();
    });
    io.observe(node);
    return { destroy: () => io.disconnect() };
  }

  function authors(book: CatalogBook) {
    return book.authors.map((a) => a.name).join(', ');
  }
</script>

<Modal {title} {subtitle} size="md" testid="overview-finished-dialog" on:close={close}>
  <div class="py-1">
    {#each books as book (book.id)}
      <a
        class="ov-book c-focus"
        class:ov-dim={dim(book.id)}
        href={bookDetailsHref(pagePath, book.id)}
        data-testid="overview-finished-book"
        on:click={close}
      >
        {#if numbered}<span class="ov-num">{book.series?.index ?? ''}</span>{/if}
        <span class="ov-cover"
          ><CoverImage src={book.thumbnail ? api.absolute(book.thumbnail) : ''} compact /></span
        >
        <span class="min-w-0 grow">
          <span class="ov-title">{book.title}</span>
          <span class="ov-sub">{authors(book)}</span>
          <span class="ov-sub ov-when-phone">{note(book.id)}</span>
        </span>
        <span class="ov-when"
          >{note(book.id)}{#if book.charCount && !numbered}<br />{charsJa(
              book.charCount
            )}字{/if}</span
        >
      </a>
    {/each}
    {#if error}
      <p class="c-notice my-3" role="alert">
        {error}
        <button type="button" class="c-btn c-btn-secondary c-btn-sm ml-2" on:click={() => more()}
          >Try again</button
        >
      </p>
    {:else if loading}
      <p class="py-4 text-center text-sm text-c-muted">Loading…</p>
    {:else if asked < ids.length}
      <p class="py-4 text-center text-sm text-c-muted" use:sentinel>
        {ids.length - asked} more as you scroll
      </p>
    {:else if books.length === 0}
      <p class="py-4 text-center text-sm text-c-muted">These books aren't in the Library now.</p>
    {/if}
  </div>
  {#if footer}
    <p class="ov-footer">
      <a class="c-link" href={footer.href} on:click={close}>{footer.text}</a>
    </p>
  {/if}
</Modal>

<style>
  .ov-book {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    border-bottom: 1px solid var(--c-line);
    padding: 0.625rem 0.25rem;
    color: var(--c-ink);
  }

  .ov-book:last-of-type {
    border-bottom: 0;
  }

  .ov-book:hover {
    background-color: var(--c-tint);
  }

  .ov-cover {
    flex: none;
    width: 2.75rem;
    height: 4rem;
    overflow: hidden;
    border-radius: 0.1875rem;
    box-shadow: var(--c-cover-shadow);
  }

  .ov-title {
    display: block;
    font-family: 'Shippori Mincho', 'Noto Serif JP', serif;
    font-size: 0.9375rem;
    font-weight: 700;
    line-height: 1.35;
  }

  .ov-sub {
    display: block;
    color: var(--c-muted);
    font-size: 0.8125rem;
  }

  .ov-when {
    flex: none;
    margin-left: auto;
    color: var(--c-muted);
    font-size: 0.78125rem;
    text-align: right;
    white-space: nowrap;
  }

  .ov-when-phone {
    display: none;
  }

  .ov-num {
    flex: none;
    width: 1.75rem;
    color: var(--c-muted);
    font-size: 0.8125rem;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }

  .ov-dim .ov-cover {
    filter: grayscale(1);
    opacity: 0.45;
  }

  .ov-dim .ov-title {
    color: var(--c-muted);
    font-weight: 500;
  }

  .ov-footer {
    margin: 0.25rem 0 0;
    border-top: 1px solid var(--c-line);
    padding: 0.75rem 0.25rem 0.25rem;
    font-size: 0.8125rem;
  }

  @media (max-width: 640px) {
    .ov-when {
      display: none;
    }

    .ov-when-phone {
      display: block;
    }
  }
</style>
