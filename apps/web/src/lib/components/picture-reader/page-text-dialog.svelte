<script lang="ts">
  /**
   * "Text of this page" (docs/design/picture-reader.md 6): the bubbles of the page (or the two
   * pages) shown, in reading order, as plain text that can be selected, looked up and copied.
   * For touch screens and E-ink, where no pointer shows the text over the page.
   *
   * Package 7: a bubble that was read wrong is corrected here ("Correct"): the one place that
   * lists every bubble on every device. One bubble is edited at a time, in its own row.
   */
  import { createEventDispatcher, tick } from 'svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import {
    MAX_PAGE_TEXT_FIX,
    type FixResult,
    type PageTextBubble
  } from '$lib/picture-reader/page-text-fix';

  interface Page {
    n: number;
    bubbles: PageTextBubble[];
  }

  export let title = '';
  /** The pages shown, each with its bubbles in reading order. */
  export let pages: Page[] = [];
  /**
   * Saves the user's text for bubble `index` of page `n` (null: back to the reading) and gives
   * the pages as they are then. Absent: the bubbles cannot be corrected here.
   */
  export let fix:
    | ((
        n: number,
        index: number,
        typed: string | null
      ) => Promise<{ result: FixResult; pages: Page[] }>)
    | undefined = undefined;
  export let resolver: (arg0: undefined) => void;

  const dispatch = createEventDispatcher<{ close: void }>();
  const canCopy = typeof navigator !== 'undefined' && !!navigator.clipboard?.writeText;
  let copied = -1;

  /** The bubble being corrected: its page and number, what is typed, what it started as. */
  let editing: { n: number; index: number } | null = null;
  let typed = '';
  let started = '';
  let busy = false;
  let problem = '';
  let field: HTMLTextAreaElement | undefined;

  const PROBLEMS: Partial<Record<FixResult, string>> = {
    empty: 'Type the bubble’s text first.',
    long: `That is too long (${MAX_PAGE_TEXT_FIX.toLocaleString('en-US')} characters at most).`,
    failed: 'Could not save it. Try again.'
  };

  const textOf = (bubble: PageTextBubble) => bubble.lines.join('');
  const isEditing = (at: { n: number; index: number } | null, n: number, index: number): boolean =>
    !!at && at.n === n && at.index === index;

  async function copy(index: number) {
    try {
      await navigator.clipboard.writeText(pages[index].bubbles.map(textOf).join('\n'));
      copied = index;
    } catch {
      copied = -1;
    }
  }

  async function startEdit(n: number, index: number, bubble: PageTextBubble) {
    editing = { n, index };
    started = bubble.lines.filter((l) => l !== '').join('\n');
    typed = started;
    problem = '';
    await tick();
    field?.focus();
  }

  function stopEdit() {
    editing = null;
    typed = '';
    started = '';
    problem = '';
  }

  async function send(value: string | null) {
    if (!fix || !editing || busy) return;
    busy = true;
    problem = '';
    try {
      const answer = await fix(editing.n, editing.index, value);
      pages = answer.pages;
      const said = PROBLEMS[answer.result];
      if (said) problem = said;
      else stopEdit();
    } catch {
      problem = PROBLEMS.failed ?? '';
    } finally {
      busy = false;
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
  dirty={!!editing && typed !== started}
  on:close={close}
>
  {#each pages as page, index (page.n)}
    <ModalSection title="Page {page.n + 1}">
      {#if page.bubbles.length}
        <ol class="ptd-list" data-testid="page-text-bubbles">
          {#each page.bubbles as bubble, at}
            <li class="ptd-row" data-fixed={bubble.fixed ? '1' : '0'}>
              {#if isEditing(editing, page.n, at)}
                <form class="ptd-edit" on:submit|preventDefault={() => void send(typed)}>
                  <label class="c-modal-label" for="ptd-field">
                    The bubble’s text, one printed line per row
                  </label>
                  <textarea
                    id="ptd-field"
                    class="c-input w-full py-2.5 ptd-field"
                    lang="ja"
                    rows={Math.max(2, bubble.lines.length)}
                    data-testid="page-text-field"
                    bind:this={field}
                    bind:value={typed}
                    disabled={busy}
                  />
                  {#if bubble.fixed}
                    <p class="ptd-note" data-testid="page-text-reading">
                      Read from the page as: <span lang="ja">{bubble.reading.join('')}</span>
                    </p>
                  {/if}
                  {#if problem}
                    <p class="c-modal-error" role="alert" data-testid="page-text-problem">
                      <span aria-hidden="true">⚠</span>{problem}
                    </p>
                  {/if}
                  <div class="ptd-actions">
                    <button
                      type="submit"
                      class="c-btn c-btn-primary"
                      data-testid="page-text-save"
                      disabled={busy}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      class="c-btn c-btn-ghost"
                      data-testid="page-text-cancel"
                      disabled={busy}
                      on:click={stopEdit}
                    >
                      Cancel
                    </button>
                    {#if bubble.fixed}
                      <button
                        type="button"
                        class="c-btn c-btn-secondary ptd-back"
                        data-testid="page-text-back"
                        disabled={busy}
                        on:click={() => void send(null)}
                      >
                        Back to what was read
                      </button>
                    {/if}
                  </div>
                </form>
              {:else}
                <span class="ptd-bubble" lang="ja" data-n={page.n}>{textOf(bubble)}</span>
                {#if bubble.fixed}
                  <span class="c-chip c-chip-sm ptd-mark" data-testid="page-text-fixed"
                    >Corrected</span
                  >
                {/if}
                {#if fix}
                  <button
                    type="button"
                    class="c-btn c-btn-ghost ptd-correct"
                    data-testid="page-text-correct"
                    disabled={busy || (!!editing && typed !== started)}
                    on:click={() => void startEdit(page.n, at, bubble)}
                  >
                    {bubble.fixed ? 'Change' : 'Correct'}
                  </button>
                {/if}
              {/if}
            </li>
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
  }

  .ptd-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.35rem 0.6rem;
    border-radius: 10px;
    background: color-mix(in srgb, currentColor 7%, transparent);
  }

  .ptd-bubble {
    flex: 1 1 auto;
    min-width: 0;
    font-size: 1.15rem;
    line-height: 1.6;
    overflow-wrap: anywhere;
    -webkit-user-select: text;
    user-select: text;
  }

  .ptd-mark,
  .ptd-correct {
    flex: 0 0 auto;
  }

  .ptd-mark {
    align-self: center;
    margin: 0;
  }

  .ptd-edit {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    gap: 0.5rem;
    min-width: 0;
    padding: 0.25rem 0;
  }

  .ptd-note {
    font-size: 0.875rem;
    opacity: 0.75;
  }

  .ptd-note span {
    font-size: 1rem;
    -webkit-user-select: text;
    user-select: text;
  }

  .ptd-field {
    font-size: 1.15rem;
    line-height: 1.6;
  }

  .ptd-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .ptd-back {
    margin-left: auto;
  }
</style>
