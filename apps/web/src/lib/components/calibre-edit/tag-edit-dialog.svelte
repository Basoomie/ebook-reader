<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * One tag you added to "Tags you can pick" (Settings › Library › Editing; 2026-12-28): its
   * Japanese name, its English name, what it means and its group. A Japanese book gets the
   * Japanese name and an English book the English one, so a tag without a name in a language is
   * not used for that language's books. Saving writes nothing to any book.
   */
  import { createEventDispatcher } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import type { CalibreEditApi } from '$lib/calibre-edit/api';
  import type { TagGroupId, TagList, TagListTag } from '$lib/calibre-edit/types';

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

  $: dirty = ja !== was.ja || en !== was.en || hint !== was.hint || to !== was.group;
  $: nameless = ja.trim() === '' && en.trim() === '';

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
      close(await api.changeTags({ group: to, edit: tag.id, ja, en, hint }));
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
