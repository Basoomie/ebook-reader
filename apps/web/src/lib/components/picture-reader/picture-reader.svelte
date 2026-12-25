<script lang="ts">
  /**
   * The picture reader (docs/design/picture-reader.md section 5; package 1): one page of a
   * picture book at a time, read from this device's page store (lib/picture-reader/) and,
   * for a page that is not here yet, from the server.
   *
   * Shown by the reader's door (routes/b/+page.svelte) for a book that was opened in the
   * picture reader on this device. It shares the text reader's bars (the same per-device
   * lists), keys, Save my place, Complete book, reading status, fullscreen and tab title.
   * Nothing here is used by the text reader.
   */
  import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
  import { quintInOut } from 'svelte/easing';
  import { fly } from 'svelte/transition';
  import { swipe } from 'svelte-gestures';
  import Fa from 'svelte-fa';
  import { faPause, faPlay, faSpinner } from '@fortawesome/free-solid-svg-icons';
  import { goto } from '$app/navigation';
  import BookCompletionConfetti from '$lib/components/book-reader/book-completion-confetti/book-completion-confetti.svelte';
  import AddToCollectionDialog from '$lib/components/collections/add-to-collection-dialog.svelte';
  import BookStateDialog from '$lib/components/library/book-state-dialog.svelte';
  import { mergeEntries } from '$lib/components/merged-header-icon/merged-entries';
  import MessageDialog from '$lib/components/message-dialog.svelte';
  import { confirmDestructive } from '$lib/confirm/confirm';
  import { completeBookCopy, leaveUnbookmarkedCopy } from '$lib/confirm/confirm-copy';
  import { dialogManager } from '$lib/data/dialog-manager';
  import { pagePath } from '$lib/data/env';
  import { fullscreenManager } from '$lib/data/fullscreen-manager';
  import { logger } from '$lib/data/logger';
  import {
    addCharactersOnCompletion$,
    adjustStatisticsAfterIdleTime$,
    autoBookmark$,
    autoBookmarkTime$,
    bookReaderKeybindMap$,
    confirmClose$,
    customThemes$,
    database,
    disableWheelNavigation$,
    einkMode$,
    manualBookmark$,
    readerBottomBar$,
    showCharacterCounter$,
    showPercentage$,
    skipKeyDownListener$,
    startDayHoursForTracker$,
    statisticsEnabled$,
    swipeThreshold$,
    theme$,
    trackerAutoPause$,
    trackerAutostartTime$,
    trackerIdleTime$,
    trackerLongPressTime$,
    zenMode$
  } from '$lib/data/store';
  import { TrackerAutoPause } from '$lib/components/book-reader/book-reading-tracker/book-reading-tracker';
  import { AutoStartGate } from '$lib/components/book-reader/book-reading-tracker/tracker-auto';
  import { longPressHandler } from '$lib/functions/long-press-handler';
  import { randomId } from '$lib/functions/secure-context';
  import type { NowReadingReporter } from '$lib/discord-status/now-reading';
  import { reporterForBook } from '$lib/discord-status/reporter-for-book';
  import { watchCover } from '$lib/discord-status/watch-cover';
  import { getDateKey } from '$lib/functions/statistic-util';
  import { FirstTurn } from '$lib/picture-reader/first-turn';
  import { PageTimer, pagesLeft, turnCount } from '$lib/picture-reader/page-timer';
  import { resolveBottomBar } from '$lib/reader-toolbar/toolbar-layout';
  import { lazyRecorderDeps, SessionRecorder } from '$lib/stats/session-recorder';
  import { availableThemes, EINK_THEME_OPTION, themeColors } from '$lib/data/theme-option';
  import { formatPageTitle } from '$lib/functions/format-page-title';
  import { clickOutside } from '$lib/functions/use-click-outside';
  import { dummyFn } from '$lib/functions/utils';
  import { leavingForgetsLastBook } from '$lib/home/open-target';
  import { setOpenInReader } from '$lib/library/offline/open-in-reader';
  import { readerSwitchPath } from '$lib/anki/reader-link';
  import { takePendingJump } from '$lib/notes/pending-jump';
  import { PageListChanged, PartError } from '$lib/picture-reader/page-download';
  import {
    carriedPage,
    chapterAt,
    chapterStep,
    clampPage,
    pageFraction,
    partKey,
    partsOfPage,
    type Part,
    type StoredPage,
    type TextBlock
  } from '$lib/picture-reader/page-list';
  import { pageOfPosition, recordPagePosition } from '$lib/picture-reader/page-place';
  import { getPageDownloads, savedPercent } from '$lib/picture-reader/picture-books';
  import { noteDoor } from '$lib/picture-reader/picture-door';
  import {
    getPictureStore,
    type PageCopyError,
    type PictureBook
  } from '$lib/picture-reader/picture-db';
  import {
    directionOf,
    fitOf,
    pagesAheadOf,
    pictureReaderDirection$,
    pictureReaderFit$,
    pictureReaderPagesAhead$
  } from '$lib/picture-reader/settings';
  import {
    fitScrolls,
    pagesToKeep,
    placeToOffer,
    tapZone,
    turnForKey,
    turnForSwipe,
    turnForTap,
    turnForWheel,
    type OtherPlace,
    type Turn
  } from '$lib/picture-reader/turning';
  import type { HeaderEvent } from '$lib/reader-toolbar/toolbar-entries';
  import { positionPromptEnabled$, readingStatusSettleSeconds$ } from '$lib/sync/settings';
  import { onKeydownReader } from '../../../routes/b/on-keydown-reader';
  import BookmarkNameDialog from '$lib/components/book-reader/bookmark-name-dialog.svelte';
  import {
    defaultPageBookmarkName,
    pageBookmarkPlace,
    pageBookmarks,
    type PageBookmark
  } from '$lib/picture-reader/page-bookmarks';
  import ContentsDialog from './contents-dialog.svelte';
  import DeviceRoomDialog from './device-room-dialog.svelte';
  import PageJumpDialog from './page-jump-dialog.svelte';
  import PageOverviewDialog from './page-overview-dialog.svelte';
  import PageTimerDialog from './page-timer-dialog.svelte';
  import PictureReaderHeader from './picture-reader-header.svelte';

  /** The book's entry in the `books` store (`/b?id=`). */
  export let localId: number;

  const dispatch = createEventDispatcher<{ notHere: number }>();
  const store = getPictureStore();
  const downloads = getPageDownloads();
  const views = downloads.views;

  type Shown =
    | { page: number; kind: 'picture'; url: string }
    | { page: number; kind: 'text'; blocks: TextBlock[]; urls: (string | null)[] };

  let book: PictureBook | null = null;
  let bookId = '';
  let title = '';
  let pages: StoredPage[] = [];
  /** The page being read (from 0). */
  let page = 0;
  /** The saved place, or null when none is saved yet. */
  let savedPage: number | null = null;
  let shown: Shown | null = null;
  let showToken = 0;
  /** A page has been on its way for longer than a moment. */
  let waiting = false;
  let problem: { reason: PageCopyError | 'changed' | 'other'; page: number } | null = null;
  let notice = '';
  let destroyed = false;
  let stage: HTMLElement | undefined;

  let showHeader = false;
  let showFooter = true;
  let sliderValue = 1;
  let sliding = false;
  let bookCompleted = false;
  /** The book's own blur switch says "always": pages stay blurred until one is tapped. */
  let blurred = false;

  $: themeOption = $einkMode$
    ? EINK_THEME_OPTION
    : availableThemes.get($theme$) ||
      ($customThemes$[$theme$] ? themeColors($customThemes$[$theme$]) : undefined) ||
      availableThemes.get('light-theme');
  $: direction = book?.direction ?? directionOf($pictureReaderDirection$);
  $: fit = fitOf($pictureReaderFit$);
  $: scrolls = fitScrolls(fit);
  // The swipe helper sets the stage's touch handling once; it follows the page here: where a
  // picture scrolls sideways the finger moves it, everywhere else (a text page too, which
  // only scrolls up and down) a sideways swipe is the reader's.
  $: if (stage) {
    stage.style.touchAction = scrolls.sideways && shown?.kind !== 'text' ? 'auto' : 'pan-y';
  }
  $: ahead = pagesAheadOf($pictureReaderPagesAhead$);
  $: pageCount = pages.length;
  $: contents = book?.contents ?? [];
  $: if (!sliding) sliderValue = page + 1;

  // What the download has stored, kept current by the download itself.
  $: view = bookId ? $views[bookId] : undefined;
  $: copy = view?.book ?? book;
  // The file changed on the server and the download took its new list.
  $: if (book && view?.book && view.book.version !== book.version) void reloadList();

  $: progressText = [
    $showCharacterCounter$ && pageCount ? `${page + 1} / ${pageCount}` : '',
    $showPercentage$ && pageCount ? `${(pageFraction(page, pageCount) * 100).toFixed(2)}%` : ''
  ]
    .filter(Boolean)
    .join(' ');

  $: copyText = describeCopy(copy, !!view?.running);

  function describeCopy(c: PictureBook | null | undefined, running: boolean): string {
    if (!c || c.complete) return '';
    const done = `${savedPercent(c)}%`;
    if (c.error === 'space') return `Device full: ${done} saved`;
    if (running) return `Saving ${done}`;
    if (c.stoppedBy === 'user') return `Saving paused at ${done}`;
    if (c.error === 'network') return `Server not reachable: ${done} saved`;
    if (c.error) return `Not all pages saved: ${done}`;
    return `Saved ${done}`;
  }

  // ---------------------------------------------------------------------------
  // The pictures on screen: object URLs for the page shown and the pages around it.
  // ---------------------------------------------------------------------------

  const urls = new Map<string, string>();
  /** Decoded pictures of the pages ahead, so a turn shows at once. */
  const decoded = new Map<string, HTMLImageElement>();

  async function urlOf(part: Part): Promise<string> {
    const key = partKey(part);
    const have = urls.get(key);
    if (have) return have;
    const value = await downloads.part(bookId, part);
    if (!(value instanceof Blob)) throw new PartError('server');
    const again = urls.get(key);
    if (again) return again;
    // The reader was left meanwhile: its URLs are dropped already, none is made anew.
    if (destroyed) throw new PartError('network');
    const url = URL.createObjectURL(value);
    urls.set(key, url);
    return url;
  }

  function trimUrls() {
    const keep = new Set<string>();
    const wanted = pagesToKeep(page, pages.length, ahead);
    if (shown) wanted.push(shown.page);
    for (const n of wanted) for (const part of partsOfPage(pages[n])) keep.add(partKey(part));
    for (const [key, url] of urls) {
      if (keep.has(key)) continue;
      URL.revokeObjectURL(url);
      urls.delete(key);
      decoded.delete(key);
    }
  }

  function dropUrls() {
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();
    decoded.clear();
  }

  async function show(n: number): Promise<void> {
    const token = (showToken += 1);
    const target = pages[n];
    if (!target) return;
    problem = null;
    const slow = setTimeout(() => {
      if (token === showToken) waiting = true;
    }, 250);
    try {
      let next: Shown;
      if (target.kind === 'picture') {
        next = { page: n, kind: 'picture', url: await urlOf(target.part) };
      } else {
        const value = await downloads.part(bookId, target.part);
        const blocks = value instanceof Blob ? [] : value.blocks;
        // A picture of a text page that can't be had leaves its place empty; the words show.
        const shows = await Promise.all(target.shows.map((p) => urlOf(p).catch(() => null)));
        next = { page: n, kind: 'text', blocks, urls: shows };
      }
      if (token !== showToken || destroyed) return;
      shown = next;
      waiting = false;
      await tick();
      placeStage();
      trimUrls();
      void makeReady(n, token);
    } catch (error) {
      if (token !== showToken || destroyed) return;
      if (error instanceof PageListChanged) {
        await reloadList();
        return;
      }
      waiting = false;
      problem = { reason: error instanceof PartError ? error.reason : 'other', page: n };
      if (!(error instanceof PartError)) {
        logger.warn(`Picture reader: page ${n + 1}: ${(error as Error)?.message ?? error}`);
      }
    } finally {
      clearTimeout(slow);
    }
  }

  /** The pages ahead: fetched (and kept on this device), the next one also decoded. */
  async function makeReady(from: number, token: number) {
    for (let n = from + 1; n <= from + ahead && n < pages.length; n++) {
      if (token !== showToken || destroyed) return;
      const target = pages[n];
      try {
        if (target.kind === 'picture') {
          const url = await urlOf(target.part);
          const key = partKey(target.part);
          if (n === from + 1 && !decoded.has(key) && typeof Image !== 'undefined') {
            const image = new Image();
            image.src = url;
            decoded.set(key, image);
            void image.decode?.().catch(() => undefined);
          }
        } else {
          await downloads.part(bookId, target.part);
        }
      } catch {
        // Shown as a problem only when the page is turned to.
        return;
      }
    }
  }

  /** A new page starts at its top, and at the side the book begins on. */
  function placeStage() {
    if (!stage) return;
    stage.scrollTop = 0;
    stage.scrollLeft = direction === 'rtl' ? stage.scrollWidth : 0;
  }

  /** The book's file changed on the server: its new list is in the store already. */
  async function reloadList() {
    const next = await store.get(bookId).catch(() => undefined);
    if (!next || destroyed) return;
    const before = pages.length;
    const changed = !book || next.version !== book.version;
    book = next;
    pages = next.pages;
    if (!changed) return;
    dropUrls();
    page = clampPage(carriedPage(page, before, pages.length), pages.length);
    if (savedPage !== null) savedPage = next.place ? next.place.page : null;
    notice = 'This book’s file changed in the library. Its pages were read again.';
    await show(page);
  }

  // ---------------------------------------------------------------------------
  // Turning
  // ---------------------------------------------------------------------------

  /**
   * `byItself`: the reader moves the page (a Start over, another device's place, Complete
   * book), not the person reading: the timer counts no page for it and does not start on it.
   */
  function go(target: number, byItself = false) {
    if (!pages.length) return;
    const next = clampPage(target, pages.length);
    if (next === page && shown?.page === next && !problem) return;
    const from = page;
    page = next;
    if (next !== from) {
      noteStatusChange(byItself);
      notePageChange(from, next, byItself);
    }
    notice = '';
    downloads.focus(bookId, page);
    void show(page);
    scheduleAutoSave();
  }

  function turn(by: Turn) {
    if (by) go(page + by);
  }

  function changeChapter(offset: number) {
    const target = chapterStep(contents, page, offset > 0);
    if (target !== null) go(target);
  }

  let lastSwipe = 0;
  /** The click that closed the top bar, seen before the page under it gets it. */
  let closedBarBy: MouseEvent | null = null;

  function onSwipe(event: CustomEvent<{ direction: string }>) {
    // A text page scrolls only up and down, so a swipe sideways turns it in every fit.
    if ($skipKeyDownListener$ || (scrolls.sideways && shown?.kind !== 'text')) return;
    if (shown?.kind === 'text' && window.getSelection()?.toString()) return;
    const by = turnForSwipe(event.detail.direction, direction);
    if (!by) return;
    lastSwipe = Date.now();
    turn(by);
  }

  function onStageClick(event: MouseEvent) {
    // The click that ends a swipe is not a tap, and the tap that closed the top bar (a tap
    // outside it) only closes it.
    if (event === closedBarBy) return;
    if (Date.now() - lastSwipe < 400 || $skipKeyDownListener$) return;
    if (blurred) {
      blurred = false;
      return;
    }
    // On a text page a tap on the words is left to the words (picking them, a dictionary
    // that looks up on a tap): only a tap beside or between them turns the page or shows
    // the bar. A swipe and the keys turn it from anywhere.
    if (shown?.kind === 'text') {
      if (window.getSelection()?.toString()) return;
      const on = event.target instanceof Element ? event.target : null;
      if (on?.closest('p, h1, h2, h3, h4, h5, h6, ruby, a, img')) return;
    }
    const zone = tapZone(event.clientX, window.innerWidth);
    if (zone === 'middle') {
      showHeader = !showHeader;
      return;
    }
    turn(turnForTap(zone, direction));
  }

  let lastWheel = 0;

  function onWheel(event: WheelEvent) {
    if ($disableWheelNavigation$ || $skipKeyDownListener$) return;
    // Where the page itself moves under the wheel, the wheel is left to it.
    if (scrolls.wheel || shown?.kind === 'text') return;
    const now = Date.now();
    if (now - lastWheel < 200) return;
    const by = turnForWheel(event.deltaX, event.deltaY, direction);
    if (!by) return;
    lastWheel = now;
    turn(by);
  }

  function isTypingTarget(target: EventTarget | null) {
    return (
      target instanceof HTMLElement &&
      (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
    );
  }

  function onKeydown(event: KeyboardEvent) {
    if (
      $skipKeyDownListener$ ||
      event.altKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.metaKey ||
      event.repeat ||
      isTypingTarget(event.target)
    ) {
      return;
    }
    if (event.key === 'Escape' && showHeader) {
      showHeader = false;
      return;
    }
    const by = turnForKey(event.code, direction);
    if (by) {
      event.preventDefault();
      turn(by);
      return;
    }
    if (event.code === 'Home' || event.code === 'End') {
      event.preventDefault();
      go(event.code === 'Home' ? 0 : pages.length - 1);
      return;
    }
    // K adds a bookmark at the page shown, unless K is given to another action (as in the
    // text reader).
    const map = bookReaderKeybindMap$.getValue() as Record<string, unknown>;
    if (event.key?.toLowerCase() === 'k' && !map.KeyK && !map.k) {
      event.preventDefault();
      void addBookmarkHere();
      return;
    }
    // The text reader's own keys (Settings: B, R, Page Up / Down, N / M, Z).
    const handled = onKeydownReader(
      event,
      bookReaderKeybindMap$.getValue(),
      () => void savePlace(true),
      returnToSaved,
      dummyFn,
      undefined,
      { nextPage: () => turn(1), prevPage: () => turn(-1), updateSectionDataByOffset: dummyFn },
      direction === 'rtl',
      changeChapter,
      dummyFn,
      toggleTimer,
      dummyFn,
      toggleZen
    );
    if (!handled) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    event.preventDefault();
  }

  // ---------------------------------------------------------------------------
  // The place
  // ---------------------------------------------------------------------------

  let autoSaveTimer: ReturnType<typeof setTimeout> | undefined;

  function scheduleAutoSave() {
    clearTimeout(autoSaveTimer);
    if ($manualBookmark$ || !$autoBookmark$) return;
    const seconds = Math.max(1, Number($autoBookmarkTime$) || 3);
    autoSaveTimer = setTimeout(() => void savePlace(false), seconds * 1000);
  }

  /** Saves the page as the place: on this device, then as the synced place record. */
  async function savePlace(closeBar: boolean) {
    if (!bookId || !pages.length) return;
    if (closeBar) showHeader = false;
    clearTimeout(autoSaveTimer);
    const at = page;
    const count = pages.length;
    savedPage = at;
    try {
      const next = await store.update(bookId, (b) => ({
        ...b,
        place: { page: at, savedAt: Date.now() }
      }));
      if (next && book && next.version === book.version) book = next;
    } catch (error) {
      logger.warn(`Picture reader: place not saved: ${(error as Error)?.message ?? error}`);
    }
    // The synced record never delays or breaks reading.
    void (async () => {
      try {
        const { getSyncEngine } = await import('$lib/sync/sync-service');
        await recordPagePosition(await getSyncEngine(), bookId, at, count);
      } catch (error) {
        logger.warn(`Picture reader: place not sent: ${(error as Error)?.message ?? error}`);
      }
    })();
  }

  function returnToSaved() {
    showHeader = false;
    if (savedPage !== null) go(savedPage);
  }

  function onHidden() {
    if (document.visibilityState !== 'hidden') return;
    if (!$manualBookmark$ && savedPage !== page) void savePlace(false);
  }

  /** The places other devices saved for this book, as pages of this file. */
  async function otherPlaces(): Promise<{ own: OtherPlace | null; others: OtherPlace[] }> {
    const { getSyncEngine } = await import('$lib/sync/sync-service');
    const engine = await getSyncEngine();
    const records = (await engine.getForBook(bookId)).filter(
      (r) => r.kind === 'position' && r.deletedAt === null
    );
    let own: OtherPlace | null = null;
    const others: OtherPlace[] = [];
    for (const record of records) {
      const at = pageOfPosition(record.data, pages.length);
      if (at === null) continue;
      const deviceId = record.id.split(':')[1] ?? '';
      const place = { deviceId, page: at, at: record.updatedAt };
      if (deviceId === engine.deviceId) own = place;
      else others.push(place);
    }
    return { own, others };
  }

  /** Once the book is on screen: a Start over made elsewhere, then another device's place. */
  async function afterOpen(startedWithoutPlace: boolean) {
    try {
      const sync = await import('$lib/sync/sync-service');
      if (destroyed) return;
      const startedOver = await sync.readerPendingStartOver(bookId, page);
      if (startedOver && !destroyed) {
        go(0, true);
        await savePlace(false);
        notice = `Started over${
          startedOver.startedOn ? ` on ${startedOver.startedOn}` : ''
        }: reading again from the beginning.`;
        return;
      }
      if (!$positionPromptEnabled$ || startedWithoutPlace) return;
      await offerOtherPlace();
      await sync.positionPromptApi().syncSoon();
      if (!destroyed) await offerOtherPlace();
    } catch (error) {
      logger.warn(`Picture reader: ${(error as Error)?.message ?? error}`);
    }
  }

  let offering = false;

  async function offerOtherPlace() {
    if (offering || destroyed || dialogManager.dialogs$.getValue().length) return;
    const current = await store.get(bookId);
    if (!current) return;
    const { others } = await otherPlaces();
    const offer = placeToOffer(others, current.place, current.offeredAt ?? 0);
    if (!offer || offer.page === page) return;
    offering = true;
    try {
      const keysWereSkipped = $skipKeyDownListener$;
      skipKeyDownListener$.next(true);
      const yes = await confirmDestructive({
        title: `Continue from page ${offer.page + 1}?`,
        message: [
          `Another device saved page ${offer.page + 1} of ${pages.length} for this book on ${new Date(
            offer.at
          ).toLocaleString()}. This device is at page ${page + 1}.`
        ],
        confirmLabel: `Go to page ${offer.page + 1}`,
        cancelLabel: 'Stay here',
        danger: false,
        testid: 'picture-place-prompt'
      });
      skipKeyDownListener$.next(keysWereSkipped);
      await store.update(bookId, (b) => ({ ...b, offeredAt: offer.at }));
      if (yes && !destroyed) {
        go(offer.page, true);
        await savePlace(false);
      }
    } finally {
      offering = false;
    }
  }

  // ---------------------------------------------------------------------------
  // The reading timer (docs/design/picture-reader.md section 7; lib/picture-reader/
  // page-timer.ts holds its rules). It uses the text reader's own settings: Track reading
  // time, the auto start, the idle time, the auto pause and the day boundary. Nothing here
  // may ever block or break reading: every step is caught.
  // ---------------------------------------------------------------------------

  let recorder: SessionRecorder | null = null;
  let timer: PageTimer | null = null;
  let timerPaused = true;
  /** The Discord status (docs/design/discord-status.md): this visit's figures and reporter. */
  let nowReading: NowReadingReporter | null = null;
  let visitSeconds = 0;
  let visitChars = 0;
  let visitPages = 0;
  let timerIdle = false;
  let autoStart: AutoStartGate | undefined;
  let timerInterval: ReturnType<typeof setInterval> | undefined;
  /** Paused by the auto pause (the page hidden or out of focus), not by hand. */
  let pausedByAutoPause = false;
  let pausedByCover = false;
  let lastTimerSave = 0;
  let lastTimerActivity = 0;
  /** "Complete book" added the pages left in this visit already. */
  let completionCounted = false;

  $: timerShown =
    !!timer && !!resolveBottomBar($readerBottomBar$).find((e) => e.id === 'tracker')?.shown;

  function timerWarn(error: unknown) {
    logger.warn(`Stats: ${(error as Error)?.message ?? error}`);
  }

  const dayKeyAt = (at: number) => getDateKey(startDayHoursForTracker$.getValue(), new Date(at));

  /** The text of a page, where it has any (a page of pictures has none in this package). */
  function charsOfPage(index: number): number {
    const entry = pages[index];
    return entry?.kind === 'text' ? entry.chars : 0;
  }

  function startTimer() {
    if (timer || !statisticsEnabled$.getValue()) return;
    try {
      const entryTitle = title;
      const rec = new SessionRecorder(
        lazyRecorderDeps(
          async () =>
            (await import('$lib/sync/sync-service')).statsRecorderDeps(localId, entryTitle),
          randomId,
          (message) => logger.warn(message)
        )
      );
      const made: PageTimer = new PageTimer({
        now: () => Date.now(),
        dayKey: dayKeyAt,
        idleSeconds: () => Number(trackerIdleTime$.getValue()) || 0,
        rollBackIdle: () => !!adjustStatisticsAfterIdleTime$.getValue(),
        add: (day, seconds, chars, at, turned) => {
          rec.add(day, seconds, chars, at, turned);
          visitSeconds = Math.max(0, visitSeconds + seconds);
          visitChars = Math.max(0, visitChars + chars);
          visitPages = Math.max(0, visitPages + turned);
        },
        seal: (at) => void rec.seal(at),
        changed: () => {
          timerPaused = made.paused;
          timerIdle = made.pausedByIdle;
          if (made.paused) void rec.flush();
          tellNowReading();
        }
      });
      recorder = rec;
      timer = made;
      nowReading = reporterForBook(localId, entryTitle, (message) => logger.warn(message));
      const guard = Number(trackerAutostartTime$.getValue()) || 0;
      autoStart = guard > 0 ? new AutoStartGate(guard * 1000) : undefined;
      // The page the book opens at is no page turn: the settle time starts here.
      autoStart?.onPageChange(Date.now(), true);
      timerInterval = setInterval(onTimerTick, 1000);
    } catch (error) {
      timerWarn(error);
    }
  }

  function tellNowReading() {
    if (!timer) return;
    nowReading?.observe({
      seconds: visitSeconds,
      chars: visitChars,
      pages: visitPages,
      wordRatio: null,
      paused: timer.paused
    });
  }

  function onTimerTick() {
    if (!timer || !recorder) return;
    try {
      timer.tick();
      tellNowReading();
      const now = Date.now();
      if (!timer.paused && now - lastTimerSave > 10_000) {
        lastTimerSave = now;
        void recorder.flush();
      }
    } catch (error) {
      timerWarn(error);
    }
  }

  /** Unread becomes Reading on the first real page turn, as in the text reader. */
  let firstTurn: FirstTurn | null = null;

  function watchFirstTurn() {
    try {
      const entryTitle = title;
      firstTurn = new FirstTurn(Number(readingStatusSettleSeconds$.getValue()) || 0, () => {
        import('$lib/sync/sync-service')
          .then(({ noteReaderFirstPageTurn }) => noteReaderFirstPageTurn(localId, entryTitle))
          .catch(() => undefined);
      });
      firstTurn.opened(Date.now());
    } catch (error) {
      logger.warn(`Book state: ${(error as Error)?.message ?? error}`);
    }
  }

  function noteStatusChange(byItself: boolean) {
    try {
      firstTurn?.changed(Date.now(), byItself);
    } catch (error) {
      logger.warn(`Book state: ${(error as Error)?.message ?? error}`);
    }
  }

  function notePageChange(from: number, to: number, byItself: boolean) {
    if (!timer) return;
    try {
      const now = Date.now();
      if (byItself) {
        // This very change is the one to settle from: noted and taken at once, so the next
        // page turn is a page turn.
        autoStart?.noteSettling(now);
        autoStart?.onPageChange(now, true);
        // Not a page turn, but someone is there; it wakes an idle timer as any change does.
        timer.moved(0, 0);
        return;
      }
      if (timer.paused && !timer.pausedByIdle) {
        // The first page turn once the book has settled starts the timer (Settings ›
        // Statistics: the auto start), as in the text reader. That turn counts no page.
        if (autoStart?.onPageChange(now, true)) timer.start();
        return;
      }
      const { pages: turned, chars } = turnCount(from, to, charsOfPage);
      timer.moved(turned, chars);
    } catch (error) {
      timerWarn(error);
    }
  }

  /** Pause or resume by hand (the bottom bar's button, the key). Never resumes by itself. */
  function toggleTimer() {
    if (!timer) return;
    try {
      autoStart?.cancel();
      pausedByAutoPause = false;
      if (timer.paused) timer.start();
      else timer.pause();
    } catch (error) {
      timerWarn(error);
    }
  }

  function onTimerActivity() {
    const now = Date.now();
    if (!timer || now - lastTimerActivity < 1000) return;
    lastTimerActivity = now;
    try {
      timer.activity();
    } catch (error) {
      timerWarn(error);
    }
  }

  function autoPause(off: boolean) {
    if (!timer) return;
    try {
      if (off && !timer.paused) {
        pausedByAutoPause = true;
        timer.pause();
      } else if (!off && timer.paused && pausedByAutoPause) {
        pausedByAutoPause = false;
        timer.start();
      }
    } catch (error) {
      timerWarn(error);
    }
  }

  function onTimerVisibility() {
    const hidden = document.visibilityState === 'hidden';
    if (trackerAutoPause$.getValue() === TrackerAutoPause.MODERATE) autoPause(hidden);
    // A hidden page ends the session, as in the text reader (it may never come back).
    if (hidden) void sealTimerSession();
    nowReading?.setHidden(hidden);
  }

  /** As a hidden page, which an e-reader's cover doesn't always make of it (watch-cover.ts). */
  function onCoverClosed() {
    nowReading?.coverClosed();
    if (trackerAutoPause$.getValue() !== TrackerAutoPause.OFF && timer && !timer.paused) {
      pausedByCover = true;
      autoPause(true);
    }
    void sealTimerSession();
  }

  function onCoverOpened() {
    nowReading?.used();
    if (pausedByCover) autoPause(false);
    pausedByCover = false;
  }

  function onTimerBlur() {
    if (trackerAutoPause$.getValue() === TrackerAutoPause.STRICT) autoPause(true);
  }

  function onTimerFocus() {
    if (trackerAutoPause$.getValue() === TrackerAutoPause.STRICT) autoPause(false);
  }

  async function sealTimerSession(): Promise<void> {
    if (!recorder) return;
    try {
      await recorder.seal();
    } catch (error) {
      timerWarn(error);
    }
  }

  /** Leaving the book: what was counted is written and the session ends. */
  async function endTimer(): Promise<void> {
    try {
      pausedByAutoPause = false;
      timer?.pause();
    } catch (error) {
      timerWarn(error);
    }
    nowReading?.end();
    await sealTimerSession();
  }

  /**
   * "Complete book": the pages not read yet count as read today (Settings › Statistics,
   * "Add characters on completion"), never as time or speed. Once per visit.
   */
  async function countCompletion() {
    if (!recorder || completionCounted) return;
    if (!statisticsEnabled$.getValue() || !addCharactersOnCompletion$.getValue()) return;
    try {
      completionCounted = true;
      const left = pagesLeft(page, pages.length, charsOfPage);
      const now = Date.now();
      await recorder.addCompletion(dayKeyAt(now), left.chars, now, left.pages);
    } catch (error) {
      timerWarn(error);
    }
  }

  async function openTimerDialog() {
    if (!timer || !recorder) return;
    const wasRunning = !timer.paused;
    try {
      // As in the text reader: the timer rests while its numbers are looked at.
      if (wasRunning) timer.pause();
      await recorder.flush();
    } catch (error) {
      timerWarn(error);
    }
    await ask<void>(PageTimerDialog, { bookId, title, today: dayKeyAt(Date.now()) });
    try {
      if (wasRunning && timer.paused && !destroyed) timer.start();
    } catch (error) {
      timerWarn(error);
    }
  }

  // ---------------------------------------------------------------------------
  // The bars' actions
  // ---------------------------------------------------------------------------

  function toggleZen() {
    showHeader = false;
    zenMode$.next(!zenMode$.getValue());
  }

  function onFullscreenClick() {
    showHeader = false;
    if (!fullscreenManager.fullscreenElement) {
      void fullscreenManager.requestFullscreen(document.documentElement);
      return;
    }
    void fullscreenManager.exitFullscreen();
  }

  /** A dialog that answers through `resolver`; the reader's keys rest while it is open. */
  async function ask<T>(
    component: Parameters<typeof dialogManager.open>[0],
    props: Record<string, unknown>
  ): Promise<T | undefined> {
    showHeader = false;
    const keysWereSkipped = $skipKeyDownListener$;
    skipKeyDownListener$.next(true);
    try {
      return await dialogManager.open<T>(component, props);
    } finally {
      skipKeyDownListener$.next(keysWereSkipped);
    }
  }

  async function openContents() {
    const current = chapterAt(contents, page);
    await loadBookmarks();
    const target = await ask<number>(ContentsDialog, {
      contents,
      currentIndex: current ? contents.indexOf(current) : -1,
      page,
      bookmarks,
      removeBookmark: async (id: string) => {
        const { notesApi } = await import('$lib/sync/sync-service');
        return notesApi().removeBookmark(id);
      }
    });
    void loadBookmarks();
    if (typeof target === 'number') go(target);
  }

  // Named bookmarks: a page kept under a name. Making or using one never saves the place.
  let bookmarks: PageBookmark[] = [];

  async function loadBookmarks() {
    if (!bookId || !pages.length) return;
    try {
      const { notesApi } = await import('$lib/sync/sync-service');
      const found = pageBookmarks(await notesApi().bookmarksOf(bookId), pages.length);
      if (!destroyed) bookmarks = found;
    } catch (error) {
      logger.warn(`Bookmarks: ${(error as Error)?.message ?? error}`);
    }
  }

  let addingBookmark = false;

  async function addBookmarkHere() {
    if (!bookId || !pages.length || addingBookmark) return;
    addingBookmark = true;
    try {
      await loadBookmarks();
      // This page has one already: show it instead of making a second.
      if (bookmarks.some((b) => b.page === page)) {
        void openContents();
        return;
      }
      const at = page;
      const { name, chapter } = defaultPageBookmarkName(contents, at);
      const answer = await ask<string | null>(BookmarkNameDialog, {
        place: `Page ${at + 1} of ${pages.length}`,
        name
      });
      if (!answer) return;
      try {
        const { notesApi } = await import('$lib/sync/sync-service');
        await notesApi().addBookmark(bookId, pageBookmarkPlace(at, pages.length), answer, chapter);
        await loadBookmarks();
        notice = `Bookmark added: ${answer}`;
      } catch (error) {
        logger.warn(`Bookmarks: ${(error as Error)?.message ?? error}`);
        notice = `The bookmark was not saved: ${(error as Error)?.message ?? error}`;
      }
    } finally {
      addingBookmark = false;
    }
  }

  async function openJump() {
    const target = await ask<number>(PageJumpDialog, {
      pageCount: pages.length,
      current: page + 1
    });
    if (typeof target === 'number') go(target - 1);
  }

  /**
   * The picture overview: every page small, in reading order; a tap goes to the page. A page
   * not on this device yet is fetched for its small picture, as when it is read.
   */
  async function openOverview() {
    const forBook = bookId;
    const list = pages;
    const target = await ask<number>(PageOverviewDialog, {
      pageCount: list.length,
      current: page,
      direction,
      blurred,
      kindOf: (n: number) => list[n]?.kind ?? 'picture',
      load: async (n: number): Promise<Blob | null> => {
        const entry = list[n];
        const part = entry?.kind === 'text' ? entry.shows[0] : entry?.part;
        if (!part || destroyed) return null;
        const value = await downloads.part(forBook, part);
        return value instanceof Blob ? value : null;
      }
    });
    if (typeof target === 'number') go(target);
  }

  async function openBookState() {
    try {
      const { bookStateApi } = await import('$lib/sync/sync-service');
      const result = await ask<'start-over' | null>(BookStateDialog, {
        bookId,
        title,
        charCount: null,
        api: bookStateApi(),
        inReader: true
      });
      if (result === 'start-over') {
        go(0, true);
        await savePlace(false);
      }
    } catch (error) {
      logger.warn(`Book state: ${(error as Error)?.message ?? error}`);
    }
  }

  async function openAddToCollection() {
    try {
      const { collectionsApi } = await import('$lib/sync/sync-service');
      await ask<void>(AddToCollectionDialog, { bookId, title, api: collectionsApi() });
    } catch (error) {
      logger.warn(`Collections: ${(error as Error)?.message ?? error}`);
    }
  }

  async function completeBook() {
    showHeader = false;
    const keysWereSkipped = $skipKeyDownListener$;
    skipKeyDownListener$.next(true);
    const confirmed = await confirmDestructive(completeBookCopy(0));
    skipKeyDownListener$.next(keysWereSkipped);
    if (!confirmed || destroyed) return;
    try {
      await countCompletion();
      go(pages.length - 1, true);
      await savePlace(false);
      const { noteReaderBookCompleted } = await import('$lib/sync/sync-service');
      await noteReaderBookCompleted(localId, title).catch(() => undefined);
      bookCompleted = true;
      setTimeout(() => {
        bookCompleted = false;
      }, 10000);
    } catch (error) {
      dialogManager.dialogs$.next([
        {
          component: MessageDialog,
          props: {
            title: 'Error',
            message: `Error completing Book: ${(error as Error)?.message ?? error}`
          }
        }
      ]);
    }
  }

  async function openRoom() {
    const again = await ask<'retry' | undefined>(DeviceRoomDialog, { bookId, reading: true });
    if (again === 'retry') void downloads.start(bookId, page);
  }

  let leaving = false;

  async function leaveReader(routeId: string, forgetLast = leavingForgetsLastBook(routeId)) {
    if (leaving) return;
    showHeader = false;
    if ($confirmClose$ && savedPage !== page) {
      const leave = await confirmDestructive({
        ...leaveUnbookmarkedCopy(),
        testid: 'leave-unbookmarked-dialog'
      });
      if (!leave) return;
    }
    leaving = true;
    try {
      if (forgetLast) await database.deleteLastItem();
      if (!$manualBookmark$) await savePlace(false);
      await endTimer();
    } catch (error) {
      logger.warn(`Picture reader: ${(error as Error)?.message ?? error}`);
    }
    await goto(`${pagePath}${routeId}`);
  }

  function onDomainHintClick() {
    dialogManager.dialogs$.next([
      {
        component: MessageDialog,
        props: {
          title: 'Old Domain',
          message:
            'You are currently using the old domain of ッツ Reader - consider switching to https://reader.ttsu.app to prevent issues and to ensure full features'
        }
      }
    ]);
  }

  const actions: Partial<Record<HeaderEvent, () => void>> = {
    tocClick: () => void openContents(),
    readerImageGalleryClick: () => void openOverview(),
    addBookmarkClick: () => void addBookmarkHere(),
    jumpClick: () => void openJump(),
    bookStateClick: () => void openBookState(),
    addToCollectionClick: () => void openAddToCollection(),
    completeBook: () => void completeBook(),
    fullscreenClick: onFullscreenClick,
    bookmarkClick: () => void savePlace(true),
    scrollToBookmarkClick: returnToSaved,
    statisticsClick: () =>
      void leaveReader(
        `${mergeEntries.STATISTICS.routeId}?book=${encodeURIComponent(bookId)}`,
        false
      ),
    settingsClick: () => void leaveReader(mergeEntries.SETTINGS.routeId, false),
    domainHintClick: onDomainHintClick,
    homeClick: () => void leaveReader(mergeEntries.HOME.routeId),
    libraryClick: () => void leaveReader(mergeEntries.LIBRARY.routeId),
    zenClick: toggleZen,
    // Decision 16: the book opens in the text reader from now on. The place is saved first,
    // and nothing is removed here before the text reader has its copy (open-picture-book.ts).
    otherReaderClick: () => void leaveReader(readerSwitchPath(bookId, 'text'), false)
  };

  function run(event: HeaderEvent) {
    actions[event]?.();
  }

  function onSliderInput() {
    sliding = true;
  }

  function onSliderChange() {
    sliding = false;
    go(Number(sliderValue) - 1);
  }

  // ---------------------------------------------------------------------------
  // Opening and leaving
  // ---------------------------------------------------------------------------

  let stopStateWatch: (() => void) | undefined;

  async function open() {
    let record: PictureBook | undefined;
    let entryTitle: string | undefined;
    let unread = true;
    // A store that does not answer is asked once more: that is not "no pages here".
    for (let attempt = 0; attempt < 2 && unread && !destroyed; attempt++) {
      try {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 400));
        const [found, entry] = await Promise.all([
          store.getByLocalId(localId),
          database.getData(localId)
        ]);
        record = found;
        entryTitle = entry?.title;
        unread = false;
      } catch (error) {
        logger.warn(`Picture reader: ${(error as Error)?.message ?? error}`);
      }
    }
    if (destroyed) return;
    if (!record || entryTitle === undefined || !record.pages.length) {
      // Not a picture book on this device after all: the door shows today's reader. Only a
      // store that was read takes the book off the door's list.
      if (!unread) {
        try {
          noteDoor(window.localStorage, localId, false);
        } catch {
          // The door asks the store again next time.
        }
      }
      dispatch('notHere', localId);
      return;
    }

    book = record;
    bookId = record.bookId;
    title = entryTitle;
    pages = record.pages;
    setOpenInReader(localId);
    void touchLastOpened();

    let start = record.place ? record.place.page : null;
    savedPage = start;
    const startedWithoutPlace = start === null;
    if (start === null) {
      // No place on this device yet: the newest synced place (this device's own from
      // before the book was removed here, or another device's).
      try {
        const { own, others } = await otherPlaces();
        const newest = [...others, ...(own ? [own] : [])].sort((a, b) => b.at - a.at)[0];
        if (newest) start = newest.page;
      } catch {
        // Starts at the first page.
      }
    }
    // "Open at" a page (a link, the Notes page): shown without saving it as the place.
    const jump = takePendingJump(bookId);
    if (jump && typeof jump.page === 'number') start = jump.page;
    if (destroyed) return;

    page = clampPage(start ?? 0, pages.length);
    startTimer();
    watchFirstTurn();
    void downloads.refresh(bookId);
    void loadBookmarks();
    if (!record.complete && record.stoppedBy !== 'user') void downloads.start(bookId, page);
    await show(page);
    void readBlur();
    void afterOpen(startedWithoutPlace);
    void watchState();
  }

  async function touchLastOpened() {
    try {
      const db = await database.db;
      const tx = db.transaction('data', 'readwrite');
      const entry = await tx.store.get(localId);
      if (entry) await tx.store.put({ ...entry, lastBookOpen: Date.now() });
      await tx.done;
      // "Opening the app: Last book" finds the book, whatever page opened it.
      await database.putLastItem(localId);
    } catch (error) {
      logger.warn(`Picture reader: ${(error as Error)?.message ?? error}`);
    }
  }

  async function readBlur() {
    try {
      const { bookStateApi } = await import('$lib/sync/sync-service');
      const state = await bookStateApi().get(bookId);
      if (!destroyed) blurred = state.blur === 'always';
    } catch {
      // No blur.
    }
  }

  /** A Start over made on another device while the book is open here. */
  async function watchState() {
    try {
      const sync = await import('$lib/sync/sync-service');
      const off = await sync.bookStateApi().onChanged(
        (ids) => {
          if (!ids.has(bookId) || destroyed) return;
          void sync.readerPendingStartOver(bookId, page).then((startedOver) => {
            if (!startedOver || destroyed) return;
            go(0, true);
            void savePlace(false);
            notice = 'Started over: reading again from the beginning.';
          });
        },
        { remoteOnly: true }
      );
      if (destroyed) off();
      else stopStateWatch = off;
    } catch (error) {
      logger.warn(`Book state: ${(error as Error)?.message ?? error}`);
    }
  }

  onMount(() => {
    void open();
    document.addEventListener('visibilitychange', onHidden);
    document.addEventListener('visibilitychange', onTimerVisibility);
    document.addEventListener('selectionchange', onTimerActivity);
    window.addEventListener('pointermove', onTimerActivity, { passive: true });
    window.addEventListener('blur', onTimerBlur);
    window.addEventListener('focus', onTimerFocus);
    const stopCover = watchCover({
      eink: () => $einkMode$,
      closed: onCoverClosed,
      opened: onCoverOpened
    });
    return () => {
      stopCover();
      document.removeEventListener('visibilitychange', onHidden);
      document.removeEventListener('visibilitychange', onTimerVisibility);
      document.removeEventListener('selectionchange', onTimerActivity);
      window.removeEventListener('pointermove', onTimerActivity);
      window.removeEventListener('blur', onTimerBlur);
      window.removeEventListener('focus', onTimerFocus);
    };
  });

  onDestroy(() => {
    destroyed = true;
    clearInterval(timerInterval);
    void endTimer();
    clearTimeout(autoSaveTimer);
    setOpenInReader(null);
    stopStateWatch?.();
    dropUrls();
    if (typeof document !== 'undefined') dialogManager.dialogs$.next([]);
  });

  const PROBLEMS: Record<string, string> = {
    network:
      'This page is not on this device yet, and the library server cannot be reached. It shows as soon as the server answers.',
    missing: 'The library no longer has this book’s file, and this page is not on this device.',
    space: 'This page could not be shown.',
    server: 'The library server could not give this page.',
    changed: 'This book’s file changed in the library.',
    other: 'This page could not be shown.'
  };
