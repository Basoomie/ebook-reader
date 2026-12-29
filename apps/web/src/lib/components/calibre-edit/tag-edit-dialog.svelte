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
   * to fix a wrong match. A tag the app started with is edited like any other; books keep its
   * earlier name until they are renamed, and both count as one tag.
   *
   * After a new name is saved, the dialog goes on with the books that still have the earlier one
   * (the drawing of 2026-12-29): how many, all of them by title, the rename with Stop, and Undo.
   * Nothing is renamed before "Rename on N books". The rename runs on the server: the dialog can
   * be closed, and a tag whose rename runs or ended opens on it again.
   */
  import { createEventDispatcher, onDestroy } from 'svelte';
  import Modal from '$lib/components/modal/modal.svelte';
  import ModalSection from '$lib/components/modal/modal-section.svelte';
  import type { CalibreEditApi } from '$lib/calibre-edit/api';
  import {
    booksText,
    doneText,
    isRunning,
    kindText,
    oldNames,
    openingPage,
    pairsText,
    stillText,
    undoneText,
    type RenamePage
  } from '$lib/calibre-edit/tag-rename';
  import TagRenameBooks from '$lib/components/calibre-edit/tag-rename-books.svelte';
  import type {
    TagGroupId,
    TagList,
    TagListTag,
    TagRename,
    TagSiteNames
  } from '$lib/calibre-edit/types';

  export let api: CalibreEditApi;
  export let tag: TagListTag;
  export let group: TagGroupId;
  /** The groups a tag can be in (never your own Calibre tags). */
  export let groups: { id: TagGroupId; title: string }[];
  /** The books with an earlier name of the tag, when it had one. */
  export let rename: TagRename | null = null;
  /** Set by dialogManager.open: the list after saving, or undefined when closed. */
  export let resolver: (value: TagList | undefined) => void = () => {};

  const dispatch = createEventDispatcher<{ close: void }>();
  let was = { ja: tag.ja ?? '', en: tag.en ?? '', hint: tag.hint ?? '', group };
  let page: RenamePage = openingPage(rename, [tag.ja, tag.en]);
  /** The list after a save, given to the page behind when the dialog closes. */
  let saved: TagList | undefined;
  let note = '';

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
  $: hasMeaning = !started || (group !== 'format' && group !== 'adaptation');
  // A format tag stays one, and no other tag the app started with becomes one.
  $: fixedGroup = started && group === 'format';
  const choices = started ? groups.filter((g) => g.id !== 'format') : groups;
  const text = (names: string[] | undefined) => (names ?? []).join(', ');
  const siteTexts = (t: TagListTag) => ({
    rdb: text(t.sites?.ranobedb),
    mal: text(t.sites?.mal),
    ani: text([...new Set([...(t.sites?.aniGenre ?? []), ...(t.sites?.aniTag ?? [])])]),
    mu: text(t.sites?.mangaupdates),
    kaku: text(t.sites?.kakuyomu)
  });
  let wasSites = siteTexts(tag);
  $: matched = [
    { site: 'RanobeDB', names: wasSites.rdb },
    ...(started
      ? [
          { site: 'MyAnimeList', names: wasSites.mal },
          { site: 'AniList', names: wasSites.ani }
        ]
      : [
          { site: 'AniList', names: wasSites.ani },
          { site: 'MangaUpdates', names: wasSites.mu },
          { site: 'Kakuyomu', names: wasSites.kaku }
        ])
  ];
  // A format tag comes from the book's decided format, never from a site's word.
  $: siteHint =
    group === 'format'
      ? 'Not used: a format tag comes from the format the cleanup decided for the book.'
      : started
        ? 'These fill themselves in. A novel gets this tag when RanobeDB lists one of its words; a manga when MyAnimeList and AniList both do.'
        : 'These fill themselves in. A Japanese novel gets this tag when RanobeDB, AniList or its author on Kakuyomu lists one of these words for it; a manga when AniList and MangaUpdates both do.';
  let changing = false;
  let auto = false;
  let rdb = wasSites.rdb;
  let mal = wasSites.mal;
  let ani = wasSites.ani;
  let mu = wasSites.mu;
  let kaku = wasSites.kaku;

  const list = (value: string) =>
    value
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean);

  $: sitesDirty =
    auto ||
    (changing &&
      (rdb !== wasSites.rdb ||
        mal !== wasSites.mal ||
        ani !== wasSites.ani ||
        mu !== wasSites.mu ||
        kaku !== wasSites.kaku));
  $: dirty =
    page === 'edit' &&
    (ja !== was.ja || en !== was.en || hint !== was.hint || to !== was.group || sitesDirty);
  let missing = false;
  $: nameless = started
    ? ja.trim() === '' || en.trim() === ''
    : ja.trim() === '' && en.trim() === '';

  function sitesToSave(): TagSiteNames | null | undefined {
    if (auto) return null;
    if (!sitesDirty) return undefined;
    return started
      ? { ranobedb: list(rdb), mal: list(mal), aniGenre: list(ani), aniTag: list(ani) }
      : {
          ranobedb: list(rdb),
          aniTag: list(ani),
          mangaupdates: list(mu),
          kakuyomu: list(kaku)
        };
  }

  function backToAutomatic() {
    auto = true;
    changing = false;
  }

  function setGroup(value: string) {
    to = value as TagGroupId;
  }

  function close(value: TagList | undefined = saved) {
    resolver(value);
    dispatch('close');
  }

  /** The form with the tag as it is now (after a save, "Edit tag" starts from the new names). */
  function toForm() {
    was = { ja: tag.ja ?? '', en: tag.en ?? '', hint: tag.hint ?? '', group };
    ({ ja, en, hint } = was);
    to = group;
    wasSites = siteTexts(tag);
    ({ rdb, mal, ani, mu, kaku } = wasSites);
    changing = false;
    auto = false;
    error = '';
    note = '';
    page = 'edit';
  }

  function show(next: RenamePage) {
    error = '';
    note = '';
    page = next;
  }

  // While books are being written the server is asked how far it is.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;
  onDestroy(() => {
    gone = true;
    clearTimeout(timer);
  });
  function follow() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const next = await api.tagRename(tag.id ?? '');
        if (gone) return;
        error = '';
        moved(next);
      } catch (err) {
        if (gone) return;
        error = (err as Error).message;
        follow();
      }
    }, 1500);
  }
  function moved(next: TagRename) {
    rename = next;
    if (isRunning(next)) {
      page = 'run';
      follow();
      return;
    }
    clearTimeout(timer);
    if (next.job?.state === 'undone' && next.job.undone > 0) {
      show(next.books > 0 ? 'saved' : 'done');
      note = undoneText(next);
    } else show('done');
  }
  if (page === 'run') follow();

  async function act(what: 'start' | 'stop' | 'undo') {
    if (busy || !tag.id) return;
    busy = true;
    error = '';
    try {
      moved(
        what === 'start'
          ? await api.startTagRename(tag.id, rename?.key ?? '')
          : what === 'stop'
            ? await api.stopTagRename(tag.id)
            : await api.undoTagRename(tag.id)
      );
    } catch (err) {
      const why = (err as Error).message;
      if (what === 'start') {
        // The books may have changed since they were shown: show them as they are now.
        const next = await api.tagRename(tag.id).catch(() => null);
        if (next) {
          rename = next;
          listed += 1;
        }
      }
      error = why;
    } finally {
      busy = false;
    }
  }
  let listed = 0;

  $: books = rename?.books ?? 0;
  $: job = rename?.job ?? null;
  $: jobTotal = job ? (job.state === 'undoing' ? job.undoTotal : job.total) : 0;
  $: name = tag.label;
  $: wasText = `${kindText(group)}, was ${oldNames(
    page === 'saved' || !job ? (rename?.pairs ?? []) : job.pairs,
    ', '
  )}`;
  $: title =
    page === 'edit'
      ? 'Edit tag'
      : page === 'list'
        ? `Rename on ${booksText(books)}`
        : page === 'run'
          ? job?.state === 'undoing'
            ? 'Putting the old name back'
            : 'Renaming'
          : name;
  $: subtitle =
    page === 'edit'
      ? kindText(group)
      : page === 'list'
        ? pairsText(rename?.pairs ?? [])
        : page === 'run'
          ? ''
          : wasText;

  async function save() {
    if (busy || !tag.id) return;
    if (nameless) {
      missing = true;
      return;
    }
    busy = true;
    error = '';
    try {
      const names = sitesToSave();
      const list = await api.changeTags({
        group: to,
        edit: tag.id,
        ja,
        en,
        ...(started && hint === was.hint ? {} : { hint }),
        ...(names === undefined ? {} : { sites: names })
      });
      saved = list;
      const renamed = ja.trim() !== was.ja || en.trim() !== was.en;
      const now = list.groups.flatMap((g) => g.tags.map((t) => ({ t, g: g.id })));
      const mine = now.find((x) => x.t.id === tag.id);
      // A new name: the books that still have the old one, if there are any.
      const next = renamed && mine?.t.former ? await api.tagRename(tag.id).catch(() => null) : null;
      if (!mine || !next?.books) {
        close(list);
        return;
      }
      tag = mine.t;
      group = mine.g;
      rename = next;
      show('saved');
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<Modal
  {title}
  {subtitle}
  panelClass={page === 'run' && job?.state === 'undoing' ? 'c-tagrename-nofoot' : ''}
  size="sm"
  {dirty}
  testid="tag-edit-dialog"
  on:close={() => close()}
>
  {#if page === 'saved' && rename}
    <ModalSection testid="tag-rename-saved">
      <p class="text-sm">New books get the new name.</p>
      <p class="mt-2 text-sm">{stillText(rename)}</p>
      <p class="mt-2 text-sm text-c-muted">
        Until you rename it there, both names count as one tag in the reader.
      </p>
      {#if note}<p class="mt-2 text-sm text-c-muted" role="status">{note}</p>{/if}
    </ModalSection>
  {:else if page === 'list' && rename}
    <ModalSection testid="tag-rename-libraries">
      {#each rename.libraries as l (l.id)}
        <p class="flex justify-between gap-3 text-sm">
          <span>{l.name}</span><span>{l.books.toLocaleString('en-US')}</span>
        </p>
      {/each}
    </ModalSection>
    <ModalSection>
      {#key listed}<TagRenameBooks {api} tagId={tag.id ?? ''} />{/key}
    </ModalSection>
    <ModalSection>
      <p class="text-sm text-c-muted">
        Only this one tag changes. Every other tag on these books stays.
      </p>
      {#if rename.tooLong}
        <p class="mt-2 text-sm text-c-muted" data-testid="tag-rename-toolong">
          {booksText(rename.tooLong)} more can’t be renamed: Calibre can’t save a book with so long a
          title.
        </p>
      {/if}
    </ModalSection>
  {:else if page === 'run' && job}
    <ModalSection testid="tag-rename-run">
      <p class="text-sm" role="status">
        {job.done.toLocaleString('en-US')} of {booksText(jobTotal)}
      </p>
      <div
        class="c-progress mt-2 h-2 overflow-hidden rounded-full bg-c-track"
        role="progressbar"
        aria-label={job.state === 'undoing' ? 'Books put back' : 'Books renamed'}
        aria-valuemin={0}
        aria-valuemax={jobTotal}
        aria-valuenow={job.done}
      >
        <div class="h-full bg-c-fill" style="width: {(100 * job.done) / Math.max(1, jobTotal)}%" />
      </div>
      {#if rename?.wait}<p class="mt-2 text-sm text-c-muted">Waiting: {rename.wait}</p>{/if}
      {#if error}<p class="mt-2 text-sm text-c-seal" role="alert">{error}</p>{/if}
    </ModalSection>
  {:else if page === 'done' && rename && job}
    <ModalSection testid="tag-rename-done">
      <p class="text-sm" role="status">{note || doneText(rename)}</p>
      {#each [...(job.error ? [job.error] : []), ...job.reasons] as why (why)}
        <p class="mt-2 text-sm text-c-muted">{why}</p>
      {/each}
      <div class="-ml-3 mt-2 flex">
        <button
          type="button"
          class="c-btn c-btn-ghost c-btn-sm"
          data-testid="tag-rename-edit"
          on:click={toForm}>Edit tag</button
        >
      </div>
    </ModalSection>
  {:else}
    <form id="tag-edit-form" on:submit|preventDefault={save}>
      <ModalSection
        title="Names"
        hint={started
          ? 'A book gets the name of its own language.'
          : 'A book gets the name of its own language. Leave one empty and the tag is not used for that language’s books.'}
      >
        <label class="block text-sm">
          <span class="font-semibold">Japanese name</span>
          <input
            class="c-input mt-1 w-full"
            lang="ja"
            value={ja}
            data-testid="tag-edit-ja"
            aria-invalid={missing && ja.trim() === ''}
            on:input={(e) => (ja = e.currentTarget.value)}
          />
          {#if missing && ja.trim() === '' && nameless}
            <span class="mt-1 block text-c-seal" role="alert">Enter a name first</span>
          {/if}
        </label>
        <label class="mt-3 block text-sm">
          <span class="font-semibold">English name</span>
          <input
            class="c-input mt-1 w-full"
            lang="en"
            value={en}
            data-testid="tag-edit-en"
            aria-invalid={missing && en.trim() === ''}
            on:input={(e) => (en = e.currentTarget.value)}
          />
          {#if missing && en.trim() === '' && nameless}
            <span class="mt-1 block text-c-seal" role="alert">Enter a name first</span>
          {/if}
        </label>
      </ModalSection>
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
      {#if !fixedGroup}
        <ModalSection title="Group" hint="Where the tag is listed here and on a book’s page.">
          <select
            class="c-input w-full"
            aria-label="Group"
            value={to}
            data-testid="tag-edit-group"
            on:change={(e) => setGroup(e.currentTarget.value)}
          >
            {#each choices as g (g.id)}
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
          {/if}
          <label class="mt-3 block text-sm">
            <span class="font-semibold">AniList</span>
            <input
              class="c-input mt-1 w-full"
              value={ani}
              data-testid="tag-edit-ani"
              on:input={(e) => (ani = e.currentTarget.value)}
            />
          </label>
          {#if !started}
            <label class="mt-3 block text-sm">
              <span class="font-semibold">MangaUpdates</span>
              <input
                class="c-input mt-1 w-full"
                value={mu}
                data-testid="tag-edit-mu"
                on:input={(e) => (mu = e.currentTarget.value)}
              />
            </label>
            <label class="mt-3 block text-sm">
              <span class="font-semibold">Kakuyomu</span>
              <input
                class="c-input mt-1 w-full"
                value={kaku}
                data-testid="tag-edit-kaku"
                on:input={(e) => (kaku = e.currentTarget.value)}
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
  {/if}
  <svelte:fragment slot="status">
    {#if error && page !== 'run'}<span class="text-c-seal" role="alert" data-testid="tag-edit-error"
        >{error}</span
      >{/if}
  </svelte:fragment>
  <svelte:fragment slot="footer">
    {#if page === 'saved'}
      <button
        type="button"
        class="c-btn c-btn-secondary"
        data-testid="tag-rename-edit"
        on:click={toForm}>Edit tag</button
      >
      <button
        type="button"
        class="c-btn c-btn-primary"
        data-testid="tag-rename-see"
        on:click={() => show('list')}>See the books</button
      >
    {:else if page === 'list'}
      <button
        type="button"
        class="c-btn c-btn-secondary"
        data-testid="tag-rename-back"
        on:click={() => show('saved')}>Back</button
      >
      <button
        type="button"
        class="c-btn c-btn-primary"
        disabled={busy || books === 0}
        data-testid="tag-rename-start"
        on:click={() => act('start')}>Rename on {booksText(books)}</button
      >
    {:else if page === 'run'}
      <button
        type="button"
        class="c-btn c-btn-secondary"
        disabled={busy || job?.state !== 'running'}
        data-testid="tag-rename-stop"
        on:click={() => act('stop')}>{job?.state === 'stopping' ? 'Stopping…' : 'Stop'}</button
      >
    {:else if page === 'done' && job}
      {#if job.renamed > 0}
        <button
          type="button"
          class="c-btn c-btn-secondary"
          disabled={busy}
          data-testid="tag-rename-undo"
          on:click={() => act('undo')}>Undo on {booksText(job.renamed)}</button
        >
      {/if}
      {#if books > 0}
        <button
          type="button"
          class="c-btn c-btn-primary"
          data-testid="tag-rename-see"
          on:click={() => show('saved')}>See the books</button
        >
      {/if}
    {:else}
      <button
        type="submit"
        form="tag-edit-form"
        class="c-btn c-btn-primary"
        disabled={busy || !dirty}
        data-testid="tag-edit-save">Save</button
      >
    {/if}
  </svelte:fragment>
</Modal>

<style>
  /* Putting the old name back has no button: no empty bar under it. */
  :global(.c-tagrename-nofoot .c-modal-foot) {
    display: none;
  }
</style>
