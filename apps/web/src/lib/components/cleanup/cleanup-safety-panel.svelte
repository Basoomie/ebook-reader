<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One record of "Safety and history" on the Books page, in its own panel with the prototype's
   * title and the line under it (the prototype's `SAFE`): `checks` Safety checks, `changes`
   * Changes made, `kept` Removed books, kept for a while, `titles` Shortened titles, `once`
   * Finished one-time jobs. ("Daily runs" is cleanup-arrivals-runs.svelte.)
   */
  import { createEventDispatcher } from 'svelte';
  import type { CleanupApi, CleanupLibrarySummary, CleanupStatus } from '$lib/cleanup/cleanup-api';
  import Changes from './cleanup-safety-changes.svelte';
  import Checks from './cleanup-safety-checks.svelte';
  import Kept from './cleanup-safety-kept.svelte';
  import Placeholders from './cleanup-placeholders.svelte';
  import TitleFits from './cleanup-title-fits.svelte';
  import StepPanel from './step/step-panel.svelte';

  /** This library's client (CleanupApi.withLibrary). */
  export let api: CleanupApi;
  export let library: CleanupLibrarySummary;
  /** Every library of the cleanup (the names of the libraries books move to). */
  export let libraries: CleanupLibrarySummary[] = [];
  /** Which record: checks, changes, kept, titles or once. */
  export let record: string;
  /** The page's own status (the checks); without it the checks' panel asks for it itself. */
  export let status: CleanupStatus | null | undefined = undefined;

  /** The keys this panel draws. */
  export const RECORDS = ['checks', 'changes', 'kept', 'titles', 'once'];

  const TITLES: Record<string, string> = {
    checks: 'Safety checks',
    changes: 'Changes made',
    kept: 'Removed books, kept for a while',
    titles: 'Shortened titles',
    once: 'Finished one-time jobs'
  };

  const dispatch = createEventDispatcher<{ close: void; step: string }>();

  let subtitle = '';
  $: manga = libraries.find((l) => !l.primary && l.rules.passes);
  $: english = libraries.find((l) => /^en/i.test(l.language ?? ''));
  $: names = { manga: manga?.name ?? null, english: english?.name ?? null };
</script>

<StepPanel
  title={TITLES[record] ?? ''}
  {subtitle}
  testid="cleanup-panel"
  on:close={() => dispatch('close')}
>
  {#if record === 'checks'}
    <Checks {api} {status} bind:subtitle />
  {:else if record === 'changes'}
    <Changes
      {api}
      {names}
      arrivals={library.rules.arrivals}
      bind:subtitle
      on:step={(e) => dispatch('step', e.detail)}
    />
  {:else if record === 'kept'}
    <Kept
      {api}
      primary={library.primary}
      trash={library.rules.passes}
      libraryName={library.name}
      bind:subtitle
    />
  {:else if record === 'titles'}
    <TitleFits {api} bind:subtitle />
  {:else if record === 'once'}
    <Placeholders {api} part="placeholders" libraryId={library.id} bind:subtitle />
  {/if}
</StepPanel>
