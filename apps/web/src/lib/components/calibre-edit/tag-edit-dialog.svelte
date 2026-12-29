<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One tag of "Tags you can pick" (Settings › Library › Editing; 2026-12-28): its Japanese name,
   * its English name, what it means and its group. A Japanese book gets the Japanese name and an
   * English book the English one, so a tag without a name in a language is not used for that
   * language's books. Saving writes nothing to any book.
   *
   * Every tag opens this dialog (the user, 2026-12-29: one list). At the bottom, closed: the
   * names the catalog sites use for the tag, which fill themselves in; "Change" opens them only
   * to fix a wrong match. A tag the app started with shows its names as text: they are on the
   * books already, and renaming them there is not built.
   */
  import { createEventDispatcher } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import type { CalibreEditApi } from '$lib/calibre-edit/api';
  import type { TagGroupId, TagList, TagListTag, TagSiteNames } from '$lib/calibre-edit/types';

  export let api: CalibreEditApi;
  export let tag: TagListTag;
  export let group: TagGroupId;
  /** The groups a tag can be in (never your own Calibre tags). */
  export let groups: { id: TagGroupId; title: string }[];
  /** Set by dialogManager.open: the list after saving, or undefined when closed. */
  export let resolver: (value: TagList | undefined) => void = () => {};

  const dispatch = createEventDispatcher<{ close: void }>();
  const was = { ja: tag.ja ?? '', en: tag.en ?? '', hint: tag.hint ?? '', group };

  let ja = was.ja;
  let en = was.en;
  let hint = was.hint;
  let to = group;
  let busy = false;
  let error = '';

  // The names the catalog sites use. AniList's genres and tags are one box: a name is looked up
  // among both.
  const started = tag.builtIn;
  // The models are never asked about a format or an adaptation the app started with.
  const hasMeaning = !started || (group !== 'format' && group !== 'adaptation');
  const sites = tag.sites ?? {};
  const aniWas = [...new Set([...(sites.aniGenre ?? []), ...(sites.aniTag ?? [])])];
  const text = (names: string[] | undefined) => (names ?? []).join(', ');
  const wasSites = { rdb: text(sites.ranobedb), mal: text(sites.mal), ani: text(aniWas) };
  const matched = [
    { site: 'RanobeDB', names: wasSites.rdb },
    ...(started
      ? [
          { site: 'MyAnimeList', names: wasSites.mal },
          { site: 'AniList', names: wasSites.ani }
        ]
      : [])
  ];
  // A format tag comes from the book's decided format, never from a site's word.
  const siteHint =
    group === 'format'
      ? 'Not used: a format tag comes from the format the cleanup decided for the book.'
      : started
        ? 'These fill themselves in. A novel gets this tag when RanobeDB lists one of its words; a manga when MyAnimeList and AniList both do.'
        : 'This fills itself in. A Japanese novel gets this tag when RanobeDB lists one of these words for it.';
  let changing = false;
  let auto = false;
  let rdb = wasSites.rdb;
  let mal = wasSites.mal;
  let ani = wasSites.ani;

  const list = (value: string) =>
    value
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean);

  $: sitesDirty =
    auto || (changing && (rdb !== wasSites.rdb || mal !== wasSites.mal || ani !== wasSites.ani));
  $: dirty = ja !== was.ja || en !== was.en || hint !== was.hint || to !== was.group || sitesDirty;
  $: nameless = ja.trim() === '' && en.trim() === '';

  function sitesToSave(): TagSiteNames | null | undefined {
    if (auto) return null;
    if (!sitesDirty) return undefined;
    return started
      ? { ranobedb: list(rdb), mal: list(mal), aniGenre: list(ani), aniTag: list(ani) }
      : { ranobedb: list(rdb) };
  }

  function backToAutomatic() {
    auto = true;
    changing = false;
  }

  function setGroup(value: string) {
    to = value as TagGroupId;
  }

  function close(value?: TagList) {
    resolver(value);
    dispatch('close');
  }

  async function save() {
    if (busy || nameless || !tag.id) return;
    busy = true;
    error = '';
    try {
      const names = sitesToSave();
      close(
        await api.changeTags({
          group: to,
          edit: tag.id,
          ...(started ? {} : { ja, en }),
          ...(started && hint === was.hint ? {} : { hint }),
          ...(names === undefined ? {} : { sites: names })
        })
      );
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<Modal
  title="Edit {tag.label}"
  subtitle="Saving changes no book."
  size="sm"
  {dirty}
  testid="tag-edit-dialog"
  on:close={() => close()}
>
  <form id="tag-edit-form" on:submit|preventDefault={save}>
    {#if started}
      <ModalSection
        title="Names"
        hint="These names are on your books already, so they can’t be changed here."
      >
        <p class="text-sm" data-testid="tag-edit-names">
          <span lang="ja">{was.ja}</span>{#if was.en}<span class="ml-1 text-c-muted"
              >· {was.en}</span
            >{/if}
        </p>
      </ModalSection>
    {:else}
      <ModalSection
        title="Names"
        hint="A book gets the name of its own language. Leave one empty and the tag is not used for that language’s books."
      >
        <label class="block text-sm">
          <span class="font-semibold">Japanese name</span>
          <input
            class="c-input mt-1 w-full"
            lang="ja"
            value={ja}
            data-testid="tag-edit-ja"
            on:input={(e) => (ja = e.currentTarget.value)}
          />
        </label>
        <label class="mt-3 block text-sm">
          <span class="font-semibold">English name</span>
          <input
            class="c-input mt-1 w-full"
            lang="en"
            value={en}
            data-testid="tag-edit-en"
            on:input={(e) => (en = e.currentTarget.value)}
          />
        </label>
      </ModalSection>
    {/if}
    {#if hasMeaning}
      <ModalSection
        title="What it means"
        hint="Optional. The cleanup’s AI models read this line with the tag when they decide whether a new book gets it."
      >
        <input
          class="c-input w-full"
          maxlength="200"
          aria-label="What it means"
          value={hint}
          data-testid="tag-edit-hint"
          on:input={(e) => (hint = e.currentTarget.value)}
        />
      </ModalSection>
    {/if}
    {#if !started}
      <ModalSection title="Group" hint="Where the tag is listed here and on a book’s page.">
        <select
          class="c-input w-full"
          aria-label="Group"
          value={to}
          data-testid="tag-edit-group"
          on:change={(e) => setGroup(e.currentTarget.value)}
        >
          {#each groups as g (g.id)}
            <option value={g.id}>{g.title}</option>
          {/each}
        </select>
      </ModalSection>
    {/if}
    <ModalSection
      title="Matched on catalog sites"
      hint={changing ? 'The words each site uses for this tag. Commas between them.' : siteHint}
    >
      {#if changing}
        <label class="block text-sm">
          <span class="font-semibold">RanobeDB</span>
          <input
            class="c-input mt-1 w-full"
            value={rdb}
            data-testid="tag-edit-rdb"
            on:input={(e) => (rdb = e.currentTarget.value)}
          />
        </label>
        {#if started}
          <label class="mt-3 block text-sm">
            <span class="font-semibold">MyAnimeList</span>
            <input
              class="c-input mt-1 w-full"
              value={mal}
              data-testid="tag-edit-mal"
              on:input={(e) => (mal = e.currentTarget.value)}
            />
          </label>
          <label class="mt-3 block text-sm">
            <span class="font-semibold">AniList</span>
            <input
              class="c-input mt-1 w-full"
              value={ani}
              data-testid="tag-edit-ani"
              on:input={(e) => (ani = e.currentTarget.value)}
            />
          </label>
        {/if}
        {#if tag.sitesSet}
          <div class="-ml-3 mt-3 flex">
            <button
              type="button"
              class="c-btn c-btn-ghost c-btn-sm"
              data-testid="tag-edit-sites-auto"
              on:click={backToAutomatic}>Back to the automatic match</button
            >
          </div>
        {/if}
      {:else if auto}
        <p class="text-sm text-c-muted" data-testid="tag-edit-sites">
          Matched automatically again once you save.
        </p>
      {:else if group !== 'format'}
        <dl class="text-sm" data-testid="tag-edit-sites">
          {#each matched as m (m.site)}
            <div class="flex gap-2">
              <dt class="shrink-0 text-c-muted">{m.site}:</dt>
              <dd class="min-w-0 break-words">{m.names || 'no match'}</dd>
            </div>
          {/each}
        </dl>
        <div class="-ml-3 mt-2 flex">
          <button
            type="button"
            class="c-btn c-btn-ghost c-btn-sm"
            data-testid="tag-edit-sites-change"
            on:click={() => (changing = true)}>Change</button
          >
        </div>
      {/if}
    </ModalSection>
  </form>
  <svelte:fragment slot="status">
    {#if error}<span class="text-c-seal" role="alert" data-testid="tag-edit-error">{error}</span>
    {:else if nameless}<span class="text-c-muted">A tag needs a name.</span>{/if}
  </svelte:fragment>
  <svelte:fragment slot="footer">
    <button
      type="submit"
      form="tag-edit-form"
      class="c-btn c-btn-primary"
      disabled={busy || nameless || !dirty}
      data-testid="tag-edit-save">Save</button
    >
  </svelte:fragment>
</Modal>
