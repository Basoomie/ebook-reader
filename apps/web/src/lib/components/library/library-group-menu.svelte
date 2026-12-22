<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  import DropdownMenu from '$lib/components/dropdown-menu.svelte';
  import { faEllipsisVertical } from '@fortawesome/free-solid-svg-icons';
  import { createEventDispatcher } from 'svelte';
  import Fa from 'svelte-fa';

  /**
   * The ⋮ of a series, author or tag card (2026-11-30): Pin to Home, Make a tier list,
   * Edit series… and Hide from Next in your series (series only), and the cover rule.
   * Everything here is easy to reverse, so nothing asks: the page offers Undo where it
   * matters (hide, blur).
   */
  export let title: string;
  /** Round button over a cover (grid card) or a plain one (list row). */
  export let variant: 'grid' | 'row' = 'grid';
  export let pinned = false;
  /** The cover rule is on (blurred). */
  export let blurred = false;
  /** Tier list: '' = offered; otherwise why it's off (shown as the item's hint). */
  export let tierListOff = '';
  /** Series only: null = no Edit series item; '' = offered; otherwise why it's off. */
  export let editSeriesOff: string | null = null;
  /** Series only, with Next in your series on: null = no item; true = hidden now. */
  export let nextHidden: boolean | null = null;

  const dispatch = createEventDispatcher<{
    pin: void;
    tierList: void;
    editSeries: void;
    nextHide: void;
    blur: void;
  }>();

  const item = 'c-btn c-btn-ghost w-full justify-start px-3 text-left';
  const line = 'my-1 border-t';
</script>

<DropdownMenu
  buttonClass={variant === 'grid'
    ? 'c-btn c-btn-secondary c-cover-dots h-9 min-h-0 w-9 rounded-full p-0'
    : 'c-btn c-btn-ghost c-btn-icon'}
  align="right"
  label="More: {title}"
  testid="group-menu"
  panelWidth="w-64"
  floating
  let:close
>
  <span slot="button" class="flex items-center justify-center" title="More">
    <Fa icon={faEllipsisVertical} />
    <span class="sr-only">More: {title}</span>
  </span>
  <div class="flex flex-col gap-1">
    <button
      type="button"
      class={item}
      data-testid="group-menu-pin"
      on:click={() => {
        close();
        dispatch('pin');
      }}
    >
      {pinned ? 'Unpin from Home' : 'Pin to Home'}
    </button>
    <button
      type="button"
      class={item}
      disabled={!!tierListOff}
      title={tierListOff || undefined}
      data-testid="group-menu-tier-list"
      on:click={() => {
        close();
        dispatch('tierList');
      }}
    >
      Make a tier list of these books
    </button>
    {#if editSeriesOff !== null || nextHidden !== null}
      <div class={line} style="border-color: var(--c-line)" />
    {/if}
    {#if editSeriesOff !== null}
      <button
        type="button"
        class={item}
        disabled={!!editSeriesOff}
        title={editSeriesOff || undefined}
        data-testid="group-menu-edit-series"
        on:click={() => {
          close();
          dispatch('editSeries');
        }}
      >
        Edit series…
      </button>
    {/if}
    {#if nextHidden !== null}
      <button
        type="button"
        class={item}
        data-testid="group-menu-next-hide"
        on:click={() => {
          close();
          dispatch('nextHide');
        }}
      >
        {nextHidden ? 'Show again in Next in your series' : 'Hide from Next in your series'}
      </button>
    {/if}
    <div class={line} style="border-color: var(--c-line)" />
    <button
      type="button"
      class={item}
      title="A book's own cover setting still wins. Tap a blurred cover to see it."
      data-testid="group-menu-blur"
      on:click={() => {
        close();
        dispatch('blur');
      }}
    >
      {blurred ? 'Stop blurring these covers' : 'Blur these covers'}
    </button>
  </div>
</DropdownMenu>
