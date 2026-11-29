<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Tier lists (2026-11-28, docs/design/tier-lists.md): one list (`?id=`). The board (1-8
   * named ranks of covers that wrap) and the Shelf (books added but not ranked yet; a
   * sheet on phones). Rank a book by tapping it and then a rank, with the keys (1-8, 0, the
   * arrows, Delete, Esc) or by dragging. Every edit is saved on this device at once (the
   * sync outbox keeps one entry per list and the sync runner waits before pushing, so a
   * burst of moves is one push).
   */
  import { browser } from '$app/environment';
  import { page } from '$app/stores';
  import AppBottomBar from '$lib/components/app-nav/app-bottom-bar.svelte';
  import AppHeader from '$lib/components/app-nav/app-header.svelte';
  import AddBooksDialog from '$lib/components/tier-lists/add-books-dialog.svelte';
  import RankDialog, { type RankAnswer } from '$lib/components/tier-lists/rank-dialog.svelte';
  import TierImageDialog from '$lib/components/tier-lists/tier-image-dialog.svelte';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { deleteTierRankCopy, startOverTierListCopy } from '$lib/confirm/confirm-copy';
  import { pxScreen } from '$lib/css-classes';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { pagePath } from '$lib/data/env';
  import { einkMode$ } from '$lib/data/store';
  import { formatPageTitle } from '$lib/functions/format-page-title';
  import { localStamp } from '$lib/functions/download-blob';
  import { bookDetailsHref } from '$lib/library/format';
  import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
  import type { CatalogBook } from '$lib/library/types';
  import { tierListsApi } from '$lib/sync/sync-service';
  import { cardKey, cardTitle } from '$lib/tier-lists/cards';
  import { openTierCatalog, type TierCatalog } from '$lib/tier-lists/catalog';
  import { tierDrag, type Drop } from '$lib/tier-lists/drag';
  import type { ImageContent } from '$lib/tier-lists/tier-image';
  import {
    addItems,
    addRank,
    allItems,
    applyPreset,
    clearRank,
    deleteRank,
    itemCount,
    MAX_LIST_NAME,
    MAX_RANKS,
    moveAcross,
    moveItem,
    moveRank,
    moveWithin,
    placeByRating,
    placeOf,
    presetOf,
    PRESETS,
    rankedCount,
    removeItems,
    renameList,
    renameRank,
    setSubtitle,
    stackedRankName,
    startOver,
    type Place,
    type TierList
  } from '$lib/tier-lists/tier-lists';
  import {
    faEllipsis,
    faImage,
    faPlus,
    faRotateLeft,
    faStar,
    faXmark
  } from '@fortawesome/free-solid-svg-icons';
  import { onDestroy, onMount, tick } from 'svelte';
  import Fa from 'svelte-fa';

  const api = tierListsApi();

  let id = '';
  let catalog: TierCatalog | null | undefined;
  /** undefined: loading; null: no such list (deleted, perhaps on another device). */
  let list: TierList | null | undefined;
  let books = new Map<string, CatalogBook>();
  /** Looked up and not in the library any more: not drawn, dropped on the next edit. */
  let gone = new Set<string>();
  let selected: string | null = null;
  let editing: { kind: 'name' } | { kind: 'subtitle' } | null = null;
  let draft = '';
  /** Wide screens: the shelf is a column beside the board, with the selected book in it. */
  let wide = true;
  let saveError = '';
  let notice = '';
  /** An edit not written yet (a list from another device then waits). */
  let pending = false;
  /** Writes run one after another, so an older version never lands after a newer one. */
  let saving: Promise<void> = Promise.resolve();
  let stopListening: (() => void) | null = null;
  let stopWide: (() => void) | null = null;
  let destroyed = false;
  let canDrag = true;

  // Prerendered without a query: the id is read in the browser only.
  $: id = browser ? ($page.url.searchParams.get('id') ?? '') : '';
  $: dragOn = canDrag && !$einkMode$;
  $: selectedBook = selected ? books.get(selected) : undefined;
  $: selectedPlace = list && selected ? placeOf(list, selected) : null;
  $: preset = list ? presetOf(list) : null;
  $: count = list ? itemCount(list) : 0;
  $: ranked = list ? rankedCount(list) : 0;
  $: ratedOnShelf = list ? list.shelf.filter((i) => (books.get(i)?.rating ?? 0) > 0).length : 0;

  onMount(async () => {
    canDrag = typeof matchMedia !== 'function' || !matchMedia('(any-pointer: none)').matches;
    if (typeof matchMedia === 'function') {
      const query = matchMedia('(min-width: 1024px)');
      wide = query.matches;
      const onWide = () => (wide = query.matches);
      query.addEventListener?.('change', onWide);
      stopWide = () => query.removeEventListener?.('change', onWide);
    }
    catalog = await openTierCatalog(Number($libraryRequestTimeoutSeconds$) || 0).catch(() => null);
    await load();
    api
      .onChanged((ids, remote) => {
        // Another device changed this list: take it, unless an edit here is still unsaved
        // (then this device's save comes later and wins, as for every synced record).
        if (remote && ids.includes(id) && !pending) void load();
      })
      .then((off) => {
        if (destroyed) off();
        else stopListening = off;
      })
      .catch(() => {});
  });

  onDestroy(() => {
    destroyed = true;
    stopListening?.();
    stopWide?.();
  });

  async function load() {
    const fresh = id ? await api.load(id) : null;
    if (destroyed) return;
    list = fresh;
    if (fresh) await lookupMissing(fresh);
  }

  async function lookupMissing(l: TierList) {
    if (!catalog) return;
    const missing = allItems(l).filter((i) => !books.has(i) && !gone.has(i));
    if (!missing.length) return;
    try {
      const found = await catalog.lookup(missing);
      if (destroyed) return;
      books = new Map([...books, ...found.map((b) => [b.id, b] as const)]);
      // Only the server says a book is gone; this device's copy may simply lack it.
      if (!catalog.offline) {
        const seen = new Set(found.map((b) => b.id));
        gone = new Set([...gone, ...missing.filter((i) => !seen.has(i))]);
      }
    } catch (error) {
      notice = `Covers could not be loaded: ${(error as Error).message}`;
    }
  }

  /** Every edit goes through here: shown and saved on this device at once. */
  function change(next: TierList) {
    if (!list || next === list) return;
    const cleaned = gone.size ? removeItems(next, [...gone]) : next;
    const snapshot = { ...cleaned, updatedAt: Date.now() };
    list = snapshot;
    pending = true;
    saveError = '';
    saving = saving.then(() => write(snapshot));
  }

  async function write(snapshot: TierList) {
    try {
      await api.save(snapshot);
      if (list === snapshot) pending = false;
    } catch (error) {
      saveError = (error as Error).message;
    }
  }

  // ---- names ---------------------------------------------------------------

  async function startEdit(target: NonNullable<typeof editing>) {
    if (!list) return;
    editing = target;
    selected = null;
    draft = target.kind === 'name' ? list.name : list.subtitle;
    await tick();
    const el = document.querySelector<HTMLInputElement>('[data-tier-edit]');
    el?.focus();
    el?.select();
  }

  function commitEdit() {
    if (!list || !editing) return;
    const target = editing;
    editing = null;
    if (target.kind === 'name') change(renameList(list, draft));
    else change(setSubtitle(list, draft));
  }

  function onEditKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitEdit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      editing = null;
    }
  }

  // ---- ranking -------------------------------------------------------------

  function select(item: string) {
    selected = selected === item ? null : item;
  }

  function place(item: string, to: Place) {
    if (!list) return;
    change(moveItem(list, item, to));
  }

  /**
   * A rank picked for the selected book. Narrow screens: the book is then let go, so the
   * bar of ranks closes and the next book can be picked; wide screens keep it (for the keys).
   */
  function pick(item: string, to: Place) {
    place(item, to);
    if (!wide) selected = null;
  }

  function removeFromList(item: string) {
    if (!list) return;
    change(removeItems(list, [item]));
    if (selected === item) selected = null;
  }

  function onDrop(drop: Drop) {
    if (!list) return;
    const target = drop.place === 'shelf' ? list.shelf : list.ranks[drop.place]?.items;
    if (!target) return;
    const rest = target.filter((i) => i !== drop.item);
    const at = drop.before ? rest.indexOf(drop.before) : -1;
    change(moveItem(list, drop.item, drop.place, at < 0 ? undefined : at));
  }

  function typing(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  }

  function onKeydown(event: KeyboardEvent) {
    if (
      !list ||
      !selected ||
      typing(event.target) ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return;
    if (dialogManager.dialogs$.getValue().length) return;
    const item = selected;
    const k = event.key;
    let next: TierList | null = null;
    if (/^[1-8]$/.test(k) && Number(k) <= list.ranks.length)
      next = moveItem(list, item, Number(k) - 1);
    else if (k === '0') next = moveItem(list, item, 'shelf');
    else if (k === 'ArrowLeft') next = moveWithin(list, item, -1);
    else if (k === 'ArrowRight') next = moveWithin(list, item, 1);
    else if (k === 'ArrowUp') next = moveAcross(list, item, -1);
    else if (k === 'ArrowDown') next = moveAcross(list, item, 1);
    else if (k === 'Delete' || k === 'Backspace') {
      event.preventDefault();
      removeFromList(item);
      return;
    } else if (k === 'Escape') {
      selected = null;
      event.preventDefault();
      return;
    } else return;
    event.preventDefault();
    change(next);
    void tick().then(() =>
      document.querySelector<HTMLElement>(`[data-tier-card][data-id="${item}"]`)?.scrollIntoView({
        block: 'nearest'
      })
    );
  }

  // ---- ranks ---------------------------------------------------------------

  /** A rank's name and actions, in one dialog (a sheet on phones). */
  async function openRank(index: number) {
    if (!list) return;
    const rank = list.ranks[index];
    if (!rank) return;
    const answer = await dialogManager.open<RankAnswer>(RankDialog, {
      name: rank.name,
      count: rank.items.length,
      canUp: index > 0,
      canDown: index < list.ranks.length - 1,
      canDelete: list.ranks.length > 1
    });
    if (!answer || !list) return;
    if (answer.action === 'rename') change(renameRank(list, index, answer.name));
    else if (answer.action === 'delete') await removeRank(index);
    else if (answer.action === 'clear') change(clearRank(list, index));
    else change(moveRank(list, index, answer.action === 'up' ? -1 : 1));
  }

  async function removeRank(index: number) {
    if (!list) return;
    const rank = list.ranks[index];
    if (!rank) return;
    if (
      rank.items.length &&
      !(await confirmDestructive({
        ...deleteTierRankCopy(rank.name, rank.items.length),
        testid: 'tier-rank-delete-confirm'
      }))
    )
      return;
    if (list) change(deleteRank(list, index));
  }

  async function doStartOver() {
    if (!list || !ranked) return;
    if (!(await confirmDestructive({ ...startOverTierListCopy(ranked), danger: false }))) return;
    if (list) change(startOver(list));
  }

  function byRating() {
    if (!list) return;
    const result = placeByRating(list, (i) => books.get(i)?.rating);
    change(result.list);
    notice = result.placed
      ? `Placed ${result.placed.toLocaleString('en')} by your rating.`
      : 'No book on the shelf has a rating of yours.';
  }

  // ---- adding and the image ------------------------------------------------

  function openAdd() {
    if (!list || !catalog) return;
    const l = list;
    dialogManager.dialogs$.next([
      {
        component: AddBooksDialog,
        props: {
          catalog,
          unit: l.unit,
          present: new Set(allItems(l)),
          presentKeys: new Set(
            allItems(l).map((i) => {
              const b = books.get(i);
              return b ? cardKey(l.unit, b) : `b:${i}`;
            })
          ),
          add: (ids: string[]) => {
            if (!list) return 0;
            const result = addItems(list, ids);
            change(result.list);
            if (result.added) void lookupMissing(result.list);
            return result.added;
          },
          remove: (item: string) => removeFromList(item)
        }
      }
    ]);
  }

  function imageContent(l: TierList): ImageContent {
    const item = (i: string) => {
      const b = books.get(i);
      return {
        title: b ? cardTitle(l.unit, b) : '',
        coverUrl: b && catalog ? catalog.thumbnail(b.thumbnail) || null : null
      };
    };
    const shown = (i: string) => books.has(i);
    const n = l.ranks.reduce((s, r) => s + r.items.filter(shown).length, 0);
    const what = l.unit === 'series' ? 'series' : n === 1 ? 'book' : 'books';
    return {
      name: l.name,
      subtitle: l.subtitle,
      ranks: l.ranks.map((r) => ({ name: r.name, items: r.items.filter(shown).map(item) })),
      count: `${n.toLocaleString('en')} ${what}`,
      date: localStamp(new Date())
    };
  }

  function openImage() {
    if (!list) return;
    dialogManager.dialogs$.next([
      { component: TierImageDialog, props: { content: imageContent(list) } }
    ]);
  }

  // ---- drawing helpers -----------------------------------------------------

  // Reactive, so the cards are drawn again when the looked-up books arrive.
  $: thumb = (item: string): string => {
    const b = books.get(item);
    return b && catalog ? catalog.thumbnail(b.thumbnail) : '';
  };

  $: title = (item: string): string => {
    const b = books.get(item);
    return b && list ? cardTitle(list.unit, b) : '';
  };

  $: visible = (items: string[]): string[] =>
    gone.size ? items.filter((i) => !gone.has(i)) : items;
</script>

<svelte:window on:keydown={onKeydown} />

<svelte:head>
  <title>{formatPageTitle(list?.name ?? 'Tier list')}</title>
</svelte:head>

<AppHeader title={list?.name ?? 'Tier list'} />

<!-- Room at the bottom for the narrow screens' bar of ranks, so it never hides the last rank. -->
<div
  class="{pxScreen} pt-16 xl:pt-14 {!wide && selected ? 'pb-80' : 'pb-24'} lg:pb-32"
  data-testid="tier-board-page"
>
  <div class="flex flex-wrap items-center gap-x-4 pt-6">
    <a class="c-link inline-flex min-h-[2.75rem] items-center" href="{pagePath}/tier-lists">
      ← Tier lists
    </a>
    <span class="c-jp-label" aria-hidden="true">番付</span>
  </div>

  {#if list === undefined || catalog === undefined}
    <p class="py-8 text-c-muted">Loading…</p>
  {:else if list === null}
    <p class="c-notice mt-4" data-testid="tier-gone">
      This tier list doesn't exist any more (it may have been deleted on another device).
      <a class="c-link" href="{pagePath}/tier-lists">All tier lists</a>
    </p>
  {:else}
    <!-- The list's name and subtitle: click to rename. -->
    <div class="flex flex-col gap-1 pb-4">
      {#if editing?.kind === 'name'}
        <input
          class="c-tier-edit font-mincho text-2xl font-bold sm:text-3xl"
          data-tier-edit
          maxlength={MAX_LIST_NAME}
          aria-label="List name"
          data-testid="tier-name-input"
          bind:value={draft}
          on:keydown={onEditKeydown}
          on:blur={commitEdit}
        />
      {:else}
        <h1>
          <button
            type="button"
            class="c-tier-title font-mincho text-2xl font-bold sm:text-[2.75rem]"
            title="Rename"
            data-testid="tier-name"
            on:click={() => startEdit({ kind: 'name' })}>{list.name}</button
          >
        </h1>
      {/if}
      {#if editing?.kind === 'subtitle'}
        <input
          class="c-tier-edit text-c-muted"
          data-tier-edit
          maxlength={MAX_LIST_NAME}
          aria-label="Subtitle"
          placeholder="A line under the name"
          data-testid="tier-subtitle-input"
          bind:value={draft}
          on:keydown={onEditKeydown}
          on:blur={commitEdit}
        />
      {:else}
        <button
          type="button"
          class="c-tier-title self-start text-c-muted"
          data-testid="tier-subtitle"
          on:click={() => startEdit({ kind: 'subtitle' })}
          >{list.subtitle || '+ Add a subtitle'}</button
        >
      {/if}
    </div>

    <!-- Toolbar: starting ranks (while they are a preset's; one row that scrolls sideways on
         phones), Start over, the image. -->
    <div class="c-tier-toolbar border-b pb-3" style="border-color: var(--c-gold)">
      {#if preset}
        <div class="c-tier-presets" role="group" aria-label="Starting ranks">
          {#each PRESETS as p (p.id)}
            <button
              type="button"
              class="c-btn c-btn-ghost c-btn-sm shrink-0 px-3"
              aria-pressed={preset === p.id}
              data-testid="tier-preset-{p.id}"
              on:click={() => list && change(applyPreset(list, p.id))}>{p.label}</button
            >
          {/each}
        </div>
      {/if}
      <div class="ml-auto flex shrink-0 items-center gap-2">
        <button
          type="button"
          class="c-btn c-btn-ghost c-btn-sm px-3"
          disabled={!ranked}
          data-testid="tier-start-over"
          on:click={doStartOver}><Fa icon={faRotateLeft} />Start over…</button
        >
        <button
          type="button"
          class="c-btn c-btn-primary c-btn-sm px-4"
          disabled={!ranked}
          data-testid="tier-image"
          on:click={openImage}><Fa icon={faImage} />Image</button
        >
      </div>
    </div>

    {#if saveError}
      <p class="c-notice mt-3" role="alert" data-testid="tier-save-error">{saveError}</p>
    {/if}
    {#if notice}
      <p class="mt-3 text-sm text-c-muted" role="status" data-testid="tier-notice">{notice}</p>
    {/if}
    {#if catalog === null}
      <p class="c-notice mt-3">
        This device isn't connected to the library server, so no covers or books can be shown.
        <a class="c-link" href="{pagePath}/library">Connect on the Library page</a>.
      </p>
    {:else if catalog.offline}
      <p class="mt-3 text-sm text-c-muted" role="status">
        The library server can't be reached: books not on this device show without a cover.
      </p>
    {/if}

    <div class="c-tier-layout mt-4">
      <!-- The board -->
      <section class="c-tier-board" aria-label="Ranks" data-testid="tier-board">
        {#each list.ranks as rank, r (r)}
          <div class="c-tier-rank" data-testid="tier-rank">
            <div class="c-tier-label">
              <button
                type="button"
                class="c-tier-rank-name"
                class:c-tier-rank-top={r === 0}
                class:c-tier-rank-stacked={stackedRankName(rank.name)}
                class:c-tier-rank-long={[...rank.name].length > 3 && !stackedRankName(rank.name)}
                title="Rename or change this rank"
                data-testid="tier-rank-name"
                on:click={() => openRank(r)}>{rank.name}</button
              >
              <button
                type="button"
                class="c-btn c-btn-ghost c-btn-icon c-btn-sm"
                aria-label="Rank {rank.name}: rename, move or delete"
                data-testid="tier-rank-menu"
                on:click={() => openRank(r)}><Fa icon={faEllipsis} /></button
              >
            </div>
            <div
              class="c-tier-items"
              class:c-tier-target={selected !== null && selectedPlace?.place !== r}
              data-place={r}
              data-testid="tier-rank-items"
              use:tierDrag={{ onDrop, enabled: dragOn }}
            >
              {#each visible(rank.items) as item (item)}
                <button
                  type="button"
                  class="c-tier-card"
                  class:c-tier-card-on={selected === item}
                  data-tier-card
                  data-id={item}
                  aria-pressed={selected === item}
                  title={title(item)}
                  data-testid="tier-card"
                  on:click={() => select(item)}
                >
                  {#if thumb(item)}
                    <img src={thumb(item)} alt={title(item)} draggable="false" loading="lazy" />
                  {:else}
                    <span class="c-tier-card-blank">{title(item)}</span>
                  {/if}
                </button>
              {/each}
            </div>
          </div>
        {/each}
        {#if list.ranks.length < MAX_RANKS}
          <button
            type="button"
            class="c-btn c-btn-ghost w-full rounded-none"
            data-testid="tier-add-rank"
            on:click={() => list && change(addRank(list))}><Fa icon={faPlus} />Add a rank</button
          >
        {/if}
      </section>

      <!-- The shelf: a column beside the board on wide screens; above the board on narrow
           ones, its covers in one row that scrolls sideways. -->
      <aside class="c-tier-shelf" aria-label="Shelf" data-testid="tier-shelf">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-c-line p-3">
          <span class="flex items-baseline gap-2">
            <span class="font-mincho text-lg font-bold">Shelf</span>
            <span class="c-count" data-testid="tier-shelf-count">{visible(list.shelf).length}</span>
            <span class="text-sm text-c-muted">to rank</span>
          </span>
          <button
            type="button"
            class="c-btn c-btn-primary c-btn-sm ml-auto px-3"
            disabled={!catalog}
            data-testid="tier-add-books"
            on:click={openAdd}><Fa icon={faPlus} />Add books</button
          >
        </div>

        {#if wide && selected && selectedPlace}
          <div class="border-b border-c-line p-3">
            <div class="flex flex-col gap-2" data-testid="tier-selected">
              <div class="flex items-start gap-2">
                <span
                  class="line-clamp-2 min-w-0 flex-1 font-medium"
                  data-testid="tier-selected-title">{title(selected) || 'This book'}</span
                >
                <button
                  type="button"
                  class="c-btn c-btn-ghost c-btn-icon c-btn-sm -my-1"
                  aria-label="Deselect"
                  data-testid="tier-selected-close"
                  on:click={() => (selected = null)}><Fa icon={faXmark} /></button
                >
              </div>
              <div class="c-tier-chips">
                {#each list.ranks as rank, r (r)}
                  <button
                    type="button"
                    class="c-chip shrink-0"
                    aria-pressed={selectedPlace.place === r}
                    title="Key {r + 1}"
                    data-testid="tier-selected-rank"
                    on:click={() => selected && pick(selected, r)}>{rank.name}</button
                  >
                {/each}
                {#if selectedPlace.place !== 'shelf'}
                  <button
                    type="button"
                    class="c-chip shrink-0"
                    data-testid="tier-selected-shelf"
                    on:click={() => selected && pick(selected, 'shelf')}>Shelf</button
                  >
                {/if}
              </div>
              <div class="flex flex-wrap gap-x-4 text-sm">
                <button
                  type="button"
                  class="c-link min-h-[2.75rem]"
                  data-testid="tier-selected-remove"
                  on:click={() => selected && removeFromList(selected)}>Remove from list</button
                >
                {#if selectedBook}
                  <a
                    class="c-link inline-flex min-h-[2.75rem] items-center"
                    href={bookDetailsHref(pagePath, selectedBook.id)}>Book details</a
                  >
                {/if}
              </div>
              {#if wide}
                <p class="text-xs text-c-muted">
                  Keys: 1-{list.ranks.length} rank · 0 shelf · ←/→ move · ↑/↓ rank above or below · Delete
                  remove · Esc
                </p>
              {/if}
            </div>
          </div>
        {/if}

        <div
          class="c-tier-items c-tier-shelf-items"
          class:c-tier-target={selected !== null && selectedPlace?.place !== 'shelf'}
          data-place="shelf"
          data-testid="tier-shelf-items"
          use:tierDrag={{ onDrop, enabled: dragOn }}
        >
          {#each visible(list.shelf) as item (item)}
            <button
              type="button"
              class="c-tier-card"
              class:c-tier-card-on={selected === item}
              data-tier-card
              data-id={item}
              aria-pressed={selected === item}
              title={title(item)}
              data-testid="tier-card"
              on:click={() => select(item)}
            >
              {#if thumb(item)}
                <img src={thumb(item)} alt={title(item)} draggable="false" loading="lazy" />
              {:else}
                <span class="c-tier-card-blank">{title(item)}</span>
              {/if}
            </button>
          {/each}
        </div>
        {#if !list.shelf.length}
          <p class="px-3 pb-3 text-sm text-c-muted" data-testid="tier-shelf-empty">
            {count ? 'Every book has its rank.' : 'Add books, then rank them.'}
          </p>
        {/if}
        <div class="flex flex-col gap-2 border-t border-c-line p-3 text-sm text-c-muted">
          {#if ratedOnShelf}
            <button
              type="button"
              class="c-btn c-btn-secondary c-btn-sm self-start px-3"
              data-testid="tier-by-rating"
              on:click={byRating}><Fa icon={faStar} />Place by my rating ({ratedOnShelf})</button
            >
          {/if}
          <p>
            {dragOn
              ? 'Drag a cover onto a rank, or tap it and pick one.'
              : 'Tap a cover, then pick a rank.'}
            Tap a rank's name to rename it.
          </p>
        </div>
      </aside>
    </div>

    <!-- Narrow screens: the selected book's ranks in a bar at the bottom (above the phone
         bar), so they are in reach wherever the book is. -->
    {#if !wide && selected && selectedPlace}
      <div class="c-tier-placebar" data-testid="tier-placebar">
        <div class="flex flex-col gap-2" data-testid="tier-selected">
          <div class="flex items-start gap-2">
            <span class="line-clamp-2 min-w-0 flex-1 font-medium" data-testid="tier-selected-title"
              >{title(selected) || 'This book'}</span
            >
            <button
              type="button"
              class="c-btn c-btn-ghost c-btn-icon c-btn-sm -my-1"
              aria-label="Deselect"
              data-testid="tier-selected-close"
              on:click={() => (selected = null)}><Fa icon={faXmark} /></button
            >
          </div>
          <div class="c-tier-chips">
            {#each list.ranks as rank, r (r)}
              <button
                type="button"
                class="c-chip shrink-0"
                aria-pressed={selectedPlace.place === r}
                title="Key {r + 1}"
                data-testid="tier-selected-rank"
                on:click={() => selected && pick(selected, r)}>{rank.name}</button
              >
            {/each}
            {#if selectedPlace.place !== 'shelf'}
              <button
                type="button"
                class="c-chip shrink-0"
                data-testid="tier-selected-shelf"
                on:click={() => selected && pick(selected, 'shelf')}>Shelf</button
              >
            {/if}
          </div>
          <div class="flex flex-wrap gap-x-4 text-sm">
            <button
              type="button"
              class="c-link min-h-[2.75rem]"
              data-testid="tier-selected-remove"
              on:click={() => selected && removeFromList(selected)}>Remove from list</button
            >
            {#if selectedBook}
              <a
                class="c-link inline-flex min-h-[2.75rem] items-center"
                href={bookDetailsHref(pagePath, selectedBook.id)}>Book details</a
              >
            {/if}
          </div>
          {#if wide}
            <p class="text-xs text-c-muted">
              Keys: 1-{list.ranks.length} rank · 0 shelf · ←/→ move · ↑/↓ rank above or below · Delete
              remove · Esc
            </p>
          {/if}
        </div>
      </div>
    {/if}
  {/if}
</div>

<AppBottomBar />

<style>
  .c-tier-title {
    text-align: left;
    border-radius: 6px;
    overflow-wrap: anywhere;
  }

  .c-tier-title:hover {
    text-decoration: underline dotted;
    text-underline-offset: 0.2em;
  }

  .c-tier-edit {
    width: 100%;
    min-width: 0;
    min-height: var(--c-btn-h);
    max-width: 40rem;
    padding: 0 0.5rem;
    border: var(--c-border-width, 1px) solid var(--c-line-strong);
    border-radius: 10px;
    background: var(--c-raised);
    color: var(--c-ink);
  }

  .c-tier-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.75rem;
  }

  .c-tier-presets {
    display: flex;
    min-width: 0;
    max-width: 100%;
    gap: 0.25rem;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .c-tier-layout {
    display: grid;
    gap: 1rem;
    align-items: start;
  }

  /* Narrow screens: the shelf above the board. */
  .c-tier-shelf {
    order: -1;
    min-width: 0;
    border: 1px solid var(--c-line);
    border-radius: 10px;
    background: var(--c-raised);
  }

  .c-tier-board {
    min-width: 0;
    border: 1px solid var(--c-line);
    border-radius: 10px;
    background: var(--c-raised);
    overflow: hidden;
  }

  @media (min-width: 1024px) {
    .c-tier-layout {
      grid-template-columns: minmax(0, 1fr) 20rem;
      gap: 1.5rem;
    }

    .c-tier-shelf {
      order: 0;
      position: sticky;
      top: 4.5rem;
      max-height: calc(100vh - 6rem);
      overflow: auto;
    }
  }

  .c-tier-rank {
    display: flex;
    border-bottom: 1px solid var(--c-line);
  }

  .c-tier-label {
    display: flex;
    width: 4.25rem;
    flex: none;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.15rem;
    padding: 0.5rem 0.15rem;
    border-right: 1px solid var(--c-line);
  }

  .c-tier-rank-name {
    max-width: 100%;
    font-family: var(--font-mincho, 'Shippori Mincho', serif);
    font-size: 2rem;
    font-style: italic;
    font-weight: 600;
    line-height: 1.05;
    overflow-wrap: anywhere;
    border-radius: 6px;
  }

  .c-tier-rank-long {
    font-size: 0.95rem;
  }

  .c-tier-rank-stacked {
    font-size: 1.45rem;
    font-style: normal;
    font-weight: 700;
    writing-mode: vertical-rl;
  }

  .c-tier-rank-top {
    color: var(--c-seal);
  }

  .c-tier-items {
    display: flex;
    min-width: 0;
    min-height: 6.4rem;
    flex: 1 1 auto;
    flex-wrap: wrap;
    align-content: flex-start;
    gap: 0.4rem;
    padding: 0.5rem;
  }

  @media (min-width: 640px) {
    .c-tier-label {
      width: 6.5rem;
      gap: 0.25rem;
      padding: 0.75rem 0.25rem;
    }

    .c-tier-rank-name {
      font-size: 2.6rem;
    }

    .c-tier-rank-long {
      font-size: 1.15rem;
    }

    .c-tier-rank-stacked {
      font-size: 1.9rem;
    }

    .c-tier-items {
      min-height: 8.5rem;
      gap: 0.5rem;
      padding: 0.6rem;
    }
  }

  /* The selected book's ranks: they wrap beside the board, one scrolling row in the bar. */
  .c-tier-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .c-tier-placebar .c-tier-chips {
    flex-wrap: nowrap;
    overflow-x: auto;
    padding-bottom: 0.15rem;
  }

  .c-tier-target {
    outline: 1px dashed var(--c-seal);
    outline-offset: -4px;
  }

  /* Narrow screens: the shelf's covers in one row that scrolls sideways. */
  @media (max-width: 1023px) {
    .c-tier-shelf-items {
      min-height: 0;
      flex-wrap: nowrap;
      overflow-x: auto;
      overscroll-behavior-x: contain;
    }

    .c-tier-shelf-items:empty {
      display: none;
    }
  }

  @media (min-width: 1024px) {
    .c-tier-shelf-items {
      min-height: 6rem;
    }
  }

  .c-tier-placebar {
    position: fixed;
    inset: auto 0 0 0;
    z-index: 25;
    padding: 0.75rem 1rem calc(0.75rem + env(safe-area-inset-bottom, 0px));
    border-top: 1px solid var(--c-line);
    background: var(--c-raised);
    box-shadow: 0 -4px 18px rgb(0 0 0 / 0.18);
  }

  /* Above the phone's bottom bar (shown below 640 px). */
  @media (max-width: 639px) {
    .c-tier-placebar {
      bottom: calc(3.5rem + env(safe-area-inset-bottom, 0px));
      padding-bottom: 0.75rem;
    }
  }

  .c-tier-card {
    position: relative;
    display: block;
    width: 3.9rem;
    flex: none;
    aspect-ratio: 2 / 3;
    overflow: hidden;
    border-radius: 4px;
    background: var(--c-soft-bg);
    box-shadow: 0 2px 6px rgb(0 0 0 / 0.18);
    touch-action: manipulation;
  }

  @media (min-width: 640px) {
    .c-tier-card {
      width: 5.4rem;
    }
  }

  .c-tier-card img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    pointer-events: none;
  }

  .c-tier-card-on {
    outline: 3px solid var(--c-seal);
    outline-offset: 2px;
  }

  .c-tier-card-blank {
    display: block;
    padding: 0.35rem;
    font-size: 0.7rem;
    line-height: 1.25;
    text-align: left;
  }

  :global(.c-tier-ghost) {
    opacity: 0.35;
  }
</style>
