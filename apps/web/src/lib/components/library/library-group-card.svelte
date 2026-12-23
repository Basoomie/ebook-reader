<script lang="ts">
  /**
   * A series, author, tag or "No series" card in the browse tabs (WP7a). A link to the
   * group's own page; when a cover in it is hidden, the first tap shows it instead.
   */
  import { formatGroupLength, groupCount, groupTitle } from '$lib/library/format';
  import { termNameParts } from '$lib/library/tag-terms';
  import type { CatalogGroup } from '$lib/library/types';
  import { faCheck } from '@fortawesome/free-solid-svg-icons';
  import { createEventDispatcher } from 'svelte';
  import Fa from 'svelte-fa';
  import CoverCollage from './cover-collage.svelte';
  import { hyphenLang } from '$lib/functions/text-lang';

  export let group: CatalogGroup;
  export let href: string;
  /** Resolved tiles (one for a series). */
  export let tiles: { src: string; blurred: boolean }[];
  /** Series: completed volumes (from this device's book state). */
  export let readCount = 0;
  export let layout: 'grid' | 'list' = 'grid';
  export let infoLine = true;
  /** The card's ⋮ menu (slot "menu", library-group-menu.svelte) is shown. */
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
  /** Recently viewed's Select (grid only): a tap selects instead of opening. */
  export let selectMode = false;
  export let selected = false;

  const dispatch = createEventDispatcher<{ reveal: CatalogGroup; toggle: CatalogGroup }>();

  $: hidden = tiles.some((t) => t.blurred);
  /** A tag named by both labels: the second one as a muted subtitle (as in the mock). */
  $: termParts = group.by === 'tag' ? termNameParts(group.name) : null;
  $: titleText = termParts ? termParts[0] : groupTitle(group);
  $: isSeries = group.by === 'series' && group.name !== null;
  $: details = [
    kindLabel ?? '',
    groupCount(group),
    isSeries && readCount > 0 ? `${readCount}/${group.bookCount} read` : '',
    isSeries ? formatGroupLength(group) : ''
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
  <li
    class="c-card c-card-q relative min-w-0"
    data-testid="group-card"
    data-group={group.name ?? ''}
  >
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
          <!-- A long figure ("Went on to vol 2: 69 %") wraps inside the cover instead of
               running past its edge on a narrow card (2026-12-22). -->
          <span
            class="c-badge c-figure absolute bottom-2 left-2 px-2 text-[0.7rem]"
            data-testid="group-figure">{figureText}</span
          >
        {/if}
      </div>
      <div
        class="c-group-title mt-2 break-words font-mincho font-bold leading-snug"
        lang={hyphenLang(titleText)}
      >
        {titleText}
      </div>
      {#if termParts}
        <div class="line-clamp-2 text-xs leading-snug text-c-muted" data-testid="group-title-alt">
          {termParts[1]}
        </div>
      {/if}
    </a>
    <!-- The details get the card's whole width; ⋮ sits on the cover's corner as on book
         cards (2026-12-22). -->
    {#if infoLine}
      <div class="text-xs leading-relaxed text-c-muted" data-testid="group-info">
        {#each details as line}<div>{line}</div>{/each}
      </div>
    {/if}
    {#if menu && !selectMode}
      <div class="c-card-dots absolute right-2 top-2 z-10">
        <slot name="menu" />
      </div>
    {/if}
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
        <div class="line-clamp-2 font-mincho font-bold">
          {termParts ? termParts[0] : groupTitle(group)}{#if termParts}<span
              class="ml-2 font-sans text-sm font-normal text-c-muted"
              data-testid="group-title-alt">{termParts[1]}</span
            >{/if}
        </div>
        {#if infoLine}
          <div class="truncate text-sm text-c-muted" data-testid="group-info">
            {#if figureText}<span data-testid="group-figure">{figureText}</span> ·
            {/if}{details.join(' · ')}
          </div>
        {/if}
      </div>
    </a>
    {#if menu}
      <slot name="menu" />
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

  .c-figure {
    max-width: calc(100% - 1rem);
    height: auto;
    min-height: 1.5rem;
    padding-block: 0.125rem;
    border-radius: 10px;
    line-height: 1.25;
    white-space: normal;
  }
</style>
