<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  import DropdownMenu from '$lib/components/dropdown-menu.svelte';
  import {
    COVER_SIZE_MAX,
    COVER_SIZE_MIN,
    COVER_SIZE_START,
    COVER_SIZE_STEP,
    autoColumns,
    columnRange,
    columnsFor,
    coverSize,
    sizeForColumns
  } from '$lib/library/cover-size';
  import { coverBlurDefault, type CoverBlurDefault } from '$lib/library/cover-blur';
  import {
    libraryAutoLoad$,
    libraryCoverBlur$,
    libraryCoverSize$,
    libraryInfoLine$,
    libraryTitleMode$,
    libraryView$,
    type LibraryTitleMode
  } from '$lib/library/settings';
  import { faChevronDown, faTableCellsLarge } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';

  /**
   * WP19a: the Display button of the Library and the Collections page. Every choice is a
   * per-device setting and applies at once.
   */

  /** Show "Details under covers" (lists of books, not the Collections page). */
  export let details = true;
  /** Show "Load more while scrolling". */
  export let autoLoad = true;
  /**
   * The width of the cover grid in front of you (0 = not known). Known, the slider picks
   * covers per row (2026-12-22); else it picks a width in px as before.
   */
  export let gridWidth = 0;

  let windowWidth = 0;

  $: grid = $libraryView$ !== 'list';
  $: size = coverSize($libraryCoverSize$);
  $: blurDefault = coverBlurDefault($libraryCoverBlur$);

  const BLUR_CHOICES: { value: CoverBlurDefault; label: string }[] = [
    { value: 'rules', label: 'By rules' },
    { value: 'all', label: 'Blur all' },
    { value: 'none', label: 'Show all' }
  ];

  const TITLE_CHOICES: { value: LibraryTitleMode; label: string }[] = [
    { value: 'show', label: 'Show' },
    { value: 'truncate', label: 'Truncate' },
    { value: 'hide', label: 'Hide' }
  ];

  function onSlider(ev: Event) {
    $libraryCoverSize$ = coverSize((ev.currentTarget as HTMLInputElement).value);
  }

  $: perRow = gridWidth > 0;
  // The page reports the width rounded (1200.8 px as 1201): a pixel less never overflows.
  $: width = Math.max(0, gridWidth - 1);
  $: [fewest, most] = perRow ? columnRange(width) : [1, 1];
  $: columns = perRow
    ? Math.min(most, Math.max(fewest, size ? columnsFor(width, size) : autoColumns(windowWidth)))
    : 0;
  // Left is small covers (more per row), right is large, as the px slider was.
  $: sliderValue = most + fewest - columns;

  function onPerRow(ev: Event) {
    const value = Number((ev.currentTarget as HTMLInputElement).value);
    $libraryCoverSize$ = sizeForColumns(width, most + fewest - value);
  }
</script>

<svelte:window bind:innerWidth={windowWidth} />

<DropdownMenu
  buttonClass="c-btn c-btn-ghost px-3"
  align="right"
  label="Display"
  testid="display-menu"
  panelWidth="w-80"
