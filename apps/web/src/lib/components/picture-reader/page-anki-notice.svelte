<script lang="ts">
  /**
   * What "Enrich last Anki card" did in the picture reader, or why it couldn't: the text
   * reader's banner (routes/b/text-reader.svelte), with "Frame the picture" when the page's
   * picture was written.
   */
  import { createEventDispatcher } from 'svelte';
  import { dismissOnOutsideTap } from '$lib/anki/outside-tap';
  import type { ReaderEnrichOutcome } from '$lib/anki/reader-enrich';

  export let message = '';
  export let rows: ReaderEnrichOutcome[] = [];
  export let setup = false;
  export let canFrame = false;
  export let busy = false;

  const dispatch = createEventDispatcher<{ close: void; setup: void; frame: void }>();
</script>

<div
  class="c-reader-notice writing-horizontal-tb fixed inset-x-4 top-4 z-20 mx-auto max-w-md p-2"
  role="status"
  data-testid="anki-notice"
  use:dismissOnOutsideTap={() => dispatch('close')}
>
  <div class="flex items-start gap-2">
    {#if rows.length}
      <div class="min-w-0 grow px-1" data-testid="anki-notice-text">
        {#each rows as o}
          <div class="anki-card">
            {#if o.title}<p class="font-bold">{o.title}</p>{/if}
            {#if o.lines?.length}
              <ul>
                {#each o.lines as line}
                  <li class="anki-row anki-{line.kind}">
                    <span class="anki-label">{line.label}</span>
                    <span class="anki-text">{line.text}</span>
                  </li>
                {/each}
              </ul>
            {:else}
              <p>{o.message}</p>
            {/if}
          </div>
        {/each}
      </div>
    {:else}
      <span class="min-w-0 grow px-1 py-2" data-testid="anki-notice-text">{message}</span>
    {/if}
    <button
      class="c-btn c-btn-ghost c-btn-icon c-btn-sm shrink-0"
      aria-label="Close"
      data-testid="anki-notice-close"
      on:click={() => dispatch('close')}
    >
      ✕
    </button>
  </div>
  <!-- The actions on a row of their own: beside the text they squeezed it to one letter a
       line on a phone. -->
  {#if canFrame || setup}
    <div class="mt-1 flex flex-wrap justify-end gap-2">
      {#if canFrame}
        <button
          class="c-btn c-btn-secondary px-3"
          data-testid="anki-notice-frame"
          disabled={busy}
          on:click={() => dispatch('frame')}
        >
          Frame the picture
        </button>
      {/if}
      {#if setup}
        <button
          class="c-btn c-btn-secondary px-3"
          data-testid="anki-notice-setup"
          on:click={() => dispatch('setup')}
        >
          Set up fields
        </button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .anki-card + .anki-card {
    margin-top: 0.5rem;
  }
  .anki-row {
    display: flex;
    gap: 0.75rem;
    padding: 0.375rem 0;
    line-height: 1.35;
  }
  .anki-row + .anki-row {
    border-top: 1px solid var(--c-line);
  }
  .anki-label {
    flex: none;
    width: 5.25rem;
    font-weight: 600;
  }
  .anki-card > p {
    padding-bottom: 0.25rem;
  }
  .anki-text {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .anki-added .anki-label,
  .anki-replaced .anki-label {
    color: var(--c-label);
  }
  .anki-kept .anki-label,
  .anki-info .anki-label,
  .anki-waiting .anki-label {
    color: var(--c-muted);
  }
  .anki-skipped .anki-label {
    color: var(--c-danger);
  }
</style>
