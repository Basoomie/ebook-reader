<script lang="ts">
  /**
   * Jump to a page: a page number from 1 to the book's last page. Enter or "Go" jumps;
   * ✕, Esc or a click outside resolve `undefined` (dialogManager.open).
   */
  import Modal from '$lib/components/modal/modal.svelte';
  import { createEventDispatcher } from 'svelte';

  export let pageCount = 1;
  /** The page shown now (from 1). */
  export let current = 1;
  export let resolver: (arg0: number | undefined) => void;

  let target = current;
  let error = '';

  const dispatch = createEventDispatcher<{ close: void }>();
  const id = `page-${Math.random().toString(36).slice(2, 10)}`;

  function go() {
    if (
      typeof target !== 'number' ||
      !Number.isInteger(target) ||
      target < 1 ||
      target > pageCount
    ) {
      error = `Enter a page from 1 to ${pageCount.toLocaleString()}.`;
      return;
    }
    resolver(target);
    dispatch('close');
  }

  function cancel() {
    resolver(undefined);
    dispatch('close');
  }
</script>

<Modal
  title="Jump to page"
  size="sm"
  testid="page-jump-dialog"
  initialFocus="input"
  on:close={cancel}
>
  <form class="c-modal-field pt-3" on:submit|preventDefault={go}>
    <label class="c-modal-label" for={id}>Page (1–{pageCount.toLocaleString()})</label>
    <input
      {id}
      class="c-input w-full"
      type="number"
      inputmode="numeric"
      min="1"
      max={pageCount}
      bind:value={target}
    />
    {#if error}
      <p class="c-modal-error" role="alert"><span aria-hidden="true">⚠</span>{error}</p>
    {/if}
  </form>
  <svelte:fragment slot="footer">
    <button type="button" class="c-btn c-btn-primary" on:click={go}>Go</button>
  </svelte:fragment>
</Modal>
