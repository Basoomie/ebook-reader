<script lang="ts">
  import type { EditionPart } from '$lib/editions/editions';

  /** "日本語 | English | Manga" (2026-12-08): small, muted, the current edition underlined. */
  export let parts: EditionPart[];
  export let place: 'back' | 'cover' = 'back';
  export let missing: { label: string; title: string }[] = [];

  let open = '';

  function closeOutside(node: HTMLElement) {
    const onDown = (e: PointerEvent) => {
      if (open && !node.contains(e.target as Node)) open = '';
    };
    const onKey = (e: KeyboardEvent) => {
      if (open && e.key === 'Escape') {
        e.stopPropagation();
        open = '';
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    return {
      destroy() {
        document.removeEventListener('pointerdown', onDown);
        document.removeEventListener('keydown', onKey, true);
      }
    };
  }
</script>

{#if parts.length}
  <nav
    class="c-edswitch"
    class:c-edswitch-cover={place === 'cover'}
    aria-label="Editions"
    data-testid="edition-switch"
    use:closeOutside
  >
    {#each parts as part, i (part.key)}
      {#if i > 0}<span class="c-edsep" aria-hidden="true">|</span>{/if}
      {#if part.current}
        <span class="c-edcur" aria-current="page" data-testid="edition-{part.key}"
          >{part.label}</span
        >
      {:else if part.targets.length === 1}
        <a
          class="c-edlink"
          href={part.targets[0].href}
          title={part.targets[0].label}
          data-testid="edition-{part.key}">{part.label}</a
        >
      {:else}
        <span class="c-edmenu">
          <button
            class="c-edlink"
            aria-expanded={open === part.key}
            data-testid="edition-{part.key}"
            on:click={() => (open = open === part.key ? '' : part.key)}>{part.label}</button
          >
          {#if open === part.key}
            <ul class="c-edlist" data-testid="edition-{part.key}-list">
              {#each part.targets as t (t.href)}
                <li><a class="c-link" href={t.href}>{t.label}</a></li>
              {/each}
            </ul>
          {/if}
        </span>
      {/if}
    {/each}
  </nav>
{/if}
{#if missing.length}
  <p class="c-edmissing" data-testid="edition-missing">
    {#each missing as m, i}{i ? ' · ' : ''}Also in {m.label}: {m.title} (not in the library){/each}
  </p>
{/if}

<style>
  .c-edswitch {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.4rem;
    font-size: 0.8125rem;
    color: var(--c-muted);
  }
  .c-edswitch-cover {
    display: flex;
    justify-content: center;
    margin-top: 0.5rem;
  }
  .c-edsep {
    opacity: 0.5;
  }
  .c-edcur {
    font-weight: 600;
    color: var(--c-ink);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .c-edlink {
    color: inherit;
    padding: 0.35rem 0.1rem;
  }
  .c-edlink:hover {
    text-decoration: underline;
  }
  .c-edmenu {
    position: relative;
  }
  .c-edlist {
    position: absolute;
    right: 0;
    z-index: 20;
    min-width: 14rem;
    margin-top: 0.25rem;
    padding: 0.4rem 0.75rem;
    border-radius: 10px;
    background: var(--c-raised);
    box-shadow: var(--c-pop-shadow);
    font-size: 0.875rem;
  }
  .c-edlist li {
    padding: 0.35rem 0;
  }
  .c-edmissing {
    font-size: 0.8125rem;
    color: var(--c-muted);
    margin-top: 0.25rem;
  }
</style>
