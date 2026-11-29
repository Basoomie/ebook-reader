<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Tier lists (2026-11-28): Add books. A dense cover grid, kept simple and fast:
   * - Search (book lists): the library's search syntax (fields, -, /regex/), with the
   *   suggestions and "Reads as" when those settings are on; 60 covers at a time as you
   *   scroll; "Add all" adds every match.
   * - Series (series lists): the same box, one card per series (its lowest volume).
   * - Collection: one of your collections, in its own order (series lists: one card per
   *   series it holds).
   * A click adds the cover to the shelf at once (the page saves); a second click takes a
   * cover added here off again. Books already in the list are checked.
   */
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { faCheck, faMagnifyingGlass } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import Modal from '$lib/components/modal/modal.svelte';
  import SearchSuggestions from '$lib/components/library/search-suggestions.svelte';
  import { describeQuery } from '$lib/library/query/describe';
  import { searchReadsAsOn$, searchSuggestionsOn$ } from '$lib/library/search-settings';
  import type { NameListQuery } from '$lib/library/api';
  import type { CatalogBook } from '$lib/library/types';
  import type { Collection } from '$lib/collections/collections';
  import { collectionsApi } from '$lib/sync/sync-service';
  import type { TierCatalog } from '$lib/tier-lists/catalog';
  import { MAX_ITEMS, type TierUnit } from '$lib/tier-lists/tier-lists';
  import { cardKey, seriesCards, type PickCard } from '$lib/tier-lists/cards';

  export let catalog: TierCatalog;
  export let unit: TierUnit;
  /** Every item of the list now, and their card keys (a series list: one per series). */
  export let present: Set<string>;
  export let presentKeys: Set<string>;
  /** Adds to the shelf; returns how many were added (the cap may stop some). */
  export let add: (ids: string[]) => number;
  export let remove: (id: string) => void;
  export let resolver: (value: undefined) => void = () => {};

  const dispatch = createEventDispatcher<{ close: void }>();
  const PAGE = 60;

  type Tab = 'search' | 'collection';
  let tab: Tab = 'search';
  let query = '';
  let cursor = 0;
  let input: HTMLInputElement | undefined;
  let body: HTMLElement | undefined;
  let suggestions: SearchSuggestions | undefined;
  let suggestOpen = false;
  let suggestActiveId: string | undefined;

  let cards: PickCard[] = [];
  let nextCursor: string | null = null;
  /** Collection tab: every id of the picked collection; cards are looked up page by page. */
  let pendingIds: string[] = [];
  let loading = false;
  let error = '';
  let notice = '';
  let added = 0;
  /** Added in this dialog (a second click takes these off again). */
  let mine = new Set<string>();
  let keys = new Set(presentKeys);
  let inList = new Set(present);

  let collections: Collection[] = [];
  let collectionItems = new Map<string, string[]>();
  let collectionId = '';

  let sentinel: HTMLElement | undefined;
  let observer: IntersectionObserver | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The newest request wins: an older answer arriving late is dropped. */
  let asked = 0;
  let destroyed = false;

  $: reading =
    tab === 'search' && $searchReadsAsOn$
      ? describeQuery(query, cursor)
      : { kind: 'none' as const };
  $: room = MAX_ITEMS - inList.size;
  $: canMore = tab === 'search' ? nextCursor !== null : pendingIds.length > 0;

  /** canMore now (a reactive value only updates after the current code finishes). */
  function hasMore(): boolean {
    return tab === 'search' ? nextCursor !== null : pendingIds.length > 0;
  }

  onMount(async () => {
    try {
      const view = await collectionsApi().view();
      collections = [...view.collections].sort((a, b) => a.name.localeCompare(b.name));
      collectionItems = new Map(
        [...view.items].map(([id, items]) => [
          id,
          [...items]
            .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
            .map((i) => i.bookId)
        ])
      );
    } catch {
      collections = [];
    }
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
      });
      await tick();
      if (sentinel) observer.observe(sentinel);
    }
    void search();
    input?.focus();
  });

  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
    observer?.disconnect();
  });

  function close() {
    resolver(undefined);
    dispatch('close');
  }

  function names(q: NameListQuery) {
    return catalog.run((s) => s.names(q));
  }

  function describe(err: unknown): string {
    return (err as Error)?.message ?? String(err);
  }

  /** Book cards, or series cards (one per series) in a series list. */
  function toCards(books: CatalogBook[]): PickCard[] {
    const all = books.map((b) => ({
      id: b.id,
      key: cardKey(unit, b),
      title: unit === 'series' ? (b.series?.name ?? b.title) : b.title,
      thumb: catalog.thumbnail(b.thumbnail)
    }));
    return unit === 'series' ? seriesCards(books, all) : all;
  }

  function addCards(more: PickCard[]) {
    const seen = new Set(cards.map((c) => c.key));
    cards = [...cards, ...more.filter((c) => !seen.has(c.key) && (seen.add(c.key), true))];
  }

  async function search() {
    const ticket = ++asked;
    loading = true;
    error = '';
    cards = [];
    nextCursor = null;
    pendingIds = [];
    const q = query.trim();
    try {
      if (unit === 'series') {
        const page = await catalog.run((s) =>
          s.groups({ by: 'series', q: q || undefined, limit: PAGE })
        );
        if (ticket !== asked || destroyed) return;
        addCards(groupCards(page.groups));
        nextCursor = page.nextCursor;
      } else {
        const page = await catalog.run((s) => s.books({ q: q || undefined, limit: PAGE }));
        if (ticket !== asked || destroyed) return;
        addCards(toCards(page.books));
        nextCursor = page.nextCursor;
      }
    } catch (err) {
      if (ticket === asked) error = describe(err);
    } finally {
      if (ticket === asked) loading = false;
    }
  }

  function groupCards(
    groups: { name: string | null; cover?: { bookId: string; thumbnail: string | null } | null }[]
  ): PickCard[] {
    return groups
      .filter((g) => g.name !== null && g.cover)
      .map((g) => ({
        id: g.cover!.bookId,
        key: `s:${g.name}`,
        title: g.name ?? '',
        thumb: catalog.thumbnail(g.cover!.thumbnail)
      }));
  }

  async function loadMore() {
    if (loading || !hasMore()) return;
    const ticket = asked;
    loading = true;
    try {
      if (tab === 'search') {
        const q = query.trim() || undefined;
        const at = nextCursor ?? undefined;
        if (unit === 'series') {
          const page = await catalog.run((s) =>
            s.groups({ by: 'series', q, limit: PAGE, cursor: at })
          );
          if (ticket !== asked || destroyed) return;
          addCards(groupCards(page.groups));
          nextCursor = page.nextCursor;
        } else {
          const page = await catalog.run((s) => s.books({ q, limit: PAGE, cursor: at }));
          if (ticket !== asked || destroyed) return;
          addCards(toCards(page.books));
          nextCursor = page.nextCursor;
        }
      } else {
        const ids = pendingIds.slice(0, PAGE * 2);
        const books = await catalog.lookup(ids);
        if (ticket !== asked || destroyed) return;
        pendingIds = pendingIds.slice(ids.length);
        addCards(toCards(books));
      }
    } catch (err) {
      if (ticket === asked) error = describe(err);
    } finally {
      if (ticket === asked) loading = false;
    }
    // Still room on the screen: keep filling.
    await tick();
    if (sentinel && hasMore() && !loading && sentinel.getBoundingClientRect().top < innerHeight) {
      void loadMore();
    }
  }

  async function pickCollection(id: string) {
    collectionId = id;
    const ticket = ++asked;
    cards = [];
    error = '';
    pendingIds = [];
    const collection = collections.find((c) => c.id === id);
    if (!collection) return;
    loading = true;
    try {
      const ids =
        collection.type === 'manual'
          ? (collectionItems.get(id) ?? [])
          : await catalog.run((s) => s.bookIds({ q: collection.query ?? '' }));
      if (ticket !== asked || destroyed) return;
      pendingIds = ids;
    } catch (err) {
      if (ticket === asked) error = describe(err);
    } finally {
      if (ticket === asked) loading = false;
    }
    void loadMore();
  }

  function showTab(next: Tab) {
    if (tab === next) return;
    tab = next;
    asked++;
    cards = [];
    error = '';
    nextCursor = null;
    pendingIds = [];
    loading = false;
    if (next === 'search') void search();
    else if (collectionId) void pickCollection(collectionId);
  }

  function onInput() {
    track();
    clearTimeout(timer);
    timer = setTimeout(() => void search(), 300);
  }

  function track() {
    cursor = input?.selectionStart ?? query.length;
  }

  async function pickSuggestion(next: { text: string; cursor: number }) {
    query = next.text;
    await tick();
    input?.focus();
    input?.setSelectionRange(next.cursor, next.cursor);
    cursor = next.cursor;
    clearTimeout(timer);
    timer = setTimeout(() => void search(), 300);
  }

  function onKeydown(event: KeyboardEvent) {
    if (suggestions?.onKeydown(event)) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      clearTimeout(timer);
      void search();
    }
  }

  function toggle(card: PickCard) {
    notice = '';
    if (mine.has(card.id)) {
      remove(card.id);
      mine = new Set([...mine].filter((i) => i !== card.id));
      inList = new Set([...inList].filter((i) => i !== card.id));
      keys = new Set([...keys].filter((k) => k !== card.key));
      added--;
      return;
    }
    if (inList.has(card.id) || keys.has(card.key)) return;
    if (add([card.id]) < 1) {
      notice = `A tier list holds at most ${MAX_ITEMS} books.`;
      return;
    }
    mine = new Set([...mine, card.id]);
    inList = new Set([...inList, card.id]);
    keys = new Set([...keys, card.key]);
    added++;
  }

  let addingAll = false;

  /** Every match (search) or the whole collection, not only the covers loaded so far. */
  async function addAll() {
    if (addingAll) return;
    addingAll = true;
    notice = '';
    try {
      let fresh: PickCard[];
      if (tab === 'search' && unit === 'book') {
        const q = query.trim();
        const ids = await catalog.run((s) => s.bookIds({ q: q || undefined }));
        fresh = ids.map((id) => ({ id, key: `b:${id}`, title: '', thumb: '' }));
      } else {
        // Series lists and collections: load what is left, then add what is shown.
        while (hasMore()) {
          await loadMore();
          if (!hasMore() || loading) break;
        }
        fresh = cards;
      }
      const wanted = fresh.filter((c) => !inList.has(c.id) && !keys.has(c.key));
      const n = add(wanted.map((c) => c.id));
      const took = wanted.slice(0, n);
      mine = new Set([...mine, ...took.map((c) => c.id)]);
      inList = new Set([...inList, ...took.map((c) => c.id)]);
      keys = new Set([...keys, ...took.map((c) => c.key)]);
      added += n;
      if (n < wanted.length) {
        notice = `Added ${n.toLocaleString('en')}: a tier list holds at most ${MAX_ITEMS} books.`;
      }
    } catch (err) {
      notice = `Not added: ${describe(err)}`;
    } finally {
      addingAll = false;
    }
  }

  $: checked = (card: PickCard) => inList.has(card.id) || keys.has(card.key);
