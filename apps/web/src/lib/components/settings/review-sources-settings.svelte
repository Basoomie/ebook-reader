<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Settings › Library › Reviews › Sources and their order (2026-12-02): the reviews panel's tabs
   * on this device, each shown or not, moved up or down.
   */
  import { faArrowDown, faArrowUp } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import type { ReviewSite } from '$lib/library/api';
  import { SITE_NAMES } from '$lib/reviews/reviews';
  import { REVIEW_SITES, reviewSources$ } from '$lib/reviews/settings';

  // Shown ones in their order, then the hidden ones.
  $: shown = $reviewSources$.filter((s) => REVIEW_SITES.includes(s));
  $: rows = [...shown, ...REVIEW_SITES.filter((s) => !shown.includes(s))];

  function toggle(site: ReviewSite, on: boolean) {
    reviewSources$.next(on ? [...shown, site] : shown.filter((s) => s !== site));
  }

  function move(site: ReviewSite, by: -1 | 1) {
    const order = [...rows];
    const i = order.indexOf(site);
    const j = i + by;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    reviewSources$.next(order.filter((s) => shown.includes(s)));
  }
</script>

<ul class="space-y-2" data-testid="review-sources">
  {#each rows as site, i (site)}
    <li class="flex min-h-[2.75rem] items-center gap-3 text-sm">
      <label class="flex flex-1 items-center gap-3">
        <input
          type="checkbox"
          class="h-5 w-5"
          checked={shown.includes(site)}
          on:change={(e) => toggle(site, e.currentTarget.checked)}
          data-testid="review-source-{site}"
        />
        <span>{SITE_NAMES[site]}</span>
      </label>
      <button
        type="button"
        class="c-btn c-btn-ghost c-btn-icon c-btn-sm"
        aria-label="Move {SITE_NAMES[site]} up"
        disabled={i === 0 || !shown.includes(site)}
        on:click={() => move(site, -1)}><Fa icon={faArrowUp} /></button
      >
      <button
        type="button"
        class="c-btn c-btn-ghost c-btn-icon c-btn-sm"
        aria-label="Move {SITE_NAMES[site]} down"
        disabled={i >= shown.length - 1 || !shown.includes(site)}
        on:click={() => move(site, 1)}><Fa icon={faArrowDown} /></button
      >
    </li>
  {/each}
</ul>
