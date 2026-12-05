<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * Ids on several books: the list of two editions of one work (shared-ids/choices.ts). Each set
   * shows its books with their lengths and every id with its own page; the user picks the book(s)
   * each id is (or none), may paste the right edition's link, and writes the choices to Calibre.
   */
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import {
    bookLetter,
    choiceIdOrigin,
    choiceStatusText,
    choiceWriteLine,
    idPageUrl,
    keyLabel,
    sidSeriesText,
    type SidChoiceId,
    type SidChoiceSet,
    type SidStatus
  } from '$lib/cleanup/shared-ids-text';
  import { n } from '$lib/cleanup/cleanup-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { sharedIdsChoicesCopy } from '$lib/confirm/confirm-copy';

  export let api: CleanupApi;
  export let status: SidStatus;
  /** The card's status after a write starts. */
  export let onStatus: (s: SidStatus) => void;

  const PAGE = 10;
  let list: { total: number; items: SidChoiceSet[]; offset: number } | null = null;
  let error = '';
  let busy = false;
  /** Per set (its first book's uuid): the pasted link and the book it is. */
  let paste: Record<string, { link: string; owner: string }> = {};

  $: count = status.choices?.count ?? { chosen: 0, sets: 0 };
  $: progress = status.choices?.progress;
  $: writeLine = choiceWriteLine(progress);
  $: writing = progress?.phase === 'propose' || progress?.phase === 'write';

  async function load(offset = list?.offset ?? 0) {
    try {
      list = { ...(await api.sharedIdsEditions(offset, PAGE)), offset };
      error = '';
    } catch (err) {
      error = (err as Error).message;
    }
  }

  function toggled(e: Event) {
    if ((e.currentTarget as HTMLDetailsElement).open && !list) void load(0);
  }

  const booksOf = (s: SidChoiceSet) => s.books.map((b) => b.uuid);

  async function choose(s: SidChoiceSet, id: SidChoiceId, owners: string[] | null) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      await api.setSharedIdsChoice(id.key, id.value, booksOf(s), owners);
      await load();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  /** A book's button: adds it to the chosen books, or takes it out (none chosen = forget). */
  function toggleBook(s: SidChoiceSet, id: SidChoiceId, uuid: string) {
    const now = id.owners ?? [];
    const next = now.includes(uuid) ? now.filter((u) => u !== uuid) : [...now, uuid];
    void choose(s, id, next.length ? next : null);
  }

  async function add(s: SidChoiceSet) {
    const k = s.books[0].uuid;
    const p = paste[k];
    if (!p?.link.trim() || !p.owner || busy) return;
    busy = true;
    error = '';
    try {
      await api.addSharedIdsChoice(p.link, booksOf(s), [p.owner]);
      paste = { ...paste, [k]: { link: '', owner: p.owner } };
      await load();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  function setPaste(k: string, part: 'link' | 'owner', v: string) {
    const was = paste[k] ?? { link: '', owner: '' };
    paste = { ...paste, [k]: { ...was, [part]: v } };
  }

  async function write() {
    if (busy || writing) return;
    if (!(await confirmDestructive(sharedIdsChoicesCopy(count.chosen)))) return;
    busy = true;
    error = '';
    try {
      onStatus(await api.writeSharedIdsChoices());
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

{#if count.sets > 0}
  <details on:toggle={toggled} data-testid="sid-editions">
    <summary class="cursor-pointer text-sm"
      >Two editions of one work: choose each id's book ({n(count.sets)}
      {count.sets === 1 ? 'set' : 'sets'}{count.chosen
        ? `, ${n(count.chosen)} chosen`
        : ''})</summary
    >
    <p class="mt-1 text-sm text-c-muted">
      These books are editions that split a work differently, or a collection and a work in it. They
      may share a series number but never a store id. Open each id's page and choose the book it is.
      Nothing is written until you press Write my choices.
    </p>
    {#if error}<p class="c-notice text-sm" role="alert">{error}</p>{/if}
    {#if list}
      <div class="mt-1 flex flex-col">
        {#each list.items as s (booksOf(s).join(','))}
          <div class="c-row flex flex-col gap-2 border-b border-c-line py-2" data-testid="sid-set">
            <ul class="flex flex-col gap-0.5 text-sm">
              {#each s.books as b, i (b.uuid)}
                <li>
                  <b>{bookLetter(i)}</b> · {b.title ?? '(not in the library now)'}
                  {#if sidSeriesText(b)}<span class="text-c-muted"> · {sidSeriesText(b)}</span>{/if}
                  {#if b.chars !== null}<span class="text-c-muted">
                      · {n(b.chars)} characters</span
                    >{/if}
                  {#if b.calibreId !== null}<span class="text-c-muted">
                      · Calibre {b.calibreId}</span
                    >{/if}
                </li>
              {/each}
            </ul>
            {#each s.ids as id (id.key + id.value)}
              <div class="flex flex-col gap-1 text-sm" data-testid="sid-choice">
                <div>
                  <b>{keyLabel(id.key)}</b>
                  {#if idPageUrl(id.key, id.value)}<a
                      class="underline"
                      href={idPageUrl(id.key, id.value)}
                      target="_blank"
                      rel="noreferrer noopener">{id.value}</a
                    >{:else}{id.value}{/if}
                  <span class="text-c-muted"> · {choiceIdOrigin(id, s.books)}</span>
                  {#if choiceStatusText(id.status)}<span class="text-c-muted">
                      · {choiceStatusText(id.status)}</span
                    >{/if}
                </div>
                {#if id.record?.length}<div class="text-c-muted">
                    Its page: {id.record.join(' / ')}
                  </div>{/if}
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-c-muted">It is:</span>
                  {#each s.books as b, i (b.uuid)}
                    <button
                      class="c-btn c-btn-secondary c-btn-sm"
                      aria-pressed={!!id.owners?.includes(b.uuid)}
                      disabled={busy || writing}
                      on:click={() => toggleBook(s, id, b.uuid)}
                      data-testid="sid-choice-book">{bookLetter(i)}</button
                    >
                  {/each}
                  <button
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={!!id.owners && id.owners.length === 0}
                    disabled={busy || writing}
                    on:click={() => choose(s, id, id.owners?.length === 0 ? null : [])}
                    data-testid="sid-choice-none">None of them</button
                  >
                </div>
              </div>
            {/each}
            <div class="flex flex-wrap items-center gap-2 text-sm">
              <input
                class="c-input min-w-0 flex-1"
                type="text"
                placeholder="Add an id: paste a link to the right edition's page"
                aria-label="A link to the right edition's page"
                value={paste[s.books[0].uuid]?.link ?? ''}
                on:input={(e) => setPaste(s.books[0].uuid, 'link', e.currentTarget.value)}
                data-testid="sid-add-link"
              />
              <select
                class="c-input"
                aria-label="The book it is"
                value={paste[s.books[0].uuid]?.owner ?? ''}
                on:change={(e) => setPaste(s.books[0].uuid, 'owner', e.currentTarget.value)}
                data-testid="sid-add-owner"
              >
                <option value="">Its book…</option>
                {#each s.books as b, i (b.uuid)}<option value={b.uuid}>{bookLetter(i)}</option
                  >{/each}
              </select>
              <button
                class="c-btn c-btn-secondary c-btn-sm"
                disabled={busy ||
                  writing ||
                  !paste[s.books[0].uuid]?.link.trim() ||
                  !paste[s.books[0].uuid]?.owner}
                on:click={() => add(s)}
                data-testid="sid-add">Add</button
              >
            </div>
          </div>
        {/each}
        {#if list.total > PAGE}
          <div class="flex items-center gap-2 text-sm">
            <button
              class="c-btn c-btn-ghost c-btn-sm"
              disabled={list.offset === 0}
              on:click={() => load(Math.max(0, (list?.offset ?? 0) - PAGE))}>Previous</button
            >
            <span
              >{n(list.offset + 1)}-{n(Math.min(list.total, list.offset + PAGE))} of {n(
                list.total
              )}</span
            >
            <button
              class="c-btn c-btn-ghost c-btn-sm"
              disabled={list.offset + PAGE >= list.total}
              on:click={() => load((list?.offset ?? 0) + PAGE)}>Next</button
            >
          </div>
        {/if}
      </div>
    {/if}
    <div class="mt-2 flex flex-wrap items-center gap-2">
      <button
        class="c-btn c-btn-primary c-btn-sm"
        disabled={busy || writing || count.chosen === 0}
        on:click={write}
        data-testid="sid-write-choices">Write my choices</button
      >
      {#if writeLine}<span class="text-sm" data-testid="sid-choices-line">{writeLine}</span>{/if}
    </div>
  </details>
{/if}
