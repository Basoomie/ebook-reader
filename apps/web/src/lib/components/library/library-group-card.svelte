<script lang="ts">
  /**
   * A series, author, tag or "No series" card in the browse tabs (WP7a). A link to the
   * group's own page; when a cover in it is hidden, the first tap shows it instead.
   */
  import { formatGroupChars, groupCount, groupTitle } from '$lib/library/format';
  import type { CatalogGroup } from '$lib/library/types';
  import { faCheck, faEllipsisVertical } from '@fortawesome/free-solid-svg-icons';
  import { createEventDispatcher } from 'svelte';
  import Fa from 'svelte-fa';
  import CoverCollage from './cover-collage.svelte';

  export let group: CatalogGroup;
  export let href: string;
  /** Resolved tiles (one for a series). */
  export let tiles: { src: string; blurred: boolean }[];
  /** Series: completed volumes (from this device's book state). */
  export let readCount = 0;
  export let layout: 'grid' | 'list' = 'grid';
  export let infoLine = true;
  /** Tags: a "⋯" button for the tag's cover rule. */
  export let menu = false;
  /**
   * The tab's figure while it is sorted by one (series-figures.ts; store-ratings.ts
   * groupFigureText): a badge on the cover in the grid, first in the info line in the list.
   */
  export let figureText: string | null = null;
  /**
   * Recently viewed part 2 (2026-11-30): what the card is ("Series", "Author", "Tag"), first
   * in the info line, where series, authors and tags sit among books.
   */
  export let kindLabel: string | null = null;
  /** The "⋯" button's words (its event is the same). */
  export let menuLabel = 'Cover settings';
  /** Recently viewed's Select (grid only): a tap selects instead of opening. */
  export let selectMode = false;
  export let selected = false;

  const dispatch = createEventDispatcher<{
    reveal: CatalogGroup;
    menu: CatalogGroup;
    toggle: CatalogGroup;
  }>();

  $: hidden = tiles.some((t) => t.blurred);
  $: isSeries = group.by === 'series' && group.name !== null;
  $: details = [
    kindLabel ?? '',
    groupCount(group),
    isSeries && readCount > 0 ? `${readCount}/${group.bookCount} read` : '',
    isSeries ? formatGroupChars(group.chars) : ''
  ].filter(Boolean);

  function onClick(ev: MouseEvent) {
    if (selectMode) {
      ev.preventDefault();
      dispatch('toggle', group);
      return;
    }
    if (!hidden) return;
    ev.preventDefault();
    dispatch('reveal', group);
  }
</script>

{#if layout === 'grid'}
  <li class="c-card min-w-0" data-testid="group-card" data-group={group.name ?? ''}>
    <a
      class="c-focus block rounded-sm"
      {href}
      on:click={onClick}
      aria-pressed={selectMode ? selected : undefined}
      role={selectMode ? 'button' : undefined}
      data-sveltekit-noscroll
    >
      <div
        class="c-cover relative aspect-[2/3] w-full overflow-hidden rounded-sm"
        class:c-cover-selected={selected}
      >
        <CoverCollage {tiles} />
        {#if selectMode}
          <span
            class="absolute bottom-2 left-2 flex h-7 w-7 items-center justify-center rounded border-2 border-gray-800 bg-white text-black"
            aria-hidden="true"
          >
            {#if selected}<Fa icon={faCheck} />{/if}
          </span>
        {/if}
        {#if figureText}
          <span
            class="c-badge absolute bottom-2 left-2 px-2 text-[0.7rem]"
            data-testid="group-figure">{figureText}</span
          >
        {/if}
      </div>
      <div class="mt-2 line-clamp-2 font-mincho text-[15px] font-bold leading-snug">
        {groupTitle(group)}
      </div>
    </a>
    <div class="flex items-start">
      {#if infoLine}
        <div class="min-w-0 grow text-xs leading-relaxed text-c-muted" data-testid="group-info">
          {#each details as line}<div class="truncate">{line}</div>{/each}
        </div>
      {:else}
        <div class="grow" />
      {/if}
      {#if menu && !selectMode}
        <button
          class="c-btn c-btn-ghost -mr-2 c-btn-icon c-btn-sm"
          title={menuLabel}
          aria-label="{menuLabel}: {groupTitle(group)}"
          data-testid="group-menu"
          on:click={() => dispatch('menu', group)}
        >
          <Fa icon={faEllipsisVertical} />
        </button>
      {/if}
    </div>
  </li>
{:else}
  <li
    class="c-group-row flex items-center border-b"
    style="border-color: var(--c-line)"
    data-testid="group-card"
    data-group={group.name ?? ''}
  >
    <a
      class="c-focus flex min-w-0 grow items-center gap-4 px-1 py-3"
      {href}
      on:click={onClick}
      data-sveltekit-noscroll
    >
      <div class="c-cover h-[72px] w-12 shrink-0 overflow-hidden rounded-sm">
        <CoverCollage {tiles} compact />
      </div>
      <div class="min-w-0 grow">
        <div class="line-clamp-2 font-mincho font-bold">{groupTitle(group)}</div>
        {#if infoLine}
          <div class="truncate text-sm text-c-muted" data-testid="group-info">
            {#if figureText}<span data-testid="group-figure">{figureText}</span> ·
            {/if}{details.join(' · ')}
          </div>
        {/if}
      </div>
    </a>
    {#if menu}
      <button
        class="c-btn c-btn-ghost c-btn-icon"
        title={menuLabel}
        aria-label="{menuLabel}: {groupTitle(group)}"
        data-testid="group-menu"
        on:click={() => dispatch('menu', group)}
      >
        <Fa icon={faEllipsisVertical} />
      </button>
    {/if}
  </li>
{/if}

<style>
  @media (hover: hover) {
    .c-group-row:hover {
      background-color: var(--c-tint);
    }
  }

  .c-cover-selected {
    outline: 3px solid var(--c-link);
    outline-offset: 2px;
  }
</style>
