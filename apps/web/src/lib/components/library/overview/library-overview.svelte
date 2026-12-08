<script lang="ts">
  import { termNameParts } from '$lib/library/tag-terms';
  import { onDestroy } from 'svelte';
  import { startDayHoursForTracker$ } from '$lib/data/store';
  import { getDateKey } from '$lib/functions/statistic-util';
  import type { LibraryApi, OverviewAnswer, OverviewCounts } from '$lib/library/api';
  import { readingPace, timeToRead, type ReadingPace } from '$lib/library/overview-pace';
  import {
    DEFAULT_OVERVIEW_LEVEL_BOOKS,
    DEFAULT_OVERVIEW_PACE_DAYS,
    libraryOverviewAuthorSort$,
    libraryOverviewGenreSort$,
    libraryOverviewSections$,
    moveSection,
    normalizeSections,
    OVERVIEW_SECTION_NAMES,
    overviewLevelBooks$,
    overviewPaceDays$,
    setSectionHidden,
    settingNumber,
    type OverviewSort
  } from '$lib/library/overview-settings';
  import {
    charsEn,
    charsJa,
    countRows,
    fmt,
    monthLabel,
    share,
    shareRows,
    stateLabel
  } from '$lib/library/overview-text';
  import { logger } from '$lib/data/logger';
  import { statsApi } from '$lib/sync/sync-service';
  import OverviewBars from './overview-bars.svelte';
  import OverviewFinishedDialog from './overview-finished-dialog.svelte';
  import OverviewSeriesDialog from './overview-series-dialog.svelte';
  import type { OverviewPartway } from '$lib/library/overview';
  import { dialogManager } from '$lib/data/dialog-manager';
  import type { BarRow } from '$lib/library/overview-text';
  import { tick } from 'svelte';

  /**
   * The Library's Overview tab (docs/design/library-overview.md): what the library holds next
   * to what you have read. Counted by the server for every library at once; `libraryId` ('' =
   * all) picks one. In a collection (`filter`) only its books count. Offline: the last answer
   * this device got, said so.
   */
  export let api: LibraryApi | undefined;
  export let offline: boolean;
  /** '' = every library. */
  export let libraryId: string;
  export let libraryNames: Map<string, string>;
  /** A collection's books (its search and/or list); null = the whole library. */
  export let filter: { scope?: string; collection?: string } | null;
  /** The Library address of a search (inside the collection, with the picked library). */
  export let hrefFor: (query: string) => string;
  /** The Library's Series / Authors tabs, and Next in your series. */
  export let seriesHref: string;
  export let authorsHref: string;
  export let nextHref: string;
  /** Edit mode (the page's Edit / Done button). */
  export let editing = false;
  /** Back to this page: where it was scrolled to (once the figures are shown). */
  export let restoreY: number | null = null;

  const STORE_KEY = 'libraryOverviewLast';

  let answer: OverviewAnswer | null = null;
  /** When the answer shown was counted (ms); set when it is this device's saved copy. */
  let savedAt: number | null = null;
  let loading = false;
  let error = '';
  let controller: AbortController | undefined;
  let pace: ReadingPace | null = null;
  let loadedKey = '';
  let paceRead = false;
  let restored = false;

  $: scopeKey = filter ? `${filter.collection ?? ''}|${filter.scope ?? ''}` : '';
  $: requestKey = `${offline ? 'off' : api ? 'on' : 'wait'}|${scopeKey}`;
  // Online without the server's client yet: wait for it (never show a saved copy as current).
  $: if (requestKey !== loadedKey && (api || offline)) void load(requestKey);

  $: sections = normalizeSections($libraryOverviewSections$);
  $: shown = sections.filter((s) => !s.hidden);
  $: data = answer ? (libraryId ? (answer.byLibrary[libraryId] ?? null) : answer.all) : null;
  $: paceDays = settingNumber($overviewPaceDays$, DEFAULT_OVERVIEW_PACE_DAYS, 3650);
  $: levelBooks = settingNumber($overviewLevelBooks$, DEFAULT_OVERVIEW_LEVEL_BOOKS, 1000);
  $: void loadPace(paceDays, $startDayHoursForTracker$);

  function saved(): Record<string, { at: number; answer: OverviewAnswer }> {
    try {
      return JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
    } catch {
      return {};
    }
  }

  function keep(key: string, value: OverviewAnswer) {
    try {
      // The whole library and up to 5 collections.
      const all = saved();
      delete all[key];
      const entries = Object.entries(all).slice(-5);
      localStorage.setItem(
        STORE_KEY,
        JSON.stringify(Object.fromEntries([...entries, [key, { at: Date.now(), answer: value }]]))
      );
    } catch {
      // Storage full or off: the next visit asks again.
    }
  }

  async function load(key: string) {
    loadedKey = key;
    controller?.abort();
    error = '';
    if (offline || !api) {
      // Offline: the last answer this device got for this scope, said so.
      const last = saved()[scopeKey];
      answer = last?.answer ?? null;
      savedAt = last?.at ?? null;
      return;
    }
    const mine = new AbortController();
    controller = mine;
    loading = answer === null;
    try {
      const got = await api.overview(filter ?? {}, { signal: mine.signal });
      if (mine.signal.aborted) return;
      answer = got;
      savedAt = null;
      keep(scopeKey, got);
    } catch (err) {
      if (mine.signal.aborted) return;
      const last = saved()[scopeKey];
      if (last) {
        answer = last.answer;
        savedAt = last.at;
      }
      error = `Couldn't count the library: ${(err as Error).message}`;
    } finally {
      if (controller === mine) loading = false;
    }
  }

  async function loadPace(days: number, startHours: number) {
    try {
      const entries = await statsApi().allEntries();
      pace = readingPace(entries, days, getDateKey(startHours));
    } catch (err) {
      // Stats must never break the page: the line is just left out.
      logger.warn(`Overview: no reading pace: ${(err as Error).message}`);
      pace = null;
    } finally {
      paceRead = true;
    }
  }

  // Back to the Overview: the place it was left, once everything above it is drawn.
  $: if (restoreY !== null && !restored && data && paceRead) {
    restored = true;
    const y = restoreY;
    void tick().then(() => window.scrollTo(0, y));
  }

  /** A red bar: the finished books it counts, in a popup. */
  function openFinished(
    rows: BarRow[],
    index: number,
    name: (label: string) => string,
    of: string
  ) {
    const row = rows[index];
    if (!api || !row || row.finishedIds.length === 0 || !data) return;
    void dialogManager.open(OverviewFinishedDialog, {
      title: `Finished: ${name(row.label)}`,
      subtitle: `${pluralBooks(row.finished)}, the most recently finished first · ${share(
        row.finished,
        row.books
      )} of ${of}`,
      ids: row.finishedIds,
      note: (id: string) => stateLabel(data?.bookStates[id]),
      api
    });
  }

  $: canOpen = !!api && !offline;

  function seriesTip(p: OverviewPartway, open: boolean) {
    const lines = [
      `${p.finished} of ${p.total} volumes finished`,
      `${p.total - p.finished} more here`
    ];
    if (open) lines.push('Click to see them');
    return lines.join('\n');
  }

  function monthTip(m: OverviewCounts['months'][number], open: boolean) {
    const lines = [`${m.key}: ${fmt(m.added)} added`, `${fmt(m.opened)} opened since`];
    if (open) lines.push('Click to see them');
    return lines.join('\n');
  }

  /** A series' books in order; the ones you haven't finished greyed. */
  function openSeries(p: OverviewPartway) {
    if (!api || !data) return;
    const states = data.bookStates;
    void dialogManager.open(OverviewFinishedDialog, {
      title: p.name,
      subtitle: `${p.finished} of ${p.total} finished · the ones you haven't finished are greyed`,
      ids: p.bookIds,
      note: (id: string) => stateLabel(states[id]),
      dim: (id: string) => states[id]?.state !== 'finished',
      numbered: true,
      footer: { href: hrefFor(p.query), text: 'Open the series in the Library →' },
      api
    });
  }

  /** A month's books you have opened since, the most recently read first. */
  function openMonth(m: OverviewCounts['months'][number]) {
    if (!api || !data) return;
    const states = data.bookStates;
    const [y, mo] = m.key.split('-').map(Number);
    const name = new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC'
    });
    void dialogManager.open(OverviewFinishedDialog, {
      title: `Opened: added in ${name}`,
      subtitle: `${fmt(m.opened)} of the ${pluralBooks(m.added)} added that month, the most recently read first`,
      ids: m.openedIds,
      note: (id: string) => stateLabel(states[id]),
      api
    });
  }

  /** Started, Partway and Caught up as lists of series. */
  function openSeriesList(which: 'started' | 'partway' | 'caught') {
    if (!data) return;
    const list = data.startedSeries.filter((s) =>
      which === 'started' ? true : which === 'partway' ? !s.caughtUp : s.caughtUp
    );
    const label = { started: 'Started', partway: 'Partway', caught: 'Caught up' }[which];
    const what = {
      started: 'Every series you have opened',
      partway: 'Started, not caught up',
      caught: 'Their last volume here is finished'
    }[which];
    void dialogManager.open(OverviewSeriesDialog, {
      title: `${label}: ${fmt(list.length)} series`,
      subtitle: `${what} · the most recently read first · a bar shows that series' books`,
      series: list,
      hrefFor,
      openSeries
    });
  }

  /** Next volume waiting as its books. */
  function openNext() {
    if (!api || !data) return;
    const states = data.bookStates;
    void dialogManager.open(OverviewFinishedDialog, {
      title: `Next volume waiting: ${fmt(data.nextIds.length)}`,
      subtitle: 'The next volume of each series you are reading, as on Home',
      ids: data.nextIds,
      note: (id: string) => stateLabel(states[id]),
      footer: { href: nextHref, text: 'See them in the Library →' },
      api
    });
  }

  $: seriesFigs = data
    ? [
        {
          id: 'started',
          label: 'Started',
          count: data.seriesStarted,
          open: () => openSeriesList('started')
        },
        {
          id: 'partway',
          label: 'Partway',
          count: data.seriesPartway,
          open: () => openSeriesList('partway')
        },
        {
          id: 'caught',
          label: 'Caught up',
          count: data.seriesCaughtUp,
          open: () => openSeriesList('caught')
        },
        { id: 'next', label: 'Next volume waiting', count: data.nextWaiting, open: openNext }
      ]
    : [];

  function countedLabel(ms: number) {
    const d = new Date(ms);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  onDestroy(() => controller?.abort());

  function setSort(store: typeof libraryOverviewGenreSort$, value: OverviewSort) {
    store.next(value);
  }

  function move(index: number, by: number) {
    libraryOverviewSections$.next(moveSection(sections, index, by));
  }

  function toggle(index: number) {
    libraryOverviewSections$.next(setSectionHidden(sections, index, !sections[index].hidden));
  }

  function pluralBooks(n: number) {
    return `${fmt(n)} ${n === 1 ? 'book' : 'books'}`;
  }

  /** A format's name; a term named by both labels shows the second one muted after it. */
  function formatName(label: string) {
    return termNameParts(label)?.[0] ?? (label || 'no format');
  }
  function formatAlt(label: string) {
    return termNameParts(label)?.[1] ?? '';
  }

  function formatsTotal(list: OverviewCounts['textFormats']) {
    return list.reduce((n, f) => n + f.books, 0);
  }

  $: textBooks = data ? formatsTotal(data.textFormats) : 0;
  $: pictureBooks = data ? formatsTotal(data.pictureFormats) : 0;
  $: levelRows = data
    ? countRows(data.levels, {
        what: (l) => `Level ${l}`,
        ofWhat: 'the books with a level',
        booksInSection: data.levelKnown,
        finishedAll: data.finished
      })
    : [];
  $: lengthRows = data
    ? countRows(data.lengths, {
        what: (l) => `${l} characters`,
        ofWhat: 'the books with a count',
        booksInSection: data.counted,
        finishedAll: data.finished
      })
    : [];
  $: genreRows = data
    ? shareRows(
        [...data.genres].sort((a, b) =>
          $libraryOverviewGenreSort$ === 'read'
            ? b.finished - a.finished || b.books - a.books
            : b.books - a.books || b.finished - a.finished
        ),
        data.books,
        data.finished
      )
    : [];
  $: authorRows = data
    ? countRows(
        $libraryOverviewAuthorSort$ === 'read' ? data.authorsByFinished : data.authorsByBooks,
        {
          what: (l) => l,
          ofWhat: 'the books',
          booksInSection: data.books,
          finishedAll: data.finished
        }
      )
    : [];
  $: monthMax = data ? Math.max(1, ...data.months.map((m) => m.added)) : 1;
  $: exampleQuery = data
    ? (data.yourBand !== null
        ? data.levels[data.yourBand]
        : [...data.levels].sort((a, b) => b.books - a.books)[0]
      ).query
    : '';
</script>

<div class="ov" data-testid="library-overview">
  {#if editing}
    <p class="ov-note pt-5 pb-3">
      Choose which sections the Overview shows and their order. Kept on this device only, like
      Home's rows.
    </p>
    <ul class="flex flex-col gap-2" data-testid="overview-edit-list">
      {#each sections as section, i (section.id)}
        <li class="ov-edit-row" class:ov-off={section.hidden} data-testid="overview-edit-row">
          <span class="min-w-0 grow font-medium">
            {OVERVIEW_SECTION_NAMES[section.id]}
            {#if section.hidden}<span class="text-sm font-normal text-c-muted"> (hidden)</span>{/if}
          </span>
          <button
            type="button"
            class="c-btn c-btn-ghost c-btn-icon"
            aria-label="Move {OVERVIEW_SECTION_NAMES[section.id]} up"
            disabled={i === 0}
            on:click={() => move(i, -1)}>↑</button
          >
          <button
            type="button"
            class="c-btn c-btn-ghost c-btn-icon"
            aria-label="Move {OVERVIEW_SECTION_NAMES[section.id]} down"
            disabled={i === sections.length - 1}
            on:click={() => move(i, 1)}>↓</button
          >
          <button
            type="button"
            class="c-btn c-btn-secondary c-btn-sm px-3"
            data-testid="overview-edit-toggle"
            on:click={() => toggle(i)}>{section.hidden ? 'Show' : 'Hide'}</button
          >
        </li>
      {/each}
    </ul>
  {:else if loading && !data}
    <p class="ov-note py-8">Counting the library…</p>
  {:else if !answer}
    <p class="c-notice mt-6" role="alert" data-testid="overview-error">
      {error ||
        (offline
          ? 'The Overview is counted by the server. It shows here once the server can be reached.'
          : 'Counting the library…')}
    </p>
  {:else if !data || data.books === 0}
    <p class="ov-empty" data-testid="overview-empty">
      No books in {libraryId ? (libraryNames.get(libraryId) ?? 'this library') : 'the library'} yet.
    </p>
  {:else}
    {#if savedAt !== null}
      <p class="ov-note pt-4" data-testid="overview-saved">
        {offline ? 'Offline: as' : 'As'} counted on {new Date(savedAt).toLocaleString()}.
        {#if error}{error}{/if}
      </p>
    {/if}
    {#if shown.length === 0}
      <p class="ov-empty">Every section is hidden. Use "Edit" to show some.</p>
    {/if}
    {#each shown as section, i (section.id)}
      {#if section.id === 'totals'}
        <section
          class="ov-sec"
          class:ov-first={i === 0}
          aria-label="Totals"
          data-testid="overview-totals"
        >
          <div class="ov-tiles">
            {#if textBooks > 0}
              <a
                class="ov-tile c-focus"
                href={hrefFor(pictureBooks > 0 ? '-tag:=マンガ,画像のみ' : '')}
                data-testid="overview-tile-books"
              >
                <span class="ov-tile-k">Books</span>
                <span class="ov-tile-v">{fmt(textBooks)}</span>
                <span class="ov-formats" data-testid="overview-formats">
                  {#each data.textFormats as f}
                    <span class="ov-format"
                      ><span class="ov-format-n"
                        >{formatName(f.label)}{#if formatAlt(f.label)}<span
                            class="ov-format-alt ml-1.5">{formatAlt(f.label)}</span
                          >{/if}</span
                      ><span class="ov-format-c">{fmt(f.books)}</span></span
                    >
                  {/each}
                </span>
              </a>
            {/if}
            {#if pictureBooks > 0}
              <a
                class="ov-tile c-focus"
                href={hrefFor('tag:=マンガ,画像のみ')}
                data-testid="overview-tile-pictures"
              >
                <span class="ov-tile-k">Manga and picture books</span>
                <span class="ov-tile-v">{fmt(pictureBooks)}</span>
                <span class="ov-formats" data-testid="overview-formats">
                  {#each data.pictureFormats as f}
                    <span class="ov-format"
                      ><span class="ov-format-n"
                        >{formatName(f.label)}{#if formatAlt(f.label)}<span
                            class="ov-format-alt ml-1.5">{formatAlt(f.label)}</span
                          >{/if}</span
                      ><span class="ov-format-c">{fmt(f.books)}</span></span
                    >
                  {/each}
                </span>
              </a>
            {/if}
            <a class="ov-tile c-focus" href={seriesHref} data-testid="overview-tile-series">
              <span class="ov-tile-k">Series</span>
              <span class="ov-tile-v">{fmt(data.series)}</span>
              <span class="ov-tile-s">Opens the Series tab</span>
            </a>
            <a class="ov-tile c-focus" href={authorsHref} data-testid="overview-tile-authors">
              <span class="ov-tile-k">Authors</span>
              <span class="ov-tile-v">{fmt(data.authors)}</span>
              <span class="ov-tile-s">Opens the Authors tab</span>
            </a>
            <div class="ov-tile" data-testid="overview-tile-chars">
              <span class="ov-tile-k">Characters</span>
              <span class="ov-tile-v">{charsJa(data.chars)}</span>
              <span class="ov-tile-s"
                >{charsEn(data.chars)}{#if data.counted < data.books}, {pluralBooks(data.counted)} counted{/if}</span
              >
            </div>
            <a
              class="ov-tile ov-mine c-focus"
              href={hrefFor('status:completed')}
              data-testid="overview-tile-finished"
            >
              <span class="ov-tile-k">You've finished</span>
              <span class="ov-tile-v">{fmt(data.finished)}</span>
              <span class="ov-tile-s"
                >{share(data.finished, data.books)} of these books · {fmt(data.reading)} reading now</span
              >
            </a>
          </div>
        </section>
      {:else if section.id === 'pace'}
        {#if pace && data.unreadChars > 0}
          <section
            class="ov-sec ov-slim"
            class:ov-first={i === 0}
            aria-label="At your pace"
            data-testid="overview-pace"
          >
            <div class="c-stats-card ov-pace">
              <span class="ov-pace-k">At your pace</span>
              <p>
                Reading as you have these {paceDays} days ({fmt(pace.charsPerHour)} characters an hour,
                {Math.round(pace.secondsPerDay / 60)} min a day), every unread book here would take
                <b>{timeToRead(data.unreadChars, pace)}</b>{#if data.unreadCharsAtLevel > 0}. Just
                  the unread books at your level: <b>{timeToRead(data.unreadCharsAtLevel, pace)}</b
                  >{/if}.
              </p>
            </div>
          </section>
        {/if}
      {:else if section.id === 'level'}
        <section class="ov-sec" class:ov-first={i === 0} aria-labelledby="ov-level">
          <div class="ov-head">
            <div>
              <h2 id="ov-level" class="ov-h2">At your level</h2>
              <p class="ov-sub">
                {#if data.levelKnown > 0}
                  Natively level, for the {pluralBooks(data.levelKnown)} that have one ({share(
                    data.levelKnown,
                    data.books
                  )} of the books).
                  {#if data.yourLevel !== null}
                    Your last {levelBooks} finished books sit around level {data.yourLevel}.
                  {:else}
                    Your level shows once you've finished 5 books that have one.
                  {/if}
                {:else}
                  No book here has a Natively level.
                {/if}
              </p>
            </div>
            {#if data.levelKnown > 0}<div class="ov-legend">
                <span><span class="ov-key ov-key-lib" />In the library</span>
                <span><span class="ov-key ov-key-fin" />You've finished</span>
              </div>{/if}
          </div>
          {#if data.levelKnown > 0}
            <OverviewBars
              rows={levelRows}
              heads={['Natively level', 'In the library', "You've finished"]}
              {hrefFor}
              mark={data.yourBand}
              markLabel="your level"
              testid="overview-level"
              canOpen={!!api && !offline}
              on:open={(e) =>
                openFinished(levelRows, e.detail, (l) => `level ${l}`, "this level's books")}
            />
            <p class="ov-hint">
              A row's name opens the Library with that search, e.g. <code>{exampleQuery}</code>.
              Point at a bar, or tap it, for its details.
            </p>
          {/if}
        </section>
      {:else if section.id === 'length'}
        <section class="ov-sec" class:ov-first={i === 0} aria-labelledby="ov-length">
          <div class="ov-head">
            <div>
              <h2 id="ov-length" class="ov-h2">Length</h2>
              <p class="ov-sub">
                {#if data.counted > 0}
                  Characters per book, the {pluralBooks(data.counted)} with a count.
                {:else}
                  No book here has a character count, so there is nothing to show.
                {/if}
              </p>
            </div>
            {#if data.counted > 0}<div class="ov-legend">
                <span><span class="ov-key ov-key-lib" />In the library</span>
                <span><span class="ov-key ov-key-fin" />You've finished</span>
              </div>{/if}
          </div>
          {#if data.counted > 0}
            <OverviewBars
              rows={lengthRows}
              heads={['Characters', 'In the library', "You've finished"]}
              {hrefFor}
              testid="overview-length"
              canOpen={!!api && !offline}
              on:open={(e) =>
                openFinished(lengthRows, e.detail, (l) => `${l} characters`, "this length's books")}
            />
          {/if}
        </section>
      {:else if section.id === 'genres'}
        <section class="ov-sec" class:ov-first={i === 0} aria-labelledby="ov-genres">
          <div class="ov-head">
            <div>
              <h2 id="ov-genres" class="ov-h2">Genres</h2>
              <p class="ov-sub">
                {#if data.genres.length === 0}
                  No book here has a genre.
                {:else}
                  {$libraryOverviewGenreSort$ === 'read'
                    ? "The genres you've finished the most books in."
                    : 'The genres with the most books here.'}
                  Each genre's share of the books against its share of your finished books (a book can
                  have several genres). ▲ marks a genre you read more than you own.
                {/if}
              </p>
            </div>
            {#if data.genres.length > 0}
              <div class="ov-tools">
                <div class="ov-legend">
                  <span><span class="ov-key ov-key-lib" />Share of the books</span>
                  <span><span class="ov-key ov-key-fin" />Share of your reading</span>
                </div>
                <div class="c-stats-seg" role="group" aria-label="Order genres by">
                  <button
                    type="button"
                    aria-pressed={$libraryOverviewGenreSort$ !== 'read'}
                    data-testid="overview-genres-books"
                    on:click={() => setSort(libraryOverviewGenreSort$, 'books')}>Most books</button
                  >
                  <button
                    type="button"
                    aria-pressed={$libraryOverviewGenreSort$ === 'read'}
                    data-testid="overview-genres-read"
                    on:click={() => setSort(libraryOverviewGenreSort$, 'read')}
                    >Most you've read</button
                  >
                </div>
              </div>
            {/if}
          </div>
          {#if data.genres.length > 0}
            <OverviewBars
              rows={genreRows}
              heads={['Genre', 'Share of the books', 'Share of your reading']}
              caps={['Library', 'Your reading']}
              {hrefFor}
              testid="overview-genres"
              canOpen={!!api && !offline}
              on:open={(e) => openFinished(genreRows, e.detail, (l) => l, "this genre's books")}
            />
          {/if}
        </section>
      {:else if section.id === 'series'}
        <section class="ov-sec" class:ov-first={i === 0} aria-labelledby="ov-series">
          <div class="ov-head">
            <div>
              <h2 id="ov-series" class="ov-h2">Series</h2>
              <p class="ov-sub">Series you've opened, and how far you are in each.</p>
            </div>
          </div>
          <div class="c-stats-card ov-card" data-testid="overview-series">
            <div class="ov-figs">
              {#each seriesFigs as f (f.id)}
                {#if canOpen && f.count > 0}
                  <button
                    type="button"
                    class="ov-fig ov-fig-open c-focus"
                    data-testid="overview-fig-{f.id}"
                    on:click={f.open}
                    ><span class="ov-fig-v">{fmt(f.count)}</span><span class="ov-fig-k"
                      >{f.label} ›</span
                    ></button
                  >
                {:else}
                  <div class="ov-fig" data-testid="overview-fig-{f.id}">
                    <span class="ov-fig-v">{fmt(f.count)}</span><span class="ov-fig-k"
                      >{f.label}</span
                    >
                  </div>
                {/if}
              {/each}
            </div>
            {#if data.partway.length > 0}
              <div class="ov-list-k">Partway, most recently read first</div>
              {#each data.partway as p (p.library + p.name)}
                <div class="ov-srow">
                  <a class="ov-sname c-focus" href={hrefFor(p.query)}>{p.name}</a>
                  {#if canOpen}
                    <button
                      type="button"
                      class="ov-hit ov-open"
                      aria-label="{p.finished} of {p.total} volumes finished. Show the books of {p.name}"
                      data-testid="overview-series-bar"
                      on:click={() => openSeries(p)}
                    >
                      <span class="ov-track"
                        ><span
                          class="ov-fill ov-fin"
                          style:width="{p.total ? (p.finished / p.total) * 100 : 0}%"
                        /></span
                      >
                      <span class="ov-tip" aria-hidden="true">{seriesTip(p, true)}</span>
                    </button>
                  {:else}
                    <span
                      class="ov-hit"
                      tabindex="0"
                      role="img"
                      aria-label="{p.finished} of {p.total} volumes finished, {p.total -
                        p.finished} more here"
                    >
                      <span class="ov-track"
                        ><span
                          class="ov-fill ov-fin"
                          style:width="{p.total ? (p.finished / p.total) * 100 : 0}%"
                        /></span
                      >
                      <span class="ov-tip" aria-hidden="true">{seriesTip(p, false)}</span>
                    </span>
                  {/if}
                  <span class="ov-sof">{p.finished} of {p.total}</span>
                </div>
              {/each}
            {:else}
              <p class="ov-note px-4 py-3">
                {data.seriesStarted === 0
                  ? "You haven't started a series here yet."
                  : "You're caught up on every series you've started."}
              </p>
            {/if}
          </div>
        </section>
      {:else if section.id === 'arrivals'}
        <section class="ov-sec" class:ov-first={i === 0} aria-labelledby="ov-arrivals">
          <div class="ov-head">
            <div>
              <h2 id="ov-arrivals" class="ov-h2">Arrivals</h2>
              <p class="ov-sub">Books added each month, the last 12 months.</p>
            </div>
          </div>
          <div class="c-stats-card ov-card" data-testid="overview-arrivals">
            <div class="ov-cols">
              {#each data.months as m, mi (m.key)}
                <div class="ov-col" class:ov-now={mi === data.months.length - 1}>
                  <span class="ov-col-n">{fmt(m.added)}</span>
                  {#if canOpen && m.opened > 0}
                    <button
                      type="button"
                      class="ov-col-b ov-hit ov-open"
                      aria-label="{m.key}: {fmt(m.added)} added, {fmt(
                        m.opened
                      )} opened since. Show them"
                      data-testid="overview-month-open"
                      style:height="{Math.max(2, Math.round((m.added / monthMax) * 150))}px"
                      on:click={() => openMonth(m)}
                    >
                      <span class="ov-tip" aria-hidden="true">{monthTip(m, true)}</span>
                    </button>
                  {:else}
                    <span
                      class="ov-col-b ov-hit"
                      tabindex="0"
                      role="img"
                      aria-label="{m.key}: {fmt(m.added)} added, {fmt(m.opened)} opened since"
                      style:height="{m.added > 0
                        ? Math.max(2, Math.round((m.added / monthMax) * 150))
                        : 0}px"
                    >
                      <span class="ov-tip" aria-hidden="true">{monthTip(m, false)}</span>
                    </span>
                  {/if}
                </div>
              {/each}
            </div>
            <div class="ov-col-m">
              {#each data.months as m (m.key)}
                <a class="c-focus" href={hrefFor(m.query)}>{monthLabel(m.key)}</a>
              {/each}
            </div>
          </div>
        </section>
      {:else if section.id === 'authors'}
        <section class="ov-sec" class:ov-first={i === 0} aria-labelledby="ov-authors">
          <div class="ov-head">
            <div>
              <h2 id="ov-authors" class="ov-h2">Authors</h2>
              <p class="ov-sub">
                {$libraryOverviewAuthorSort$ === 'read'
                  ? "The authors you've finished the most books by, with what else of theirs is here."
                  : 'The authors with the most books here; a book with two authors counts for both.'}
              </p>
            </div>
            <div class="c-stats-seg" role="group" aria-label="Order authors by">
              <button
                type="button"
                aria-pressed={$libraryOverviewAuthorSort$ !== 'read'}
                data-testid="overview-authors-books"
                on:click={() => setSort(libraryOverviewAuthorSort$, 'books')}>Most books</button
              >
              <button
                type="button"
                aria-pressed={$libraryOverviewAuthorSort$ === 'read'}
                data-testid="overview-authors-read"
                on:click={() => setSort(libraryOverviewAuthorSort$, 'read')}
                >Most you've read</button
              >
            </div>
          </div>
          {#if authorRows.length > 0}
            <OverviewBars
              rows={authorRows}
              heads={['Author', 'In the library', "You've finished"]}
              {hrefFor}
              testid="overview-authors"
              canOpen={!!api && !offline}
              on:open={(e) => openFinished(authorRows, e.detail, (l) => l, 'their books here')}
            />
          {:else}
            <p class="ov-note pt-3">You haven't finished a book by any author here yet.</p>
          {/if}
        </section>
      {/if}
    {/each}
    <p class="ov-foot" data-testid="overview-foot">
      Counted {countedLabel(answer.countedAt ?? savedAt ?? Date.now())} · counted again when the library
      or your reading changes
    </p>
  {/if}
</div>

<style>
  .ov-note {
    color: var(--c-muted);
    font-size: 0.84375rem;
  }

  .ov-empty {
    margin-top: 1.75rem;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 0.625rem;
    padding: 1.5rem;
    background-color: var(--c-raised);
    color: var(--c-muted);
    text-align: center;
  }

  .ov-sec {
    margin-top: 2.5rem;
  }

  .ov-sec.ov-slim {
    margin-top: 0.875rem;
  }

  .ov-sec.ov-first {
    margin-top: 1.5rem;
  }

  .ov-head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    border-bottom: 1px solid var(--c-line);
    padding-bottom: 0.625rem;
  }

  .ov-h2 {
    margin: 0;
    font-family: 'Shippori Mincho', 'Noto Serif JP', serif;
    font-size: 1.5rem;
    font-weight: 700;
  }

  .ov-sub {
    max-width: 45rem;
    margin: 0.125rem 0 0;
    color: var(--c-muted);
    font-size: 0.84375rem;
  }

  .ov-hint {
    margin: 0.5rem 0.125rem 0;
    color: var(--c-muted);
    font-size: 0.78125rem;
  }

  code {
    border-radius: 0.375rem;
    padding: 0.0625rem 0.375rem;
    background-color: var(--c-soft-bg);
    font-size: 0.75rem;
  }

  .ov-tools {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.625rem 1rem;
  }

  .ov-legend {
    display: flex;
    gap: 1rem;
    color: var(--c-muted);
    font-size: 0.78125rem;
  }

  .ov-key {
    display: inline-block;
    width: 0.625rem;
    height: 0.625rem;
    margin-right: 0.375rem;
    border-radius: 0.125rem;
    vertical-align: -0.0625rem;
  }

  .ov-key-lib {
    background-color: var(--c-fill);
  }

  .ov-key-fin {
    background-color: var(--c-seal);
  }

  .ov-tiles {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(10.5rem, 1fr));
    gap: 0.75rem;
  }

  .ov-tile {
    display: flex;
    flex-direction: column;
    gap: 0.125rem;
    min-width: 0;
    border: var(--c-border-width) solid var(--c-line);
    border-radius: 0.625rem;
    padding: 0.875rem 1rem;
    background-color: var(--c-raised);
    color: var(--c-ink);
  }

  a.ov-tile:hover {
    border-color: var(--c-link);
  }

  .ov-tile-k {
    color: var(--c-muted);
    font-size: 0.75rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  .ov-tile-v {
    font-family: 'Shippori Mincho', 'Noto Serif JP', serif;
    font-size: 1.875rem;
    font-weight: 700;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
  }

  /* One line per format: the name (the other label muted), the count at the right. */
  .ov-formats {
    display: flex;
    flex-direction: column;
    gap: 1px;
    margin-top: 2px;
    font-size: 12px;
    line-height: 1.35;
    color: var(--c-muted);
  }
  .ov-format {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
  }
  /* The name never shrinks; only the muted other label is cut when the tile is narrow. */
  .ov-format-n {
    display: flex;
    align-items: baseline;
    min-width: 0;
    flex: 1;
    white-space: nowrap;
  }
  .ov-format-alt {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 11px;
    opacity: 0.75;
  }
  .ov-format-c {
    flex: none;
    font-variant-numeric: tabular-nums;
  }
  .ov-tile-s {
    color: var(--c-muted);
    font-size: 0.78125rem;
  }

  .ov-mine {
    border-color: var(--c-seal);
  }

  .ov-mine .ov-tile-k {
    color: var(--c-seal);
  }

  .ov-pace {
    display: flex;
    align-items: baseline;
    gap: 0.875rem;
    padding: 0.875rem 1.125rem;
  }

  .ov-pace-k {
    color: var(--c-seal);
    font-size: 0.75rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    white-space: nowrap;
  }

  .ov-pace p {
    margin: 0;
  }

  .ov-card {
    margin-top: 0.875rem;
  }

  .ov-figs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    border-bottom: 1px solid var(--c-line);
  }

  .ov-fig {
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--c-line);
    padding: 0.875rem 1rem;
    color: var(--c-ink);
  }

  .ov-fig:last-child {
    border-right: 0;
  }

  .ov-fig-open {
    border-top: 0;
    border-bottom: 0;
    border-left: 0;
    background: none;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .ov-open {
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    cursor: pointer;
  }

  .ov-fig-open:hover,
  a.ov-fig:hover {
    background-color: var(--c-tint);
  }

  .ov-fig-v {
    font-family: 'Shippori Mincho', 'Noto Serif JP', serif;
    font-size: 1.5rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  .ov-fig-k {
    color: var(--c-muted);
    font-size: 0.78125rem;
  }

  .ov-list-k {
    padding: 0.75rem 1.125rem 0.25rem;
    color: var(--c-muted);
    font-size: 0.75rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  .ov-srow {
    display: grid;
    grid-template-columns: minmax(0, 22rem) minmax(0, 1fr) 5.5rem;
    gap: 1rem;
    align-items: center;
    min-height: 2.875rem;
    border-top: 1px solid var(--c-line);
    padding: 0 1.125rem;
  }

  .ov-srow:first-of-type {
    border-top: 0;
  }

  .ov-sname {
    display: inline-flex;
    align-items: center;
    min-height: var(--c-btn-h-sm);
    overflow: hidden;
    color: var(--c-link);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ov-sof {
    color: var(--c-muted);
    font-size: 0.8125rem;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }

  /* Bars and their details: as overview-bars.svelte. */
  .ov-hit {
    position: relative;
    display: flex;
    flex: 1;
    align-items: center;
    min-width: 0;
    height: 1.75rem;
    outline: none;
  }

  .ov-hit:focus-visible {
    outline: 2px solid var(--c-link);
    outline-offset: 2px;
    border-radius: 0.25rem;
  }

  .ov-track {
    flex: 1;
    min-width: 0;
    height: 0.625rem;
    overflow: hidden;
    border-radius: 0.1875rem;
    background-color: var(--c-track);
  }

  .ov-fill {
    display: block;
    height: 100%;
    border-radius: 0.1875rem;
  }

  .ov-fin {
    background-color: var(--c-seal);
  }

  .ov-tip {
    position: absolute;
    bottom: calc(100% + 0.375rem);
    left: 50%;
    z-index: 20;
    display: none;
    width: max-content;
    max-width: 17.5rem;
    transform: translateX(-50%);
    border-radius: 0.5rem;
    padding: 0.4375rem 0.6875rem;
    background-color: var(--c-ink);
    color: var(--c-bg);
    box-shadow: var(--c-pop-shadow);
    font-size: 0.78125rem;
    line-height: 1.45;
    text-align: left;
    white-space: pre-line;
    pointer-events: none;
  }

  .ov-hit:hover .ov-tip,
  .ov-hit:focus .ov-tip {
    display: block;
  }

  .ov-cols {
    display: grid;
    grid-template-columns: repeat(12, minmax(0, 1fr));
    gap: 0.625rem;
    align-items: end;
    height: 12.5rem;
    padding: 1.125rem 1.125rem 0;
  }

  .ov-col {
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
    gap: 0.25rem;
    height: 100%;
  }

  .ov-col-n {
    color: var(--c-muted);
    font-size: 0.6875rem;
    font-variant-numeric: tabular-nums;
  }

  .ov-col-b {
    display: block;
    flex: none;
    width: 100%;
    max-width: 2.75rem;
    border-radius: 0.1875rem 0.1875rem 0 0;
    background-color: var(--c-fill);
  }

  .ov-now .ov-col-b {
    background-color: var(--c-seal);
  }

  .ov-now .ov-col-n {
    color: var(--c-seal);
    font-weight: 700;
  }

  .ov-col-m {
    display: grid;
    grid-template-columns: repeat(12, minmax(0, 1fr));
    gap: 0.625rem;
    border-top: 1px solid var(--c-line);
    padding: 0.125rem 1.125rem 0.5rem;
    font-size: 0.75rem;
    text-align: center;
  }

  .ov-col-m a {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 2.25rem;
    color: var(--c-link);
  }

  .ov-edit-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    border: var(--c-border-width) solid var(--c-line-strong);
    border-radius: 0.625rem;
    padding: 0.5rem 0.5rem 0.5rem 0.875rem;
    background-color: var(--c-raised);
  }

  .ov-edit-row.ov-off {
    color: var(--c-muted);
  }

  .ov-foot {
    margin-top: 3rem;
    border-top: 1px solid var(--c-line);
    padding-top: 1.125rem;
    color: var(--c-muted);
    font-size: 0.78125rem;
    text-align: center;
  }

  :global(html.eink) .ov-col-b,
  :global(html.eink) .ov-key-lib {
    background-color: #888;
  }

  :global(html.eink) .ov-fin,
  :global(html.eink) .ov-now .ov-col-b,
  :global(html.eink) .ov-key-fin {
    background-color: #000;
  }

  @media (max-width: 640px) {
    .ov-tiles {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.625rem;
    }

    .ov-tile-v {
      font-size: 1.5625rem;
    }

    .ov-pace {
      flex-direction: column;
      gap: 0.25rem;
    }

    .ov-figs {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .ov-fig:nth-child(2) {
      border-right: 0;
    }

    .ov-fig:nth-child(-n + 2) {
      border-bottom: 1px solid var(--c-line);
    }

    .ov-srow {
      grid-template-columns: minmax(0, 1fr) 4.5rem;
      gap: 0 0.625rem;
      padding: 0.375rem 0.875rem;
    }

    .ov-srow .ov-hit {
      grid-row: 2;
      grid-column: 1 / -1;
    }

    .ov-cols {
      gap: 0.25rem;
      padding: 0.875rem 0.625rem 0;
    }

    .ov-col-n {
      font-size: 0.59375rem;
    }

    .ov-col-m {
      gap: 0.25rem;
      padding: 0.125rem 0.625rem 0.375rem;
      font-size: 0.625rem;
    }
  }
</style>
