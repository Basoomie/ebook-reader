<script lang="ts">
  /**
   * "Text of this page" (docs/design/picture-reader.md 6): the bubbles of the page (or the two
   * pages) shown, in reading order, as plain text that can be selected, looked up and copied.
   * For touch screens and E-ink, where no pointer shows the text over the page.
   */
  import { createEventDispatcher } from 'svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import Modal from '$lib/components/modal/modal.svelte';

  export let title = '';
  /** The pages shown, each with its bubbles in reading order. */
  export let pages: { n: number; bubbles: string[] }[] = [];
  export let resolver: (arg0: undefined) => void;

  const dispatch = createEventDispatcher<{ close: void }>();
  const canCopy = typeof navigator !== 'undefined' && !!navigator.clipboard?.writeText;
  let copied = -1;

  async function copy(index: number) {
    try {
      await navigator.clipboard.writeText(pages[index].bubbles.join('\n'));
      copied = index;
    } catch {
      copied = -1;
    }
  }

  function close() {
    resolver(undefined);
    dispatch('close');
  }
</script>

<Modal
  title="Text of this page"
  subtitle={title}
  size="md"
  testid="page-text-dialog"
  on:close={close}
>
  {#each pages as page, index (page.n)}
    <ModalSection title="Page {page.n + 1}">
      {#if page.bubbles.length}
        <ol class="ptd-list" lang="ja" data-testid="page-text-bubbles">
          {#each page.bubbles as bubble}
            <li class="ptd-bubble" data-n={page.n}>{bubble}</li>
          {/each}
        </ol>
        {#if canCopy}
          <button
            type="button"
            class="c-btn c-btn-secondary mt-3"
            data-testid="page-text-copy"
            on:click={() => void copy(index)}
          >
            {copied === index ? 'Copied' : 'Copy this page’s text'}
          </button>
        {/if}
      {:else}
        <p class="text-sm opacity-70" data-testid="page-text-none">No text on this page.</p>
      {/if}
    </ModalSection>
  {/each}
</Modal>

<style>
  .ptd-list {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 1.15rem;
    line-height: 1.6;
    -webkit-user-select: text;
    user-select: text;
  }

  .ptd-list li {
    padding: 0.35rem 0.6rem;
    border-radius: 10px;
    background: color-mix(in srgb, currentColor 7%, transparent);
  }
</style>
