<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The settings of a group that the cleanup works without touching, folded away under one
   * line that says how many there are. Open while searching, so a match inside is seen.
   */
  import { afterUpdate, getContext } from 'svelte';
  import type { Readable } from 'svelte/store';

  const query = getContext<Readable<string>>('cleanup-settings-query');

  let el: HTMLDetailsElement;
  /** Opened by the user (or by a link to a setting inside). */
  let open = false;
  let count = 0;

  afterUpdate(() => {
    const n = el ? el.querySelectorAll('.cs-row:not([hidden])').length : 0;
    if (n !== count) count = n;
  });
</script>

<details
  class="cs-adv"
  bind:this={el}
  open={open || !!$query}
  on:toggle={() => {
    if (!$query && el) open = el.open;
  }}
>
  <summary>Fine-tuning ({count}): the cleanup works without touching these</summary>
  <div class="cs-card"><slot /></div>
</details>
