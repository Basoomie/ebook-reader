<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Removed books, kept for a while" (the prototype's `SAFE.kept`). In the library that has the
   * cleanup's safety folder: the folder with its switch, then Calibre's own trash, one "List
   * them again" for both and the disk's line. In another library: its own Calibre trash.
   */
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { diskLine, type TrashStatus } from '$lib/cleanup/trash-text';
  import type { QuarantineStatus } from '$lib/cleanup/quarantine-text';
  import { diskHint, quarantineSubtitle } from '$lib/cleanup/safety-text';
  import QuarantineCard from './cleanup-quarantine.svelte';
  import TrashCard from './cleanup-trash.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  /** The library that has the cleanup's safety folder (one for every library). */
  export let primary = false;
  /** The library's own Calibre trash is emptied by the cleanup (its language has the passes). */
  export let trash = true;
  /** The library's name, for the line under the title. */
  export let libraryName = '';
  /** The line under the panel's title (read by the panel). */
  export let subtitle = '';

  let folder: QuarantineStatus | null = null;
  let bin: TrashStatus | null = null;
  let folderCard: QuarantineCard | undefined;
  let binCard: TrashCard | undefined;
  let busy = false;

  $: subtitle = primary
    ? quarantineSubtitle(folder)
    : `Calibre’s own trash for ${libraryName || 'this library'}`;
  $: both = primary && trash;
  $: listable =
    (!!folder && folder.mode !== 'off' && !folder.listing) ||
    (!!bin && bin.mode !== 'off' && !bin.listing);
  $: disk = diskHint(diskLine((folder ?? bin)?.disk));

  async function again() {
    busy = true;
    try {
      await Promise.all([folderCard?.again(), binCard?.again()]);
    } finally {
      busy = false;
    }
  }
</script>

<div data-testid="cleanup-kept">
  {#if primary}
    <QuarantineCard {api} tools={false} bind:status={folder} bind:this={folderCard} />
  {/if}
  {#if trash}
    <TrashCard {api} second={primary} tools={false} bind:status={bin} bind:this={binCard} />
  {/if}
  {#if listable}
    <StepTool
      title={both ? 'List them again' : 'List it again'}
      what={both
        ? 'Reads both folders now instead of waiting for the daily listing.'
        : primary
          ? 'Reads the safety folder now instead of waiting for the daily listing.'
          : 'Reads the trash folder now instead of waiting for the daily listing.'}
    >
      <button
        class="c-btn c-btn-secondary c-btn-sm"
        disabled={busy}
        on:click={again}
        data-testid="kept-again">{both ? 'List them again' : 'List it again'}</button
      >
    </StepTool>
  {/if}
  {#if disk}<StepHint testid="kept-disk">{disk}</StepHint>{/if}
</div>
