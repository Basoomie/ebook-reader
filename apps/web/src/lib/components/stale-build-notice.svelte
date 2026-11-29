<script lang="ts">
  import type { StaleBuild } from '$lib/app-update/stale-build';

  /**
   * The same notice as "New version available.", for a page left open across a deploy.
   * Above the library header (z-40), below dialogs (z-50): it shows on every page.
   */
  export let staleBuild: StaleBuild;

  const { stale } = staleBuild;
  let reloading = false;

  function reload() {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  }
</script>

{#if $stale}
  <div
    class="c-reader-notice writing-horizontal-tb fixed inset-x-4 top-4 z-[45] mx-auto flex max-w-md items-center gap-2 p-2"
    role="status"
    data-testid="stale-build-notice"
  >
    <span class="grow px-1">The app was updated. Reload to continue.</span>
    <button
      class="c-btn c-btn-secondary c-btn-sm shrink-0 px-3"
      data-testid="stale-build-reload"
      disabled={reloading}
      on:click={reload}
    >
      Reload
    </button>
    <button
      class="c-btn c-btn-ghost c-btn-icon c-btn-sm"
      aria-label="Close"
      data-testid="stale-build-close"
      on:click={() => staleBuild.dismiss()}
    >
      ✕
    </button>
  </div>
{/if}
