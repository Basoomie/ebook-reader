<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Settings > Audiobooks, "Default voice per language", as the user approved it (2026-12-22):
   * one line per language with its voice and its dialogue voice. Change opens that language's
   * choice under its line; a choice is saved at once.
   */
  import { createEventDispatcher } from 'svelte';
  import PcVoiceChoice from '$lib/components/audio/pc-voice-choice.svelte';
  import { dialogueVoiceText } from '$lib/audio/tts-text';
  import type { LanguageVoice } from '$lib/audio/tts-types';
  import type { LibraryApi } from '$lib/library/api';

  export let api: LibraryApi;
  export let languages: LanguageVoice[];
  /** Changes when a voice is added, deleted or its words are written down: an open choice reads again. */
  export let voicesKey = '';

  const dispatch = createEventDispatcher<{ changed: void }>();
  let open = '';
</script>

<div data-testid="default-voices-table">
  <div class="dv-line dv-head" aria-hidden="true">
    <span>Language</span>
    <span>TTS voice</span>
    <span>Dialogue voice</span>
  </div>
  {#each languages as l (l.language)}
    <section
      class="dv-language c-hover-row"
      aria-label={l.name}
      data-testid="default-voice-{l.language}"
    >
      <div class="dv-line">
        <span class="dv-name">{l.name}</span>
        <span class="dv-cell" class:text-c-muted={!l.choice} data-testid="default-voice-name">
          <span class="dv-label">TTS voice</span>
          {l.choice ? (l.choice.voiceName ?? 'A deleted voice') : 'Not chosen'}
        </span>
        <span
          class="dv-cell"
          class:text-c-muted={!l.choice}
          class:dv-none={!l.choice}
          data-testid="default-voice-dialogue"
        >
          <span class="dv-label">Dialogue voice</span>
          {dialogueVoiceText(l.choice)}
        </span>
        <button
          class="c-btn c-btn-secondary c-btn-sm dv-change"
          data-testid="default-voice-change"
          aria-expanded={open === l.language}
          aria-label="{open === l.language ? 'Done' : l.choice ? 'Change' : 'Choose'}: {l.name}"
          on:click={() => (open = open === l.language ? '' : l.language)}
        >
          {open === l.language ? 'Done' : l.choice ? 'Change' : 'Choose'}
        </button>
      </div>
      {#if l.choice?.problem && open !== l.language}
        <p
          class="c-notice mx-4 mb-3 text-sm sm:mx-5"
          role="alert"
          data-testid="default-voice-problem"
        >
          {l.choice.problem.charAt(0).toUpperCase() + l.choice.problem.slice(1)}: choose again.
        </p>
      {/if}
      {#if open === l.language}
        <div class="dv-choice">
          {#key voicesKey}
            <PcVoiceChoice
              {api}
              language={l.language}
              testid="default-voice-choice-{l.language}"
              on:changed={() => dispatch('changed')}
            />
          {/key}
        </div>
      {/if}
    </section>
  {/each}
  <p class="dv-note">A language appears here once it has a voice.</p>
</div>

<style>
  .dv-line {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0.25rem 1rem;
    align-items: center;
    padding: 0.75rem 1rem;
  }

  .dv-head {
    display: none;
  }

  .dv-language + .dv-language {
    border-top: 1px solid var(--c-line);
  }

  .dv-name {
    font-weight: 600;
  }

  .dv-cell {
    display: flex;
    gap: 0.5rem;
    grid-column: 1;
    font-size: 0.875rem;
    overflow-wrap: anywhere;
  }

  .dv-label {
    flex: 0 0 6.25rem;
    color: var(--c-muted);
  }

  /* On a phone a line without a voice says it once. */
  .dv-none {
    display: none;
  }

  .dv-change {
    /* As wide for Done as for Change: nothing moves under the finger. */
    width: 5.5rem;
    grid-column: 2;
    grid-row: 1 / span 3;
  }

  .dv-choice {
    padding: 0 1rem 1rem;
  }

  .dv-note {
    border-top: 1px solid var(--c-line);
    padding: 0.75rem 1rem;
    font-size: 0.875rem;
    color: var(--c-muted);
  }

  @media (min-width: 640px) {
    .dv-line {
      grid-template-columns: 7rem minmax(0, 1fr) minmax(0, 1fr) 5.5rem;
      padding: 0.75rem 1.25rem;
    }

    .dv-head {
      display: grid;
      font-size: 0.8125rem;
      color: var(--c-muted);
      border-bottom: 1px solid var(--c-line);
    }

    .dv-cell {
      grid-column: auto;
    }

    .dv-label {
      display: none;
    }

    .dv-none {
      display: flex;
    }

    .dv-change {
      grid-column: 4;
      grid-row: auto;
      justify-self: end;
    }

    .dv-choice,
    .dv-note {
      padding-left: 1.25rem;
      padding-right: 1.25rem;
    }
  }
</style>
