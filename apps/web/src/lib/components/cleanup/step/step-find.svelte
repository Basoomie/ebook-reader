<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * A list's search box (the prototype's `.findbar`): one line above the rows, with what the
   * search found and ✕ inside it at the right, so nothing below it moves. It only takes the
   * text; the list searches (step-list-view, or a list that draws its own rows). The first Esc
   * empties the box; the next one closes the panel.
   */
  import { createEventDispatcher } from 'svelte';
  import { FIND_BY, type FindBy } from '$lib/cleanup/list-find';

  export let by: FindBy = 'books';
  export let text = '';
  /** "Searching…", "12 found" or "none found"; empty while nothing is searched for. */
  export let found = '';
  export let testid = 'list-find';

  const dispatch = createEventDispatcher<{ find: string }>();
  let input: HTMLInputElement;

  $: label = `Search by ${FIND_BY[by]}`;

  function clear() {
    text = '';
    dispatch('find', '');
    input.focus();
  }

  function onKeydown(ev: KeyboardEvent) {
    if (ev.key !== 'Escape' || text === '') return;
    ev.preventDefault();
    ev.stopPropagation();
    clear();
  }
</script>

<div class="sf" class:has={text !== ''} data-own-escape={text === '' ? undefined : ''}>
  <input
    bind:this={input}
    type="search"
    enterkeyhint="search"
    autocomplete="off"
    spellcheck="false"
    placeholder={label}
    aria-label={label}
    bind:value={text}
    on:input={() => dispatch('find', text)}
    on:keydown={onKeydown}
    data-testid={testid}
  />
  <span class="sf-n" role="status">{found}</span>
  {#if text !== ''}
    <button type="button" aria-label="Clear the search" on:click={clear}>✕</button>
  {/if}
</div>

<style>
  .sf {
    position: relative;
    margin-bottom: 10px;
  }
  input {
    border: var(--c-border-width) solid var(--c-line-strong);
    border-radius: 10px;
    padding: 9px 12px;
    width: 100%;
    min-height: 44px;
    background: var(--c-raised);
    color: var(--c-ink);
    font-size: 16px;
  }
  input::placeholder {
    color: var(--c-muted);
    opacity: 1;
  }
  input::-webkit-search-cancel-button {
    display: none;
  }
  .has input {
    padding-right: 138px;
  }
  .sf-n {
    position: absolute;
    top: 0;
    right: 46px;
    bottom: 0;
    display: flex;
    align-items: center;
    color: var(--c-muted);
    font-size: 13px;
    pointer-events: none;
  }
  button {
    position: absolute;
    top: 0;
    right: 0;
    width: 44px;
    height: 44px;
    border-radius: 10px;
    color: var(--c-muted);
    font-size: 15px;
  }
  button:hover {
    color: var(--c-ink);
  }
  input:focus-visible,
  button:focus-visible {
    outline: 2px solid var(--c-label);
    outline-offset: 2px;
  }
  button:focus-visible {
    outline-offset: -2px;
  }
</style>
