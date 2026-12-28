<script lang="ts">
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The question "Two editions sharing an id" (the prototype's `decidePanel` for the kind
   * "edition"): the body of its panel. Each set is one work in two or more editions that share a
   * store id: its books lettered A, B, C with their covers and lengths, each id with its page and
   * the letters of the books it may be ("None of them" too), and a box to paste the right
   * edition's link. Nothing is written until "Write your choices", which asks first.
   *
   * Opened from the step's own panel ("Waiting on you") and straight from the page's "Needs you";
   * without `status` it reads the step's status itself.
   */
  import { newestOnly } from '$lib/cleanup/list-find';
  import { onDestroy, onMount } from 'svelte';
  import type { CleanupApi } from '$lib/cleanup/cleanup-api';
  import { n } from '$lib/cleanup/cleanup-text';
  import {
    EDITIONS_ADD,
    EDITIONS_HINT,
    EDITIONS_WRITE_BUTTON,
    EDITIONS_WRITE_TITLE,
    EDITIONS_WRITE_WHAT,
    bookLetter,
    choiceWriteLine,
    editionIdLines,
    editionSide,
    idPageUrl,
    keyLabel,
    type SidChoiceId,
    type SidChoiceSet,
    type SidStatus
  } from '$lib/cleanup/shared-ids-text';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { sharedIdsChoicesCopy } from '$lib/confirm/confirm-copy';
  import StepListView from './step/step-list-view.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepPager from './step/step-pager.svelte';
  import StepPair from './step/step-pair.svelte';
  import StepTool from './step/step-tool.svelte';

  export let api: CleanupApi;
  /** The step's status, when the step's panel already has it. */
  export let status: SidStatus | null = null;
  /** The step's status after a write starts. */
  export let onStatus: (s: SidStatus) => void = () => undefined;

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  const newest = newestOnly();
  const POLL_MS = 5000;
  const library = api.libraryId;
  /** Nobody passes the status in: this panel reads it. */
  const own = status === null;

  let list: { total: number; items: SidChoiceSet[]; offset: number } | null = null;
  let error = '';
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let destroyed = false;
  /** Per set (its first book's uuid): the pasted link and the book it is. */
  let paste: Record<string, { link: string; owner: string }> = {};

  $: count = status?.choices?.count ?? { chosen: 0, sets: 0 };
  $: progress = status?.choices?.progress;
  $: writeLine = choiceWriteLine(progress);
  $: writing = progress?.phase === 'propose' || progress?.phase === 'write';

  async function readStatus() {
    clearTimeout(timer);
    try {
      status = await api.sharedIds();
    } catch (err) {
      error = (err as Error).message;
    }
    if (!destroyed)
      timer = setTimeout(
        () => void readStatus(),
        document.visibilityState === 'hidden' ? POLL_MS * 6 : POLL_MS
      );
  }

  async function load(offset = list?.offset ?? 0) {
    const fresh = newest();
    try {
      const r = await api.finding(finding).sharedIdsEditions(offset, PAGE);
      if (!fresh()) return;
      list = { ...r, offset };
      error = '';
    } catch (err) {
      if (fresh()) error = (err as Error).message;
    }
  }

  onMount(() => {
    if (own) void readStatus();
    void load(0);
  });
  onDestroy(() => {
    destroyed = true;
    clearTimeout(timer);
  });

  const booksOf = (s: SidChoiceSet) => s.books.map((b) => b.uuid);

  async function afterChoice() {
    await load();
    if (own) status = await api.sharedIds();
  }

  async function choose(s: SidChoiceSet, id: SidChoiceId, owners: string[] | null) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      await api.setSharedIdsChoice(id.key, id.value, booksOf(s), owners);
      await afterChoice();
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  /** A book's letter: adds it to the chosen books, or takes it out (none chosen = forget). */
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
      await afterChoice();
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
      const s = await api.writeSharedIdsChoices();
      status = s;
      onStatus(s);
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<div data-testid="sid-editions-body">
  <StepHint>{EDITIONS_HINT}</StepHint>
  {#if error}<p class="c-notice" role="alert">{error}</p>{/if}
  {#if list}
    <StepListView
      total={list.total}
      pageSize={PAGE}
      ownPager
      search={(q) => {
        finding = q;
        return load(0);
      }}
    >
      {#each list.items as s (booksOf(s).join(','))}
        <StepPair sides={s.books.map((b, i) => editionSide(b, i, library))} testid="sid-set">
          <div class="ed-ids">
            {#each s.ids as id (id.key + id.value)}
              <div class="ed-id" data-testid="sid-choice">
                <div class="ed-what">
                  {#if idPageUrl(id.key, id.value)}<a
                      class="c-link"
                      href={idPageUrl(id.key, id.value)}
                      target="_blank"
                      rel="noopener noreferrer"><b>{keyLabel(id.key)} {id.value}</b></a
                    >{:else}<b>{keyLabel(id.key)} {id.value}</b>{/if}
                  {#each editionIdLines(id, s.books) as line}<small>{line}</small>{/each}
                </div>
                <div class="ed-pick" role="group" aria-label="It is">
                  <span>It is:</span>
                  {#each s.books as b, i (b.uuid)}
                    <button
                      type="button"
                      class="c-btn c-btn-secondary c-btn-sm"
                      aria-pressed={!!id.owners?.includes(b.uuid)}
                      disabled={busy || writing}
                      on:click={() => toggleBook(s, id, b.uuid)}
                      data-testid="sid-choice-book">{bookLetter(i)}</button
                    >
                  {/each}
                  <button
                    type="button"
                    class="c-btn c-btn-secondary c-btn-sm"
                    aria-pressed={!!id.owners && id.owners.length === 0}
                    disabled={busy || writing}
                    on:click={() => choose(s, id, id.owners?.length === 0 ? null : [])}
                    data-testid="sid-choice-none">None of them</button
                  >
                </div>
              </div>
            {/each}
            <div class="ed-id ed-add">
              <input
                class="c-input"
                type="text"
                placeholder={EDITIONS_ADD}
                aria-label={EDITIONS_ADD}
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
                type="button"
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
        </StepPair>
      {/each}
    </StepListView>
  {:else if !error}
    <p class="ed-wait">Loading…</p>
  {/if}

  <StepTool title={EDITIONS_WRITE_TITLE} what={EDITIONS_WRITE_WHAT}>
    <svelte:fragment slot="more">
      {#if count.chosen}<p data-testid="sid-chosen">{n(count.chosen)} chosen</p>{/if}
      {#if writeLine}<p data-testid="sid-choices-line">{writeLine}</p>{/if}
    </svelte:fragment>
    <button
      type="button"
      class="c-btn c-btn-primary c-btn-sm"
      disabled={busy || writing || count.chosen === 0}
      on:click={write}
      data-testid="sid-write-choices">{writing ? 'Working…' : EDITIONS_WRITE_BUTTON}</button
    >
  </StepTool>
  {#if list && list.total > (finding ? PAGE : 0)}
    <StepPager
      total={list.total}
      offset={list.offset}
      pageSize={PAGE}
      disabled={busy}
      on:page={(e) => void load(e.detail)}
    />
  {/if}
</div>

<style>
  .ed-wait {
    color: var(--c-muted);
    font-size: 14px;
  }
  .ed-ids {
    flex: 1 1 100%;
    min-width: 0;
  }
  .ed-id {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    border-top: var(--c-border-width) solid var(--c-line);
    padding: 10px 0;
  }
  .ed-id:last-child {
    padding-bottom: 0;
  }
  .ed-what {
    flex: 1 1 220px;
    min-width: 0;
    font-size: 14px;
    overflow-wrap: anywhere;
  }
  .ed-what small {
    display: block;
    margin-top: 2px;
    color: var(--c-muted);
    font-size: 13px;
  }
  .ed-pick {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .ed-pick span {
    color: var(--c-muted);
    font-size: 13px;
  }
  .ed-add input {
    flex: 1 1 220px;
    min-width: 0;
  }
</style>
