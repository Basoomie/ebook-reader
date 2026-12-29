<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The row "Look for tags in my books" (Library cleanup › Settings › Libraries and your tags):
   * its button opens the window; while a look runs on the server, "Where it stands" is under it
   * with Stop. What it wrote is in Safety and history › "Changes made".
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi, TagLookStatus } from '$lib/cleanup/cleanup-api';
  import { lookBar, lookEnd, lookWait, lookWorking } from '$lib/cleanup/tag-look-text';
  import { dialogManager } from '$lib/data/dialog-manager';
  import CleanupStepWork from './cleanup-step-work.svelte';
  import Row from './settings/setting-row.svelte';
  import TagLookDialog from './tag-look-dialog.svelte';

  export let api: CleanupApi;

  let status: TagLookStatus | null = null;
  let error = '';
  let busy = false;
  let gone = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function take(next: TagLookStatus) {
    status = next;
    clearTimeout(timer);
    if (!gone && lookWorking(next.job)) timer = setTimeout(load, 3000);
  }
  async function load() {
    try {
      const next = await api.tagLooks();
      if (gone) return;
      error = '';
      take(next);
    } catch (err) {
      if (gone) return;
      error = (err as Error).message;
      clearTimeout(timer);
      if (lookWorking(status?.job)) timer = setTimeout(load, 10_000);
    }
  }
  onMount(load);
  onDestroy(() => {
    gone = true;
    clearTimeout(timer);
  });

  async function open() {
    if (busy) return;
    busy = true;
    try {
      // The tags, the libraries and the AI as they are now.
      const now = await api.tagLooks();
      take(now);
      error = '';
      if (lookWorking(now.job)) return;
      const started = await dialogManager.open<TagLookStatus | undefined>(TagLookDialog, {
        api,
        status: now
      });
      if (started) take(started);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  async function stop() {
    if (busy) return;
    busy = true;
    try {
      take(await api.stopTagLook());
      error = '';
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  $: job = status?.job ?? null;
  $: working = lookWorking(job);
  $: noTags = status !== null && status.tags.length === 0;
  $: end = lookEnd(job);
</script>

<Row
  label="Look for tags in my books"
  help={noTags
    ? 'You have added no tags yet. Add one in Settings › Library › Editing.'
    : 'Shows the price before anything is paid.'}
  several
  testid="tag-looks"
>
  <button
    type="button"
    class="c-btn c-btn-secondary c-btn-sm"
    disabled={busy || working || !status || noTags}
    data-testid="tag-looks-open"
    on:click={open}>Look for tags…</button
  >
</Row>
{#if error}<p class="c-notice" role="alert">{error}</p>{/if}
{#if status && job && working}
  <div class="px-4 pb-4">
    <CleanupStepWork bars={[lookBar(job)]} text={lookWait(status)} testid="tag-looks-work">
      <button
        type="button"
        class="c-btn c-btn-secondary c-btn-sm"
        disabled={busy || job.state === 'stopping'}
        data-testid="tag-looks-stop"
        on:click={stop}>{job.state === 'stopping' ? 'Stopping…' : 'Stop'}</button
      >
    </CleanupStepWork>
  </div>
{:else if end}
  <p class="px-4 pb-3 text-sm text-c-muted" data-testid="tag-looks-end">{end}</p>
{/if}
