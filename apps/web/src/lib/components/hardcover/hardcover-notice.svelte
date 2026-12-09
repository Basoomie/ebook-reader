<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One line on Home while Hardcover shelf sync has changes waiting for Review (the first sync,
   * or more changes than Settings › Library › Hardcover allows at once).
   */
  import { onMount } from 'svelte';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { hardcoverApi } from '$lib/sync/sync-service';
  import HardcoverReviewDialog from './hardcover-review-dialog.svelte';

  const api = hardcoverApi();
  const view = api.view;

  onMount(() => void api.reload());

  $: pending = $view.pending;

  async function review() {
    await dialogManager.open(HardcoverReviewDialog, { changes: pending });
  }
</script>

{#if pending.length}
  <p class="c-notice flex flex-wrap items-center gap-3" data-testid="hardcover-notice">
    <span class="grow">
      Hardcover has {pending.length.toLocaleString()}
      {pending.length === 1 ? 'change' : 'changes'} for your library.
    </span>
    <button type="button" class="c-btn c-btn-secondary c-btn-sm" on:click={review}>Review…</button>
  </p>
{/if}