>
  <span slot="button" class="flex items-center gap-2"
    ><Fa icon={faTableCellsLarge} />Display<span class="opacity-70" aria-hidden="true"
      ><Fa icon={faChevronDown} size="xs" /></span
    ></span
  >
  <div class="flex flex-col gap-3 p-1">
    <div class="grid grid-cols-2 gap-1" role="group" aria-label="View">
      <button
        type="button"
        class="c-btn c-btn-secondary px-3"
        aria-pressed={grid}
        data-testid="view-grid"
        on:click={() => ($libraryView$ = 'grid')}
      >
        Grid
      </button>
      <button
        type="button"
        class="c-btn c-btn-secondary px-3"
        aria-pressed={!grid}
        data-testid="view-list"
        on:click={() => ($libraryView$ = 'list')}
      >
        List
      </button>
    </div>
    <div>
      <label class="flex flex-col gap-1" for="library-cover-size">
        <span class="flex justify-between text-sm">
          <span class="font-medium">Cover size</span>
          <span class="text-c-muted" data-testid="cover-size-value"
            >{#if perRow}{size ? '' : 'Automatic · '}{columns} per row{:else}{size
                ? `${size} px`
                : 'Automatic'}{/if}</span
          >
        </span>
      </label>
      {#if perRow}
        <input
          id="library-cover-size"
          class="c-range h-12 w-full"
          type="range"
          min={fewest}
          max={most}
          step={1}
          value={sliderValue}
          aria-valuetext="{columns} per row"
          disabled={!grid || fewest === most}
          data-testid="cover-size"
          on:input={onPerRow}
        />
      {:else}
        <input
          id="library-cover-size"
          class="c-range h-12 w-full"
          type="range"
          min={COVER_SIZE_MIN}
          max={COVER_SIZE_MAX}
          step={COVER_SIZE_STEP}
          value={size || COVER_SIZE_START}
          disabled={!grid}
          data-testid="cover-size"
          on:input={onSlider}
        />
      {/if}
      <div class="flex items-center justify-between text-xs text-c-muted">
        <span>Small</span>
        <button
          type="button"
          class="c-btn c-btn-secondary c-btn-sm px-3 text-sm"
          aria-pressed={size === 0}
          disabled={!grid}
          data-testid="cover-size-auto"
          on:click={() => ($libraryCoverSize$ = 0)}
        >
          Automatic
        </button>
        <span>Large</span>
      </div>
    </div>
    <div>
      <span class="text-sm font-medium" id="library-cover-blur">Hidden covers</span>
      <div class="mt-1 grid grid-cols-3 gap-1" role="group" aria-labelledby="library-cover-blur">
        {#each BLUR_CHOICES as choice (choice.value)}
          <button
            type="button"
            class="c-btn c-btn-secondary px-2 text-sm"
            aria-pressed={blurDefault === choice.value}
            data-testid="cover-blur-{choice.value}"
            on:click={() => ($libraryCoverBlur$ = choice.value)}
          >
            {choice.label}
          </button>
        {/each}
      </div>
      <p class="mt-1 text-xs text-c-muted" data-testid="cover-blur-hint">
        {blurDefault === 'rules'
          ? 'Blurs covers by your tag, author, series and collection rules.'
          : blurDefault === 'all'
            ? 'Blurs every cover on this device.'
            : 'Shows every cover on this device; the rules are ignored here.'}
        A book's own setting still wins.
      </p>
    </div>
    {#if details}
      <div>
        <span class="text-sm font-medium" id="library-title-mode">Titles under covers</span>
        <div class="mt-1 grid grid-cols-3 gap-1" role="group" aria-labelledby="library-title-mode">
          {#each TITLE_CHOICES as choice (choice.value)}
            <button
              type="button"
              class="c-btn c-btn-secondary px-2 text-sm"
              aria-pressed={($libraryTitleMode$ || 'show') === choice.value}
              disabled={!grid}
              data-testid="title-mode-{choice.value}"
              on:click={() => ($libraryTitleMode$ = choice.value)}
            >
              {choice.label}
            </button>
          {/each}
        </div>
        <p class="mt-1 text-xs text-c-muted">
          Truncate cuts long titles to two lines so every row is even.
        </p>
      </div>
      <label class="flex min-h-[3rem] items-center gap-3 text-sm">
        <input
          class="h-5 w-5 rounded"
          type="checkbox"
          data-testid="view-details"
          bind:checked={$libraryInfoLine$}
        />
        Details under covers
      </label>
    {/if}
    {#if autoLoad}
      <label class="flex min-h-[3rem] items-center gap-3 text-sm">
        <input
          class="h-5 w-5 rounded"
          type="checkbox"
          data-testid="auto-load"
          bind:checked={$libraryAutoLoad$}
        />
        Load more while scrolling
      </label>
    {/if}
  </div>
</DropdownMenu>