</script>

<svelte:head>
  <title>{formatPageTitle(title)}</title>
</svelte:head>

<svelte:window
  on:keydown={onKeydown}
  on:pagehide={() => {
    onHidden();
    void sealTimerSession();
    nowReading?.end();
  }}
/>

<div
  class="picture-reader writing-horizontal-tb fixed inset-0"
  style:background-color={themeOption?.backgroundColor}
  style:color={themeOption?.fontColor}
  data-testid="picture-reader"
  data-page={shown ? shown.page : ''}
  data-pages={pageCount}
  data-direction={direction}
  data-fit={fit}
>
  <!-- The page. Its events turn pages; it is no control of its own (keys do the same). -->
  <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
  <div
    class="stage"
    class:stage-fit-page={fit === 'page'}
    class:stage-text={shown?.kind === 'text'}
    bind:this={stage}
    use:swipe={{
      timeframe: 500,
      minSwipeDistance: $swipeThreshold$,
      touchAction: scrolls.sideways ? 'auto' : 'pan-y'
    }}
    on:swipe={onSwipe}
    on:click={onStageClick}
    on:wheel|passive={onWheel}
  >
    {#if shown?.kind === 'picture'}
      {#key shown.url}
        <img
          class="page page-{fit}"
          class:page-blurred={blurred}
          src={shown.url}
          alt="Page {shown.page + 1}"
          draggable="false"
          decoding="sync"
          data-testid="picture-page"
        />
      {/key}
    {:else if shown?.kind === 'text'}
      <article class="text-page" data-testid="picture-text-page">
        {#each shown.blocks as block, index (index)}
          {#if block.kind === 'picture'}
            {#if shown.urls[block.k]}
              <img
                class="text-picture"
                class:page-blurred={blurred}
                src={shown.urls[block.k]}
                alt=""
                draggable="false"
              />
            {/if}
          {:else}
            <svelte:element this={block.level ? `h${Math.min(6, Math.max(1, block.level))}` : 'p'}>
              {#each block.runs as run}{#if typeof run === 'string'}{run}{:else}<ruby
                    >{run.rb}<rt>{run.rt}</rt></ruby
                  >{/if}{/each}
            </svelte:element>
          {/if}
        {/each}
      </article>
    {/if}
  </div>

  {#if blurred && shown}
    <div class="pointer-events-none fixed inset-x-0 top-1/2 z-10 text-center text-sm">
      <span class="rounded-[10px] bg-black/70 px-3 py-2 text-white">Tap to show the pages</span>
    </div>
  {/if}

  {#if problem}
    <div class="fixed inset-0 z-10 flex items-center justify-center p-6" data-testid="page-problem">
      <div class="max-w-md text-center">
        <p class="mb-4">
          Page {problem.page + 1}: {PROBLEMS[problem.reason] ?? PROBLEMS.other}
        </p>
        <button type="button" class="c-btn c-btn-secondary" on:click={() => void show(page)}>
          Try again
        </button>
        {#if copy?.error === 'space'}
          <button type="button" class="c-btn c-btn-ghost" on:click={() => void openRoom()}>
            Free up room
          </button>
        {/if}
      </div>
    </div>
  {:else if waiting || !shown}
    <div
      class="pointer-events-none fixed inset-0 flex items-center justify-center text-7xl"
      data-testid="page-waiting"
    >
      <Fa icon={faSpinner} spin={!$einkMode$} />
    </div>
  {/if}

  {#if notice}
    <button
      type="button"
      class="fixed inset-x-0 bottom-10 z-10 mx-auto w-fit max-w-[90vw] rounded-[10px] bg-black/75 px-4 py-2 text-sm text-white"
      data-testid="picture-notice"
      on:click={() => (notice = '')}
    >
      {notice}
    </button>
  {/if}
</div>

<button
  class="fixed inset-x-0 top-0 z-10 h-8 w-full"
  aria-label="Show the top bar"
  on:click={() => (showHeader = true)}
/>
{#if showHeader}
  <div
    class="elevation-4 writing-horizontal-tb fixed inset-x-0 top-0 z-10 w-full"
    transition:fly|local={{ y: -300, easing: quintInOut, duration: $einkMode$ ? 0 : 400 }}
    use:clickOutside={(event) => {
      showHeader = false;
      closedBarBy = event;
    }}
  >
    <PictureReaderHeader
      hasChapterData={contents.length > 0 || bookmarks.length > 0}
      showFullscreenButton={fullscreenManager.fullscreenEnabled}
      isBookmarkScreen={savedPage === page}
      hasBookmarkData={savedPage !== null}
      hasBookState={!!bookId}
      hasPages={pageCount > 0}
      on:tocClick={() => run('tocClick')}
      on:readerImageGalleryClick={() => run('readerImageGalleryClick')}
      on:jumpClick={() => run('jumpClick')}
      on:bookStateClick={() => run('bookStateClick')}
      on:addToCollectionClick={() => run('addToCollectionClick')}
      on:completeBook={() => run('completeBook')}
      on:fullscreenClick={() => run('fullscreenClick')}
      on:bookmarkClick={() => run('bookmarkClick')}
      on:scrollToBookmarkClick={() => run('scrollToBookmarkClick')}
      on:statisticsClick={() => run('statisticsClick')}
      on:settingsClick={() => run('settingsClick')}
      on:domainHintClick={() => run('domainHintClick')}
      on:homeClick={() => run('homeClick')}
      on:libraryClick={() => run('libraryClick')}
      on:zenClick={() => run('zenClick')}
      on:otherReaderClick={() => run('otherReaderClick')}
    />
    {#if pageCount > 1}
      <div class="slider-row bg-gray-700 text-white" data-testid="picture-slider-row">
        <input
          type="range"
          class="slider"
          min="1"
          max={pageCount}
          step="1"
          dir={direction}
          aria-label="Page"
          data-testid="picture-slider"
          bind:value={sliderValue}
          on:input={onSliderInput}
          on:change={onSliderChange}
        />
        <span class="slider-number tabular-nums">{sliderValue} / {pageCount}</span>
      </div>
    {/if}
  </div>
{/if}

<div
  id="ttu-page-footer"
  tabindex="0"
  role="button"
  class="writing-horizontal-tb fixed bottom-0 left-0 z-10 flex h-8 w-full items-center justify-between px-2 text-xs leading-none"
  class:ttu-zen={$zenMode$}
  data-testid="reader-footer"
  style:color={themeOption?.tooltipTextFontColor}
  on:click={() => (showFooter = !showFooter)}
  on:keyup={dummyFn}
>
  <div class="flex h-full items-center">
    {#if timerShown}
      <div
        role="button"
        title={timerPaused
          ? timerIdle
            ? 'Reading timer paused (no page turned for a while): the next page turn starts it. Tap to start it now, long-press for its numbers.'
            : 'Reading timer paused: tap to start it, long-press for its numbers.'
          : 'Reading timer running: tap to pause it, long-press for its numbers.'}
        aria-label={timerPaused ? 'Start the reading timer' : 'Pause the reading timer'}
        class="-ml-2 flex h-full w-8 items-center justify-center text-sm sm:text-lg"
        class:text-red-500={timerPaused}
        data-testid="footer-tracker"
        data-paused={timerPaused ? '1' : '0'}
        use:longPressHandler={{
          onTap: toggleTimer,
          onLongPress: () => void openTimerDialog(),
          getDuration: () => $trackerLongPressTime$
        }}
      >
        <Fa icon={timerPaused ? faPlay : faPause} />
      </div>
    {/if}
    {#if copyText}
      {#if copy?.error === 'space'}
        <button
          type="button"
          class="underline"
          data-testid="footer-copy"
          on:click|stopPropagation={() => void openRoom()}
        >
          {copyText}
        </button>
      {:else}
        <span data-testid="footer-copy">{copyText}</span>
      {/if}
    {/if}
  </div>
  {#if showFooter && progressText}
    <span class="select-none whitespace-pre" data-testid="footer-progress">{progressText}</span>
  {/if}
</div>

{#if bookCompleted && !$einkMode$}
  <BookCompletionConfetti confettiWidthModifier={0} confettiMaxRuns={3} {window} />
{/if}

<style>
  /* The page takes the screen above the bottom bar, which keeps its room in Zen mode too, so
     a page never changes size when the bar is hidden. */
  .stage {
    position: absolute;
    inset: 0 0 2rem 0;
    display: flex;
    overflow: auto;
    overscroll-behavior: contain;
    -webkit-user-select: none;
    user-select: none;
  }

  .stage-fit-page {
    overflow: hidden;
  }

  .stage-text {
    -webkit-user-select: text;
    user-select: text;
  }

  /* margin: auto centres a page smaller than the screen and lets a larger one scroll from
     its very edge (centring by alignment would cut its start off). Every page keeps its own
     proportions. */
  .page {
    display: block;
    margin: auto;
    flex: none;
  }

  .page-page {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .page-width {
    width: 100%;
    height: auto;
  }

  .page-height {
    height: 100%;
    width: auto;
    max-width: none;
  }

  .page-original {
    max-width: none;
  }

  .page-blurred {
    filter: blur(28px);
  }

  .text-page {
    margin: 0 auto;
    width: 100%;
    max-width: 40rem;
    padding: 3rem 1.25rem 2rem;
    font-size: 1.125rem;
    line-height: 1.9;
    overflow-wrap: anywhere;
  }

  .text-page :global(p) {
    margin: 0 0 0.75em;
  }

  .text-page :global(h1),
  .text-page :global(h2),
  .text-page :global(h3),
  .text-page :global(h4),
  .text-page :global(h5),
  .text-page :global(h6) {
    margin: 1em 0 0.6em;
    font-size: 1.25em;
    font-weight: 700;
  }

  .text-picture {
    display: block;
    margin: 1rem auto;
    max-width: 100%;
    height: auto;
  }

  .slider-row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.25rem 1rem 0.5rem;
  }

  .slider {
    flex: 1 1 auto;
    min-width: 0;
    height: var(--c-btn-h, 48px);
  }

  .slider-number {
    flex: none;
    min-width: 5.5rem;
    text-align: right;
    font-size: 0.875rem;
  }

  /* Zen mode: the bottom bar is hidden but keeps its room (as in the text reader). */
  :global(#ttu-page-footer.ttu-zen) {
    visibility: hidden;
  }
</style>
