<script context="module" lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /** What a panel gives the panels opened from it. */
  export interface PanelContext {
    /** Closes this panel and every panel under it (✕, Esc, a click outside). */
    closeAll: () => void;
  }
  export const PANEL = 'cleanup-step-panel';
</script>

<script lang="ts">
  /**
   * The side panel everything on the cleanup page opens in (the prototype's drawer): the app's
   * modal frame along the right edge, 780 px on a computer and a sheet on a phone, with a title,
   * a subtitle that may wrap, and ✕. A panel opened from a panel covers it and gets ‹ back:
   * back returns to the panel under it, while ✕, Esc and a click outside close them all.
   */
  import { createEventDispatcher, getContext, setContext } from 'svelte';
  import { writable } from 'svelte/store';
  import Modal from '$lib/components/modal/modal.svelte';
  import { portal } from './portal';
  import { RUN_SLOT, type RunSlot } from './step-run.svelte';

  export let title: string;
  export let subtitle = '';
  export let testid: string | undefined = undefined;

  const parent = getContext<PanelContext | undefined>(PANEL);
  const dispatch = createEventDispatcher<{ close: void }>();

  function back() {
    dispatch('close');
  }
  function closeAll() {
    dispatch('close');
    parent?.closeAll();
  }
  setContext<PanelContext>(PANEL, { closeAll });
  // This panel's own place for "In this run": a panel opened from it has its own, empty one.
  setContext<RunSlot>(RUN_SLOT, writable(null));
</script>

<div use:portal class:sp-nested={!!parent}>
  <Modal
    {subtitle}
    size="xl"
    placement="side"
    panelClass="sp-panel{parent ? ' sp-has-back' : ''}"
    {testid}
    on:close={closeAll}
  >
    <svelte:fragment slot="title">
      {#if parent}
        <button
          type="button"
          class="sp-back"
          aria-label="Back"
          data-testid={testid ? `${testid}-back` : 'panel-back'}
          on:click={back}>‹</button
        >
      {/if}
      {title}
    </svelte:fragment>
    <div class="sp-body"><slot /></div>
  </Modal>
</div>

<style>
  :global(.c-modal.sp-panel) {
    background-color: var(--c-bg);
  }
  @media (min-width: 640px) {
    :global(.c-modal-side.sp-panel) {
      max-width: min(780px, 100%);
    }
  }
  /* A phone's sheet is as tall as what it holds: with a search box it stays at its full height,
     or the box would jump down the screen when a search leaves few rows. */
  @media (max-width: 639.98px) {
    :global(.c-modal.sp-panel:has(.sf)) {
      height: 100vh;
    }
  }
  :global(.sp-panel .c-modal-head) {
    align-items: center;
    padding: 16px 12px 16px 20px;
    border-bottom: var(--c-border-width) solid var(--c-line);
  }
  :global(.sp-panel .c-modal-titles) {
    padding-top: 0;
  }
  :global(.sp-panel .c-modal-title) {
    font-family: 'Shippori Mincho', serif;
    font-size: 22px;
    font-weight: 700;
    line-height: 1.15;
  }
  :global(.sp-panel .c-modal-sub) {
    margin-top: 4px;
    overflow: visible;
    white-space: normal;
    text-overflow: clip;
  }
  :global(.sp-panel .c-modal-body) {
    padding: 18px 20px 40px;
  }
  :global(.sp-has-back .c-modal-head) {
    padding-left: 64px;
  }
  /* The panel under this one stays where it is: one shade over the page, not two. */
  :global(.sp-nested .c-modal-backdrop) {
    background-color: transparent !important;
  }
  :global(.sp-nested .c-modal) {
    animation: none;
  }
  .sp-back {
    position: absolute;
    top: 14px;
    left: 12px;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 10px;
    color: var(--c-muted);
    font-family: inherit;
    font-size: 22px;
    font-weight: 400;
    line-height: 1;
  }
  .sp-back:hover {
    background: var(--c-soft-bg);
  }
  .sp-back:focus-visible {
    outline: 2px solid var(--c-link);
    outline-offset: -2px;
  }
  .sp-body {
    font-size: 15px;
  }
</style>
