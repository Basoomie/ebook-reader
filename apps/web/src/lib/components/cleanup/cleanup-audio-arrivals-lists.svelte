<script lang="ts">
  import ReasonChips from './cleanup-reason-chips.svelte';
  import type { CopyReason } from '$lib/cleanup/cleanup-api';
  /**
   * @license BSD-3-Clause
   * Copyright (c) 2026, ッツ Reader Authors
   * All rights reserved.
   */

  /**
   * The daily run's lists of one audiobook library, as a panel shows them (the prototype's
   * `listPanel`, `decidePanel` and tile panels). One of:
   *  - `only`: one list of the last run (the recordings by what happened to them, the plan's
   *    folders, the archives, the changes to books already in the library);
   *  - `tile` with `runId`: the books behind one of the page's four tiles, that run's own rows
   *    (the tile's number is the total of these very lists);
   *  - `ask`: a question of "Needs you". `arrivals`: the new audiobooks the run left for you;
   *    `changes`: "Your edit or the cleanup's?". A choice is only recorded; the next run carries
   *    it out.
   * A book of the library shows its Audiobookshelf cover and "Open in Audiobookshelf" (the list
   * answers carry the book's address there); a recording that is not in the library
   * yet shows "No cover yet"; a single file or an archive shows none.
   */
  import {
    ARCHIVE_STATE,
    LIBRARY_STATE,
    fieldLabel,
    fieldValue
  } from '$lib/cleanup/audio-arrivals-text';
  import {
    ARRIVAL_CHIPS,
    ASK_CARRIED,
    ASK_HINT,
    absLink,
    arrivalCard,
    changeAsks,
    changeNotes,
    folderBook,
    recordingLine,
    type ArrivalCard,
    type ChangeAsk
  } from '$lib/cleanup/audio-ask-text';
  import { AUDIO_NEEDS, AUDIO_TILE_PANELS, type AudioTile } from '$lib/cleanup/audio-run';
  import { pageAcross } from '$lib/cleanup/arrivals-text';
  import type { CleanupApi, LibraryChangeItem } from '$lib/cleanup/cleanup-api';
  import { plainWords } from '$lib/cleanup/audio-text';
  import { bytesText, n } from '$lib/cleanup/cleanup-text';
  import StepBook from './step/step-book.svelte';
  import StepFile from './step/step-file.svelte';
  import StepHint from './step/step-hint.svelte';
  import StepListView from './step/step-list-view.svelte';
  import StepQuestion from './step/step-question.svelte';

  export let api: CleanupApi;
  /** The audiobook library the rows are of (their covers are asked for there). */
  export let library = 'japanese';
  /** The run and its phase: the list is read again when it changes. */
  export let run = '';
  /** One list of the last run. */
  export let only: string | null = null;
  /** A tile's books, of the run `runId`. */
  export let tile: AudioTile['key'] | null = null;
  export let runId: number | null = null;
  /** A question of "Needs you". */
  export let ask: 'arrivals' | 'changes' | null = null;

  const PAGE = 20;
  /** What the open list's search box asks for ('' = the whole list). */
  let finding = '';
  type Row = Record<string, unknown>;

  let picked: string[] = [];
  $: list =
    ask === 'arrivals'
      ? (picked[0] ?? 'review')
      : ask === 'changes'
        ? 'library_review'
        : (only ?? 'new');
  $: chips = ask === 'arrivals' ? [ARRIVAL_CHIPS] : [];
  $: def = tile ? AUDIO_TILE_PANELS[tile] : null;

  let total: number | null = null;
  let items: Row[] = [];
  let offset = 0;
  let error = '';
  let busy = false;
  let loadedFor: string | null = null;
  let asked = 0;

  $: key = `${run}|${tile ?? ''}|${runId ?? ''}`;
  $: if (key !== loadedFor) {
    loadedFor = key;
    void load(offset);
  }

  /** Copies only: the reasons with their counts, and the one shown ('' = all). */
  let reasons: CopyReason[] = [];
  let reason = '';

  async function load(at: number, which = list) {
    const mine = ++asked;
    error = '';
    try {
      // The copies are one list, so a chip can filter and count them all.
      const copies =
        tile === 'copies'
          ? await api.finding(finding).audioArrivals('copies', at, PAGE, { run: runId, reason })
          : null;
      const r = copies
        ? {
            total: copies.total,
            items: copies.items.map((x) => ({
              ...x,
              list: x.reasonId === 'identical' ? 'identical' : 'duplicate'
            }))
          }
        : def
          ? await pageAcross(def.lists, at, PAGE, (l, o, lim) =>
              api.finding(finding).audioArrivals(l, o, lim, { run: runId })
            )
          : await api.finding(finding).audioArrivals(which, at, PAGE);
      if (mine !== asked) return;
      reasons = copies?.reasons ?? [];
      total = r.total;
      items = r.items;
      offset = at;
    } catch (err) {
      if (mine === asked) error = (err as Error).message;
    }
  }

  const s = (v: unknown) =>
    typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v);
  const num = (v: unknown) => (typeof v === 'number' ? v : 0);
  /** The list a row belongs to (a tile reads several lists as one). */
  const listOf = (it: Row) => (def ? s(it.list) : list);
  const change = (it: Row) => it as unknown as LibraryChangeItem & { absItemId?: string | null };
  /** The folder a changed book is in now: where it went once the change is made. */
  const folderNow = (c: LibraryChangeItem) =>
    c.state === 'applied' && c.folderTo ? c.folderTo : c.folderFrom;
  const coverOf = (c: LibraryChangeItem & { absItemId?: string | null }) => ({
    library,
    absItemId: c.absItemId ?? null,
    folder: folderNow(c)
  });

  /** One book's change as plain lines (the old and the new value of a field are drawn apart). */
  function changeNotesOf(it: LibraryChangeItem): string[] {
    const out: string[] = [];
    if (it.skipped) out.push(plainWords(it.skipped));
    if (it.folderTo) out.push(`Moves to ${it.folderTo}`);
    if (it.userFields.length)
      out.push(`Yours in Audiobookshelf, kept: ${it.userFields.map(fieldLabel).join(', ')}`);
    if (it.renames.length)
      out.push(
        `${it.renamesHeld ? 'Files not renamed yet' : 'Files renamed into story order'}: ${it.renames
          .slice(0, 3)
          .map((r) => `${r.from} → ${r.to}`)
          .join('; ')}${it.renames.length > 3 ? `; and ${n(it.renames.length - 3)} more` : ''}`
      );
    for (const r of it.reviews ?? []) out.push(plainWords(r.text));
    return out;
  }

  // ---- New audiobooks to look at

  $: cards = ask === 'arrivals' || list.startsWith('review') ? items.map(arrivalCard) : [];
  /** Choices made here, by item (the list of what still waits no longer has them). */
  let made: Record<number, string> = {};
  const chosenOf = (card: ArrivalCard) => made[card.id] ?? card.chosen;
  /** The card's books: the item itself, and for a better copy the library's recording beside it. */
  const sidesOf = (card: ArrivalCard) => [
    {
      side: card.side,
      title: card.folder ? folderBook(card.folder).title : card.title,
      lines: card.folder ? [folderBook(card.folder).where] : card.recordings.new.map(recordingLine),
      audio: card.folder ? { library, folder: card.folder } : null
    },
    ...card.recordings.have.map((c) => ({
      side: 'The book you have',
      title: folderBook(c.absFolder ?? '').title,
      lines: [folderBook(c.absFolder ?? '').where, recordingLine(c)],
      audio: { library, folder: c.absFolder },
      ...absLink(c)
    }))
  ];

  /** A row of a step's list about a copy: the library's book it is a copy of has the cover. */
  const copyRow = (it: Row) =>
    only !== null && ['identical', 'duplicate', 'better'].includes(listOf(it));
  const rowAudio = (it: Row) =>
    listOf(it) === 'new' && it.unit_key
      ? { library, unitKey: s(it.unit_key) }
      : copyRow(it) && it.absFolder
        ? { library, folder: s(it.absFolder) }
        : null;

  async function decide(card: ArrivalCard, decision: string, label: string | null) {
    busy = true;
    error = '';
    try {
      await api.audioArrivalsDecide(card.id, decision);
      const next = { ...made };
      if (label === null) delete next[card.id];
      else next[card.id] = label;
      made = next;
      // "Your choices" shows what is stored; the other lists keep the card with its choice.
      if (list === 'reviewed') await load(offset);
      else if (label === null)
        items = items.map((x) => (x.id === card.id ? { ...x, decision: null } : x));
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }

  // ---- Your edit or the cleanup's?

  /** Choices made here, by question. The server keeps each; it has no request that takes one back. */
  let chose: Record<string, string> = {};
  /** Questions whose buttons are shown again ("Change my choice"). */
  let reopened: Record<string, boolean> = {};
  async function choose(a: ChangeAsk, id: string, label: string) {
    busy = true;
    error = '';
    try {
      await api.audioLibraryChoice(a.bookId, a.field, id);
      chose = { ...chose, [a.key]: label };
      reopened = { ...reopened, [a.key]: false };
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

{#if def}
  <StepHint>{def.what}</StepHint>
{:else if ask}
  <StepHint>{ASK_HINT[ask === 'arrivals' ? 'a_sort' : 'a_chg']} {ASK_CARRIED}</StepHint>
{/if}
<ReasonChips
  {reasons}
  chosen={reason}
  on:choose={(e) => {
    reason = e.detail;
    void load(0);
  }}
/>
<StepListView
  {chips}
  bind:picked
  {total}
  {offset}
  pageSize={PAGE}
  {error}
  emptyText={def
    ? def.empty
    : list === 'reviewed'
      ? 'No choice waits to be carried out.'
      : ask
        ? 'Nothing waits for you here.'
        : 'This list is empty right now.'}
  testid="audio-arrivals-items"
  searchBy={['archives', 'library_reader', 'library_links'].includes(list) ? 'files' : 'books'}
  search={(q) => {
    finding = q;
    return load(0);
  }}
  on:pick={(e) => {
    total = null;
    void load(0, e.detail.id);
  }}
  on:page={(e) => void load(e.detail)}
>
  {#if ask === 'changes'}
    {#each items as it (it.id)}
      <div class="aq" data-testid="audio-library-review">
        <StepBook
          title={folderBook(folderNow(change(it))).title}
          lines={[folderBook(folderNow(change(it))).where]}
          audio={coverOf(change(it))}
          {...absLink(it)}
        />
        {#each changeAsks(change(it)) as a (a.key)}
          <p class="aq-why"><b>{a.lead}</b> {a.why}</p>
          <div class="aq-acts">
            {#if (chose[a.key] ?? a.chosen) && !reopened[a.key]}
              <span class="aq-chose" data-testid="library-choice-made"
                >Your choice: {chose[a.key] ?? a.chosen}{#if a.changeable}{' · '}
                  <button
                    type="button"
                    class="c-link"
                    disabled={busy}
                    on:click={() => (reopened = { ...reopened, [a.key]: true })}
                    >Change my choice</button
                  >{/if}</span
              >
            {:else}
              {#each a.choices as c (c.id)}
                <button
                  type="button"
                  class="c-btn c-btn-secondary c-btn-sm"
                  disabled={busy}
                  on:click={() => choose(a, c.id, c.label)}
                  data-testid="library-choice-{a.field === 'rename' || a.field === 'move'
                    ? a.field
                    : c.id}">{c.label}</button
                >
              {/each}
            {/if}
          </div>
        {/each}
        {#each changeNotes(change(it)) as note}<p class="aq-why">{note}</p>{/each}
      </div>
    {/each}
  {:else if cards.length}
    {#each cards as card (card.id)}
      {#if card.path}
        <StepFile path name={card.title} lines={[`${card.lead} ${card.why}`]} testid="audio-review">
          {#if chosenOf(card) !== null}
            <span class="aq-chose"
              >Your choice: {chosenOf(card)} ·
              <button
                type="button"
                class="c-link"
                disabled={busy}
                on:click={() => decide(card, 'clear', null)}>Change my choice</button
              ></span
            >
          {:else}
            {#each card.choices as c (c.id)}
              <button
                type="button"
                class="c-btn c-btn-secondary c-btn-sm"
                disabled={busy}
                on:click={() => decide(card, c.id, c.label)}
                data-testid="audio-arrivals-decide-{c.id}">{c.label}</button
              >
            {/each}
          {/if}
        </StepFile>
      {:else}
        <StepQuestion
          sides={sidesOf(card)}
          lead={card.lead}
          why={card.why}
          choices={card.choices}
          chosen={chosenOf(card)}
          {busy}
          testid="audio-review"
          on:choose={(e) =>
            decide(card, e.detail, card.choices.find((c) => c.id === e.detail)?.label ?? e.detail)}
          on:change={() => decide(card, 'clear', null)}
        />
      {/if}
    {/each}
  {:else}
    {#each items as it, i (i)}
      {#if listOf(it) === 'archives'}
        <StepFile
          path
          name={s(it.rel)}
          lines={[
            `${ARCHIVE_STATE[s(it.state)] ?? s(it.state)} · ${bytesText(it.size)}${
              it.entries !== null && it.entries !== undefined
                ? ` · ${n(it.entries)} entries, ${n(it.audio_entries)} audio (${bytesText(it.audio_bytes)})`
                : ''
            }${it.encoding === 'cp932' ? ' · names read as Japanese (CP932)' : ''}`,
            plainWords(s(it.detail))
          ]}
        />
      {:else if listOf(it) === 'library_changes' || listOf(it) === 'library_kept' || listOf(it) === 'library_review'}
        <StepBook
          card
          title={folderBook(folderNow(change(it))).title}
          lines={[
            folderBook(folderNow(change(it))).where,
            LIBRARY_STATE[s(it.state)] ?? s(it.state)
          ]}
          audio={coverOf(change(it))}
          {...absLink(it)}
          testid="audio-library-change"
        >
          <svelte:fragment slot="lines">
            {#each change(it).fields as f (f.field)}
              <small
                >{fieldLabel(f.field)}: <s>{fieldValue(f.from)}</s> →
                <b>{fieldValue(f.to)}</b></small
              >
            {/each}
            {#each change(it).conflicts ?? [] as f (f.field)}
              <small
                >{fieldLabel(f.field)}: yours <b>{fieldValue(f.mine)}</b> · the cleanup’s {fieldValue(
                  f.to
                )}</small
              >
            {/each}
            {#each change(it).absKept ?? [] as f (f.field)}
              <small
                >{fieldLabel(f.field)}: Audiobookshelf kept <b>{fieldValue(f.mine)}</b> · the
                cleanup’s {fieldValue(f.to)}</small
              >
            {/each}
            {#each changeNotesOf(change(it)) as line}<small>{line}</small>{/each}
          </svelte:fragment>
        </StepBook>
      {:else if listOf(it) === 'library_reader'}
        <StepFile
          path
          name={s(it.rel)}
          lines={[
            `Now ${s(it.dst)} in your downloads · ${bytesText(it.size)} · ${s(it.state) === 'done' ? 'Done' : 'Planned'}`
          ]}
        />
      {:else if listOf(it) === 'library_links'}
        <StepFile
          path
          name="{s(it.old_folder)}/{s(it.old_file)}"
          lines={[
            `→ ${s(it.new_folder)}/${s(it.new_file)}`,
            s(it.status) === 'remapped' ? 'Moved' : 'Planned'
          ]}
        />
      {:else if listOf(it) === 'plan'}
        <StepBook
          card
          title={s(it.title) || folderBook(s(it.folder)).title}
          lines={[
            s(it.folder),
            `${s(it.state) === 'built' ? 'Added' : 'Planned'} · ${n(it.files)} ${num(it.files) === 1 ? 'file' : 'files'}${
              num(it.pdfs) ? ` · ${n(it.pdfs)} ${num(it.pdfs) === 1 ? 'PDF' : 'PDFs'}` : ''
            }${it.abs_item_id ? ' · shown by Audiobookshelf' : ''}`
          ]}
          audio={{
            library,
            absItemId: s(it.abs_item_id) || null,
            folder: s(it.state) === 'built' ? s(it.folder) || null : null,
            unitKey: s(it.unit_key) || null
          }}
          {...absLink(it)}
          testid="audio-plan-row"
        />
      {:else}
        <StepBook
          card
          title={s(it.name)}
          lines={[plainWords(s(it.reason))]}
          audio={rowAudio(it)}
          {...rowAudio(it) ? absLink(it) : {}}
          testid="audio-arrival-row"
        />
      {/if}
    {/each}
  {/if}
</StepListView>
{#if tile === 'better' && total}
  <StepHint>Decide them under <b>Needs you</b>, in “{AUDIO_NEEDS.a_sort.title}”.</StepHint>
{/if}

<style>
  .aq {
    margin-bottom: 8px;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 10px;
    padding: 12px 14px;
    background: var(--c-raised);
  }
  .aq-why {
    margin-top: 10px;
    font-size: 14px;
  }
  .aq-acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 8px;
  }
  .aq-chose {
    color: var(--c-ok);
    font-size: 14px;
    font-weight: 600;
  }
  .aq-chose button {
    font-weight: 400;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  small {
    display: block;
    color: var(--c-muted);
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  small b {
    color: var(--c-text, inherit);
  }
</style>
