<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** "Calibre metadata" (Settings > Data): opens the download dialog. */
  import MetadataDownloadDialog from '$lib/components/library/metadata-download-dialog.svelte';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { fontApi } from '$lib/fonts/server-fonts-browser';

  let message = '';

  async function open() {
    message = '';
    const api = await fontApi().catch(() => null);
    if (!api) {
      message =
        'This device is not connected to the library server. Connect it on the Library page first.';
      return;
    }
    await dialogManager.open(MetadataDownloadDialog, { api });
  }
</script>

<div class="flex flex-col items-start gap-2">
  <button class="c-btn c-btn-secondary" data-testid="calibre-metadata" on:click={open}>
    Choose what to download…
  </button>
  {#if message}
    <p role="alert" data-testid="calibre-metadata-message">{message}</p>
  {/if}
</div>
