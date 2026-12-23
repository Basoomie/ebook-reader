<script lang="ts" context="module">
  export type CollectionBookAction = 'top' | 'earlier' | 'later' | 'bottom' | 'remove';
</script>

<script lang="ts">
  /**
   * A book's menu while reordering a collection (WP8b; one-step moves 2026-12-22): a list of actions, Remove last in red;
   * ✕, Esc or a click outside cancel (modal.svelte).
   */
  import Modal from '$lib/components/modal/modal.svelte';
  import { createEventDispatcher } from 'svelte';

  export let title: string;
  /** Its place in the collection, from 1, and how many books there are. */
  export let place: number;
  export let total: number;
  export let resolver: (action: CollectionBookAction | undefined) => void;

  const dispatch = createEventDispatcher<{ close: void }>();
  let done = false;

  function answer(action: CollectionBookAction | undefined) {
    if (done) return;
    done = true;
    resolver(action);
    dispatch('close');
  }
</script>

<Modal
  {title}
  subtitle="{place} of {total} in this collection"
  size="sm"
  testid="collection-book-actions-dialog"
  on:close={() => answer(undefined)}
>
  <div class="c-modal-actions">
    <button
      type="button"
      class="c-modal-action"
      disabled={place <= 1}
      data-testid="book-move-top"
      on:click={() => answer('top')}
    >
      <span class="c-modal-action-text">
        <span class="c-modal-action-label">Move to top</span>
      </span>
    </button>
    <button
      type="button"
      class="c-modal-action"
      disabled={place <= 1}
      data-testid="book-move-earlier"
      on:click={() => answer('earlier')}
    >
      <span class="c-modal-action-text">
        <span class="c-modal-action-label">Move earlier</span>
      </span>
    </button>
    <button
      type="button"
      class="c-modal-action"
      disabled={place >= total}
      data-testid="book-move-later"
      on:click={() => answer('later')}
    >
      <span class="c-modal-action-text">
        <span class="c-modal-action-label">Move later</span>
      </span>
    </button>
    <button
      type="button"
      class="c-modal-action"
      disabled={place >= total}
      data-testid="book-move-bottom"
      on:click={() => answer('bottom')}
    >
      <span class="c-modal-action-text">
        <span class="c-modal-action-label">Move to bottom</span>
      </span>
    </button>
    <button
      type="button"
      class="c-modal-action is-danger"
      data-testid="book-remove"
      on:click={() => answer('remove')}
    >
      <span class="c-modal-action-text">
        <span class="c-modal-action-label">Remove from collection</span>
        <span class="c-modal-action-hint">The book stays in your library.</span>
      </span>
    </button>
  </div>
</Modal>
