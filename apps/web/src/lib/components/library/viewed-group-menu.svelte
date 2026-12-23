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
   * Recently viewed part 2 (2026-11-30): the ⋮ of a series, author or tag card in Recently
   * viewed (Home's row, its See all): Remove from Recently viewed…, which asks first.
   */
  export let title: string;

  const dispatch = createEventDispatcher<{ forget: void }>();
</script>

<DropdownMenu
  buttonClass="c-btn c-btn-secondary c-cover-dots h-9 min-h-0 w-9 rounded-full p-0"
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
      class="c-btn c-btn-ghost w-full justify-start px-3 text-left"
      data-testid="group-menu-forget-viewed"
      on:click={() => {
        close();
        dispatch('forget');
      }}
    >
      Remove from Recently viewed…
    </button>
  </div>
</DropdownMenu>
