<script lang="ts">
  /**
   * Phase 10: add a font from Google Fonts. The library server reads Google's list and
   * downloads the chosen one (regular, and bold where it has one); then
   * it is a custom font like an uploaded one: every device downloads it from the server
   * and keeps it for reading offline. Samples are drawn from Google directly while the list
   * is open. Plain for e-ink: no transitions, 48 px controls.
   */
  import { createEventDispatcher, onDestroy } from 'svelte';
  import { googleCategory, weightsLabel } from '$lib/fonts/font-names';
  import SettingChoice from '$lib/components/settings/setting-choice.svelte';
  import { fontsFor, sampleOf } from '$lib/fonts/font-languages';
  import { GooglePreviews } from '$lib/fonts/google-preview';
  import { fontApi } from '$lib/fonts/server-fonts-browser';
  import { LibraryApiError, type GoogleFontFamily } from '$lib/library/api';
  import { languageLabel, listedLanguages } from '$lib/reader-language/language-looks';

  /** The languages of Settings, Reader, Languages. */
  const languages = listedLanguages();
  /** The language to show fonts for. */
  let language = 'ja';
  type Kind = 'Serif' | 'Sans Serif' | 'other';
  let kind: Kind = 'Serif';
  const PAGE = 30;
  let limit = PAGE;

  const dispatch = createEventDispatcher<{ added: string }>();

  /** null: not asked yet; 'loading'; an array once loaded. */
  let families: GoogleFontFamily[] | 'loading' | null = null;
  let query = '';
  let problem = '';
  let notice = '';
  /** The family the message is about (shown under its row), or null (under the list). */
  let messageFor: string | null = null;
  let adding: string | null = null;
  let abort: AbortController | null = null;
  let listAbort: AbortController | null = null;
  /** Sample family names by Google family, once loaded. */
  let samples: Record<string, string> = {};

  let previews = new GooglePreviews(undefined, 4, sampleOf(language));

  /** Samples are written in the language, so each one has samples of its own. */
  function setLanguage() {
    previews.close();
    previews = new GooglePreviews(undefined, 4, sampleOf(language));
    samples = {};
    limit = PAGE;
  }

  onDestroy(() => {
    abort?.abort();
    listAbort?.abort();
    previews.close();
  });

  const message = (error: unknown) => (error as Error)?.message ?? String(error);

  async function show() {
    problem = '';
    notice = '';
    messageFor = null;
    families = 'loading';
    try {
      const api = await fontApi();
      if (!api) {
        families = null;
        problem = 'Connect to your library server (Settings > Library) to add fonts.';
        return;
      }
      listAbort = new AbortController();
      families = await api.googleFonts({ signal: listAbort.signal });
    } catch (error) {
      families = null;
      if (!(error instanceof LibraryApiError && error.kind === 'aborted')) {
        problem = `Could not get the Google Fonts list: ${message(error)}`;
      }
    } finally {
      listAbort = null;
    }
  }

  async function add(family: GoogleFontFamily) {
    problem = '';
    notice = '';
    messageFor = family.family;
    adding = family.family;
    try {
      const api = await fontApi();
      if (!api) {
        problem = 'Connect to your library server (Settings > Library) to add fonts.';
        return;
      }
      abort = new AbortController();
      const font = await api.addGoogleFont(family.family, { signal: abort.signal });
      setStatus(family.family, 'added');
      notice = `Added "${font.name}". Every device downloads it on its next sync. Choose it in the font lists.`;
      dispatch('added', font.name);
    } catch (error) {
      if (error instanceof LibraryApiError && error.kind === 'aborted') {
        notice = `Stopped waiting. The library server still adds "${family.family}"; it shows here after the next sync.`;
      } else {
        problem = `Could not add "${family.family}": ${message(error)}`;
      }
    } finally {
      adding = null;
      abort = null;
    }
  }

  function setStatus(name: string, status: GoogleFontFamily['status']) {
    if (Array.isArray(families)) {
      families = families.map((f) => (f.family === name ? { ...f, status } : f));
    }
  }

  /** Loads a row's sample once the row is on screen. */
  function sample(node: HTMLElement, family: string) {
    const own = previews;
    const load = () =>
      void own.load(family).then((name) => {
        if (name && own === previews) samples = { ...samples, [family]: name };
      });
    if (typeof IntersectionObserver !== 'function') {
      load();
      return {};
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect();
        load();
      }
    });
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }

  $: words = query.trim().toLowerCase();
  $: inLanguage = Array.isArray(families) ? fontsFor(language, families) : [];
  // A search looks through every kind: a name is typed without knowing its kind.
  $: found = inLanguage.filter((f) =>
    words ? f.family.toLowerCase().includes(words) : kindOf(f) === kind
  );
  $: shown = found.slice(0, limit);
  $: kinds = (
    language === 'ja'
      ? [
          { id: 'Serif', text: 'Mincho' },
          { id: 'Sans Serif', text: 'Gothic' },
          { id: 'other', text: 'Other' }
        ]
      : [
          { id: 'Serif', text: 'Serif' },
          { id: 'Sans Serif', text: 'Sans-serif' },
          { id: 'other', text: 'Other' }
        ]
  ) as { id: Kind; text: string }[];

  const kindOf = (f: GoogleFontFamily): Kind =>
    f.category === 'Serif' || f.category === 'Sans Serif' ? f.category : 'other';

  const statusText: Record<Exclude<GoogleFontFamily['status'], 'available'>, string> = {
    added: 'Added',
    built_in: 'Built in',
    name_taken: 'Name in use'
  };

  const button = 'c-btn c-btn-secondary';
