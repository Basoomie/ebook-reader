<script lang="ts" context="module">
  export type CollectionAction =
    | 'rename'
    | 'search'
    | 'add-top'
    | 'add-bottom'
    | 'delete'
    | 'pin'
    | 'unpin'
    | 'blur'
    | 'unblur';
</script>

<script lang="ts">
  /**
   * The "⋯" of a collection (WP8b): rename, change the search, delete; and (WP7b) pin
   * to or unpin from Home, and (2026-11-21) blur its covers everywhere. A built-in list has
   * only the pin and blur actions. A list of actions,
   * Delete last in red; ✕, Esc or a click outside cancel (modal.svelte).
   */
  import Modal from '$lib/components/modal/modal.svelte';
  import type { AddTo, CollectionType } from '$lib/collections/collections';
  import { createEventDispatcher } from 'svelte';

  export let name: string;
  export let type: CollectionType | 'builtin';
  /** Whether it is on this device's Home (null: no pin action). */
  export let pinned: boolean | null = null;
  /** Whether its covers are blurred by a rule (null: no blur action). */
  export let blurred: boolean | null = null;
  /** Where added books land (null: not a manual collection). */
  export let addTo: AddTo | null = null;
  export let resolver: (action: CollectionAction | undefined) => void;

  const dispatch = createEventDispatcher<{ close: void }>();
  let done = false;

  function answer(action: CollectionAction | undefined) {
    if (done) return;
    done = true;
    resolver(action);
    dispatch('close');
  }
</script>

<Modal
  title={name}
  subtitle="Collection"
  size="sm"
  testid="collection-actions-dialog"
  on:close={() => answer(undefined)}
>
  <div class="c-modal-actions">
    {#if pinned !== null}
      <button
        type="button"
        class="c-modal-action"
        data-testid="collection-pin"
        on:click={() => answer(pinned ? 'unpin' : 'pin')}
      >
        <span class="c-modal-action-text">
          <span class="c-modal-action-label">{pinned ? 'Unpin from Home' : 'Pin to Home'}</span>
          <span class="c-modal-action-hint">
            {pinned
              ? 'Its row leaves Home on this device.'
              : 'Shows it as a row on Home on this device.'}
          </span>
        </span>
      </button>
    {/if}
    {#if blurred !== null}
      <button
        type="button"
        class="c-modal-action"
        data-testid="collection-blur"
        on:click={() => answer(blurred ? 'unblur' : 'blur')}
      >
        <span class="c-modal-action-text">
          <span class="c-modal-action-label"
            >{blurred ? 'Stop blurring its covers' : 'Blur its covers'}</span
          >
          <span class="c-modal-action-hint">
            {blurred
              ? 'Its books show their covers again, unless another rule blurs them.'
              : 'Blurs the covers of its books everywhere. A book’s own setting still wins.'}
          </span>
        </span>
      </button>
    {/if}
    {#if addTo !== null}
      <button
        type="button"
        class="c-modal-action"
        data-testid="collection-add-to"
        on:click={() => answer(addTo === 'top' ? 'add-bottom' : 'add-top')}
      >
        <span class="c-modal-action-text">
          <span class="c-modal-action-label"
            >{addTo === 'top' ? 'Add new books to the bottom' : 'Add new books to the top'}</span
          >
          <span class="c-modal-action-hint">
            {addTo === 'top'
              ? 'Now they go to the top. Books already here stay in place.'
              : 'Now they go to the bottom. Books already here stay in place.'}
          </span>
        </span>
      </button>
    {/if}
    {#if type !== 'builtin'}
      <button
        type="button"
        class="c-modal-action"
        data-testid="collection-rename"
        on:click={() => answer('rename')}
      >
        <span class="c-modal-action-text">
          <span class="c-modal-action-label">Rename</span>
        </span>
      </button>
    {/if}
    {#if type === 'smart'}
      <button
        type="button"
        class="c-modal-action"
        data-testid="collection-edit-search"
        on:click={() => answer('search')}
      >
        <span class="c-modal-action-text">
          <span class="c-modal-action-label">Change the search</span>
          <span class="c-modal-action-hint">Which books it holds.</span>
        </span>
      </button>
    {/if}
    {#if type !== 'builtin'}
      <button
        type="button"
        class="c-modal-action is-danger"
        data-testid="collection-delete"
        on:click={() => answer('delete')}
      >
        <span class="c-modal-action-text">
          <span class="c-modal-action-label">Delete…</span>
          <span class="c-modal-action-hint">The books stay in your library.</span>
        </span>
      </button>
    {/if}
  </div>
</Modal>