</script>

<Modal title="Add books" size="xl" testid="tier-add" on:close={close} panelClass="sm:min-h-[80vh]">
  <svelte:fragment slot="tabs">
    <div class="c-modal-tabs" role="tablist">
      <button
        type="button"
        class="c-modal-tab"
        role="tab"
        aria-selected={tab === 'search'}
        data-testid="tier-add-tab-search"
        on:click={() => showTab('search')}>{unit === 'series' ? 'Series' : 'Search'}</button
      >
      <button
        type="button"
        class="c-modal-tab"
        role="tab"
        aria-selected={tab === 'collection'}
        data-testid="tier-add-tab-collection"
        on:click={() => showTab('collection')}>Collection</button
      >
    </div>
  </svelte:fragment>

  <div class="flex flex-col gap-3" bind:this={body}>
    {#if tab === 'search'}
      <div class="relative">
        <label class="c-tier-search">
          <Fa icon={faMagnifyingGlass} class="text-c-muted" />
          <input
            bind:this={input}
            bind:value={query}
            class="min-w-0 flex-1 bg-transparent outline-none"
            type="search"
            autocomplete="off"
            spellcheck="false"
            placeholder={unit === 'series'
              ? 'Search series (the library search: tag:, author:, /regex/ …)'
              : 'Search the library (tag:, author:, /regex/ …)'}
            aria-label="Search the library"
            aria-controls={suggestOpen ? 'tier-add-suggestions' : undefined}
            aria-activedescendant={suggestActiveId}
            data-testid="tier-add-search"
            on:input={onInput}
            on:click={track}
            on:keyup={track}
            on:keydown={onKeydown}
          />
        </label>
        <SearchSuggestions
          bind:this={suggestions}
          bind:open={suggestOpen}
          bind:activeId={suggestActiveId}
          listId="tier-add-suggestions"
          {query}
          {cursor}
          enabled={$searchSuggestionsOn$}
          names={catalog.offline ? undefined : names}
          container={body}
          on:pick={(event) => pickSuggestion(event.detail)}
        />
      </div>
      {#if reading.kind === 'reads'}
        <p class="text-sm text-c-muted" data-testid="tier-add-reads-as">Reads as: {reading.text}</p>
      {:else if reading.kind === 'error'}
        <p class="text-sm text-c-seal">{reading.error.message}</p>
      {/if}
    {:else}
      <label class="flex flex-wrap items-center gap-3">
        <span class="text-sm text-c-muted">Collection</span>
        <select
          class="c-input min-w-[12rem] flex-1"
          value={collectionId}
          data-testid="tier-add-collection"
          on:change={(ev) => pickCollection(ev.currentTarget.value)}
        >
          <option value="" disabled>Pick a collection…</option>
          {#each collections as c (c.id)}
            <option value={c.id}>{c.name}{c.type === 'smart' ? ' (smart)' : ''}</option>
          {/each}
        </select>
      </label>
      {#if !collections.length}
        <p class="text-sm text-c-muted">You have no collections yet.</p>
      {/if}
    {/if}

    {#if catalog.offline}
      <p class="text-sm text-c-muted" role="status">
        The library server can't be reached: only the books on this device are shown.
      </p>
    {/if}
    {#if error}
      <p class="text-sm text-c-seal" role="alert" data-testid="tier-add-error">{error}</p>
    {/if}

    <ul class="c-tier-pick-grid" data-testid="tier-add-grid">
      {#each cards as card (card.key)}
        <li>
          <button
            type="button"
            class="c-tier-pick"
            class:c-tier-pick-on={checked(card)}
            aria-pressed={checked(card)}
            title={card.title}
            data-testid="tier-add-card"
            data-id={card.id}
            on:click={() => toggle(card)}
          >
            <span class="c-tier-pick-cover">
              {#if card.thumb}
                <img src={card.thumb} alt="" loading="lazy" decoding="async" />
              {:else}
                <span class="c-tier-pick-blank">{card.title}</span>
              {/if}
              {#if checked(card)}
                <span class="c-tier-pick-check" aria-hidden="true"><Fa icon={faCheck} /></span>
              {/if}
            </span>
            <span class="c-tier-pick-title">{card.title}</span>
          </button>
        </li>
      {/each}
    </ul>
    <div bind:this={sentinel} class="h-px" aria-hidden="true" />
    {#if loading}
      <p class="py-2 text-center text-sm text-c-muted" role="status">Loading…</p>
    {:else if !cards.length && !error && (tab === 'search' || collectionId)}
      <p class="py-6 text-center text-c-muted" data-testid="tier-add-empty">No books found.</p>
    {:else if canMore && !observer}
      <button type="button" class="c-btn c-btn-secondary self-center" on:click={loadMore}>
        Show more
      </button>
    {/if}
  </div>

  <svelte:fragment slot="status">
    <span role="status" data-testid="tier-add-status"
      >{notice ||
        `${added.toLocaleString('en')} added · room for ${Math.max(0, room).toLocaleString('en')}`}</span
    >
  </svelte:fragment>
  <svelte:fragment slot="footer">
    <button
      type="button"
      class="c-btn c-btn-secondary"
      disabled={addingAll || (!cards.length && !canMore) || room <= 0}
      data-testid="tier-add-all"
      on:click={addAll}
    >
      {addingAll ? 'Adding…' : tab === 'search' && unit === 'book' ? 'Add all matches' : 'Add all'}
    </button>
    <button type="button" class="c-btn c-btn-primary" data-testid="tier-add-done" on:click={close}>
      Done
    </button>
  </svelte:fragment>
</Modal>

<style>
  .c-tier-search {
    display: flex;
    align-items: center;
    gap: 0.6rem;
    min-height: var(--c-btn-h);
    padding: 0 1rem;
    border: var(--c-border-width, 1px) solid var(--c-line-strong);
    border-radius: 10px;
    background: var(--c-raised);
  }

  .c-tier-pick-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(6.5rem, 1fr));
    gap: 0.9rem 0.75rem;
  }

  .c-tier-pick {
    display: flex;
    width: 100%;
    flex-direction: column;
    gap: 0.35rem;
    text-align: left;
    border-radius: 10px;
  }

  .c-tier-pick-cover {
    position: relative;
    display: block;
    aspect-ratio: 2 / 3;
    width: 100%;
    overflow: hidden;
    border-radius: 4px;
    background: var(--c-soft-bg);
    box-shadow: 0 2px 6px rgb(0 0 0 / 0.15);
  }

  .c-tier-pick-cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .c-tier-pick-blank {
    display: block;
    padding: 0.5rem;
    font-size: 0.75rem;
    line-height: 1.3;
  }

  .c-tier-pick-on .c-tier-pick-cover img,
  .c-tier-pick-on .c-tier-pick-blank {
    opacity: 0.35;
  }

  .c-tier-pick-check {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 1.6rem;
    color: var(--c-seal);
  }

  .c-tier-pick-title {
    display: -webkit-box;
    overflow: hidden;
    font-size: 0.78rem;
    line-height: 1.3;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
  }

  .c-tier-pick-on .c-tier-pick-title {
    color: var(--c-muted);
  }
</style>
