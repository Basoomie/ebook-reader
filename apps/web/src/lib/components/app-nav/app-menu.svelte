<script lang="ts">
  import { faBars, faBug, faCog, faRankingStar } from '@fortawesome/free-solid-svg-icons';
  import Fa from 'svelte-fa';
  import { pagePath } from '$lib/data/env';
  import { openBugReport } from './app-nav';
  import { onMount } from 'svelte';
  import { refreshSetupBadge, setupNotReady$ } from '$lib/setup/setup-store';

  /** Where the panel opens: below the button (header) or above it (bottom bar). */
  export let placement: 'below' | 'above' = 'below';
  /** Classes of the Menu button (the header and the bottom bar style it differently). */
  export let buttonClass = '';
  /** WP19b: a one-character mark instead of the icon (the phone bar). */
  export let glyph = '';

  let open = false;
  let root: HTMLElement;

  // Settings › Setup's count of features you switched on that aren't ready (no badge at 0).
  onMount(() => void refreshSetupBadge());

  function onWindowPointerDown(ev: PointerEvent) {
    if (open && root && !root.contains(ev.target as Node)) open = false;
  }

  function onWindowKeydown(ev: KeyboardEvent) {
    if (open && ev.key === 'Escape') open = false;
  }

  function bugReport() {
    open = false;
    openBugReport();
  }

  const item =
    'c-btn c-btn-ghost w-full justify-start gap-3 rounded-none border-0 px-4 text-left font-medium';
</script>

<svelte:window on:pointerdown={onWindowPointerDown} on:keydown={onWindowKeydown} />

<!-- 48 px items; E-ink plain (no transitions, black frame). -->
<div class="relative h-full" bind:this={root}>
  <button
    type="button"
    class={buttonClass}
    aria-haspopup="menu"
    aria-expanded={open}
    data-testid="app-menu-button"
    on:click={() => {
      open = !open;
      // Read again when the menu opens (at most every few minutes).
      if (open) void refreshSetupBadge();
    }}
  >
    {#if glyph}
      <span class="c-bar-mark" aria-hidden="true" />
      <span class="font-mincho text-base font-bold leading-none" aria-hidden="true">{glyph}</span>
      <span>Menu</span>
    {:else}
      <Fa icon={faBars} />
      <span class="hidden md:inline">Menu</span>
    {/if}
    {#if $setupNotReady$}
      <span class="c-nav-dot" aria-hidden="true" data-testid="app-menu-setup-dot" />
      <span class="sr-only">({$setupNotReady$} not ready in Settings › Setup)</span>
    {/if}
  </button>
  {#if open}
    <div
      class="c-panel absolute right-0 z-30 w-52 rounded py-1 {placement === 'above'
        ? 'bottom-full mb-1'
        : 'top-full mt-1'}"
      role="menu"
      data-testid="app-menu"
    >
      <a
        class={item}
        role="menuitem"
        href="{pagePath}/tier-lists"
        data-testid="app-menu-tier-lists"
        on:click={() => (open = false)}
      >
        <Fa icon={faRankingStar} />
        Tier lists
      </a>
      <a
        class={item}
        role="menuitem"
        href="{pagePath}/settings"
        data-testid="app-menu-settings"
        on:click={() => (open = false)}
      >
        <Fa icon={faCog} />
        Settings
        {#if $setupNotReady$}
          <span
            class="c-nav-badge ml-auto"
            data-testid="app-menu-setup-badge"
            title="{$setupNotReady$} not ready in Settings › Setup">{$setupNotReady$}</span
          >
        {/if}
      </a>
      <button type="button" class={item} role="menuitem" on:click={bugReport}>
        <Fa icon={faBug} />
        Bug report
      </button>
    </div>
  {/if}
</div>