</script>

<!-- Its heading and intro are the Custom fonts dialog's section ("From Google Fonts"). -->
<div data-testid="google-fonts">
  {#if families === null}
    <button class={button} on:click={show} data-testid="google-fonts-show">Show Google Fonts</button
    >
  {:else if families === 'loading'}
    <div class="flex items-center gap-3">
      <p>Getting the list from Google Fonts…</p>
      <button class={button} on:click={() => listAbort?.abort()}>Cancel</button>
    </div>
  {:else}
    <label class="mb-1 block" for="google-font-language">For books in</label>
    <select
      id="google-font-language"
      class="c-input mb-1 w-full pr-10"
      bind:value={language}
      on:change={setLanguage}
      data-testid="google-fonts-language"
    >
      {#each languages as l (l.id)}
        <option value={l.id}>{l.label}</option>
      {/each}
    </select>
    <p class="mb-3 text-sm text-c-muted">
      Only fonts with its letters are shown, the most used first. For another language, add it under
      Languages first.
    </p>
    <div class="mb-3">
      <SettingChoice
        options={kinds}
        bind:value={kind}
        label="Kind of font"
        testid="google-fonts-kind"
        on:change={() => {
          limit = PAGE;
          query = '';
        }}
      />
    </div>
    <label class="mb-1 block" for="google-font-search">Search every kind by name</label>
    <input
      id="google-font-search"
      type="search"
      class="c-input mb-3 w-full"
      bind:value={query}
      data-testid="google-fonts-search"
    />
    {#if shown.length}
      <ul class="mb-2" data-testid="google-font-list">
        {#each shown as family (`${language} ${family.family}`)}
          <li class="c-modal-row" data-testid="google-font" data-family={family.family}>
            <div class="min-w-0 flex-1">
              <div class="c-modal-row-title">{family.family}</div>
              <div
                class="break-words text-lg"
                use:sample={family.family}
                style:font-family={samples[family.family]
                  ? `'${samples[family.family]}', sans-serif`
                  : undefined}
                data-testid="google-font-sample"
                data-loaded={samples[family.family] ? 'true' : 'false'}
              >
                {sampleOf(language)}
              </div>
              <div class="c-modal-row-meta">
                {googleCategory(family.category, language)} · {weightsLabel(family.weights)}
              </div>
            </div>
            {#if family.status === 'available'}
              {#if adding === family.family}
                <button class={button} on:click={() => abort?.abort()}>Cancel</button>
              {:else}
                <button
                  class={button}
                  on:click={() => add(family)}
                  disabled={adding !== null}
                  data-testid="google-font-add"
                >
                  Add
                </button>
              {/if}
            {:else}
              <span class="text-sm text-c-muted" data-testid="google-font-status"
                >{statusText[family.status]}</span
              >
            {/if}
          </li>
          {#if adding === family.family}
            <li class="pb-2 text-sm" role="status">Adding… (the library server downloads it)</li>
          {:else if messageFor === family.family && (problem || notice)}
            <li class="pb-2">
              {#if problem}
                <p class="c-modal-error" role="alert" data-testid="google-font-problem">
                  <span aria-hidden="true">⚠</span>{problem}
                </p>
              {/if}
              {#if notice}
                <p role="status" data-testid="google-font-notice">{notice}</p>
              {/if}
            </li>
          {/if}
        {/each}
      </ul>
      {#if found.length > shown.length}
        <button
          type="button"
          class="{button} mb-2"
          on:click={() => (limit += PAGE)}
          data-testid="google-fonts-more"
        >
          Show more ({(found.length - shown.length).toLocaleString()} left)
        </button>
      {/if}
    {:else}
      <p class="mb-2">
        {words
          ? `No Google font for ${languageLabel(language)} matches “${query.trim()}”.`
          : `Google has no fonts of this kind for ${languageLabel(language)}.`}
      </p>
    {/if}
  {/if}

  {#if messageFor === null || !shown.some((f) => f.family === messageFor)}
    {#if problem}
      <p class="c-modal-error mt-3" role="alert" data-testid="google-font-problem">
        <span aria-hidden="true">⚠</span>{problem}
      </p>
    {/if}
    {#if notice}
      <p class="mt-3" role="status" data-testid="google-font-notice">{notice}</p>
    {/if}
  {/if}
</div>
