<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * "Safety checks" (the prototype's `SAFE.checks`): every check that must pass before a batch
   * of changes is written, one row each: ✓ or ✗, its name, and its note. What is known of the
   * helper that writes to Calibre is the note of its own check.
   */
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi, CleanupStatus } from '$lib/cleanup/cleanup-api';
  import { checkRows, checksSubtitle } from '$lib/cleanup/safety-text';
  import StepHint from './step/step-hint.svelte';

  export let api: CleanupApi;
  /** The page's own status when it has one; without it the panel asks for it itself. */
  export let status: CleanupStatus | null | undefined = undefined;
  /** The line under the panel's title (read by the panel). */
  export let subtitle = '';

  const POLL_MS = 5000;
  let own: CleanupStatus | null = null;
  let error = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;

  async function refresh() {
    clearTimeout(timer);
    try {
      own = await api.status();
      error = '';
    } catch (err) {
      error = (err as Error).message;
    }
    if (!destroyed)
      timer = setTimeout(
        () => void refresh(),
        document.visibilityState === 'hidden' ? POLL_MS * 6 : POLL_MS
      );
  }

  onMount(() => {
    if (status === undefined) void refresh();
  });
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  $: shown = status ?? own;
  $: rows = shown ? checkRows(shown.checks, shown.sidecar) : [];
  $: subtitle = shown ? checksSubtitle(shown.checks) : '';
</script>

<div data-testid="cleanup-checks">
  <StepHint>
    Nothing is changed in Calibre until every check passes. Checks marked optional only switch off
    the one thing they protect.
  </StepHint>
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if shown}
    {#each rows as r (r.key)}
      <div class="ck" data-testid="cleanup-check-{r.key}">
        <b class="ck-m is-{r.tone}" aria-label={r.ok ? 'passes' : 'fails'}>{r.mark}</b>
        <span>
          <b>{r.name}</b>
          {#if r.detail}<small>{r.detail}</small>{/if}
        </span>
      </div>
    {/each}
  {:else if !error}
    <p class="ck-wait">Loading…</p>
  {/if}
</div>

<style>
  .ck {
    display: flex;
    gap: 12px;
    align-items: flex-start;
    margin-bottom: 8px;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 10px 12px;
    background: var(--c-raised);
  }
  .ck-m {
    flex: none;
    width: 18px;
    font-size: 16px;
  }
  .ck-m.is-ok {
    color: var(--c-ok);
  }
  .ck-m.is-bad {
    color: var(--c-danger);
  }
  .ck-m.is-warn {
    color: var(--c-warn);
  }
  .ck > span {
    min-width: 0;
  }
  .ck > span > b {
    display: block;
    font-size: 14px;
  }
  small {
    display: block;
    margin-top: 3px;
    color: var(--c-muted);
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  .ck-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
</style>
