<script lang="ts">
  import { bookLook$ } from '$lib/reader-language/book-look';
  import { keyboardMayBeOpen } from '$lib/functions/on-screen-keyboard';
  import { browser } from '$app/environment';
  import { nextChapter$ } from '$lib/components/book-reader/book-toc/book-toc';
  import HtmlRenderer from '$lib/components/html-renderer.svelte';
  import type { BooksDbBookmarkData } from '$lib/data/database/books-db/versions/books-db';
  import { SECTION_CHANGE } from '$lib/data/events';
  import { reservedFontNames } from '$lib/data/fonts';
  import { cssFontName } from '$lib/fonts/font-names';
  import { isServerFontPending, whenServerFontReady } from '$lib/fonts/server-fonts-browser';
  import { FuriganaStyle } from '$lib/data/furigana-style';
  import { logger } from '$lib/data/logger';
  import {
    disableWheelNavigation$,
    einkMode$,
    mouseDragPageTurn$,
    pageCurlDuration$,
    pageTurnAnimation$,
    selectionToBookmarkEnabled$,
    skipKeyDownListener$,
    swipeThreshold$
  } from '$lib/data/store';
  import { firstDimensionMargin$ } from '$lib/reader-language/book-look';
  import { clearRange, createRange, pulseElement } from '$lib/functions/range-util';
  import { iffBrowser } from '$lib/functions/rxjs/iff-browser';
  import { getExternalTargetElement, isMobile$ } from '$lib/functions/utils';
  import { faBookmark, faSpinner } from '@fortawesome/free-solid-svg-icons';
  import {
    BehaviorSubject,
    combineLatest,
    debounceTime,
    distinctUntilChanged,
    filter,
    fromEvent,
    map,
    skip,
    Subject,
    switchMap,
    take,
    takeUntil,
    throttleTime
  } from 'rxjs';
  import Fa from 'svelte-fa';
  import { swipe } from 'svelte-gestures';
  import type { BookmarkManager, PageManager } from '../types';
  import { BookmarkManagerPaginated } from './bookmark-manager-paginated';
  import { PageManagerPaginated } from './page-manager-paginated';
  import { SectionCharacterStatsCalculator } from './section-character-stats-calculator';
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import { LateFonts, usesFont } from '../late-fonts';
  import type { Geometry } from '../on-screen';
  import {
    boxOfPlace,
    findPlace,
    pagePosOf,
    placeOfPoint,
    ReadingPlaceKeeper,
    type ReadingPlace
  } from '../reading-place';
  import { layoutSettled } from '../relayout';
  import { isPointOverText } from '../mouse-drag';
  import { dragProgress, dragTurnsPage } from '../page-curl/drag';
  import { PageCurl, type TurnStep } from '../page-curl/page-curl';
  import { clampPageCurlDuration } from '$lib/data/page-turn-animation';

  export let htmlContent: string;

  export let width: number;

  export let height: number;

  export let verticalMode: boolean;

  export let fontFeatureSettings: string;

  export let verticalTextOrientation: string;

  export let prioritizeReaderStyles: boolean;

  export let enableTextJustification: boolean;

  export let enableTextWrapPretty: boolean;

  export let fontColor: string;

  export let backgroundColor: string;

  export let hintFuriganaFontColor: string;

  export let hintFuriganaShadowColor: string;

  export let fontFamilyGroupOne: string;

  export let fontFamilyGroupTwo: string;

  export let fontSize: number;

  export let lineHeight: number;

  export let textIndentation: number;

  export let textMarginValue: number;

  export let hideSpoilerImage: boolean;

  export let hideFurigana: boolean;

  export let furiganaStyle: FuriganaStyle;

  export let loadingState: boolean;

  export let bookmarkData: Promise<BooksDbBookmarkData | undefined>;

  export let pageManager: PageManager | undefined;

  export let bookmarkManager: BookmarkManager | undefined;

  export let exploredCharCount: number;

  export let bookCharCount: number;

  export let isBookmarkScreen = false;

  export let avoidPageBreak = true;

  export let pageColumns: number;

  export let firstDimensionMargin: number;

  export let autoBookmark = false;

  export let autoBookmarkTime: number;

  export let customReadingPointRange: Range | undefined;

  export let showCustomReadingPoint: boolean;

  const dispatch = createEventDispatcher<{
    bookmark: void;
    contentChange: HTMLElement;
    /** A font landed after the page was measured and moved the text: lay it out again. */
    fontLanded: void;
    trackerPause: void;
    /** The saved place was restored after the book loaded (also when there was none). */
    positionRestored: void;
  }>();

  let scrollEl: HTMLElement | undefined;

  let contentEl: HTMLElement | undefined;

  let calculator: SectionCharacterStatsCalculator | undefined;

  let sections: Element[] = [];

  let concretePageManager: PageManagerPaginated | undefined;

  let concreteBookmarkManager: BookmarkManagerPaginated | undefined;

  let scrollWhenReady: boolean;

  let allowDisplay = false;

  let displayedHtml = '';

  let skipFirstHtmlLoad = true;

  let previousIntendedCount = 0;

  /** The page was turned into a section not measured yet: its count is still to come. */
  let intendedCountUnmeasured = false;

  /** What a font, size, line height or indentation change must keep on the screen. */
  const placeKeeper = new ReadingPlaceKeeper();

  /** The saved place is on the screen: before that there is nothing to keep. */
  let placeRestored = false;

  /** The page shows a saved place (or a jump's), and no page was turned since. */
  let atSavedPlace = false;

  /** The next relayout returns to that saved place, not to what the page began with. */
  let returnToSavedPlace = false;

  const lateFonts = new LateFonts<{ place: ReadingPlace | undefined }>({
    uses: (family) => usesFont(family, fontFamilyGroupOne, fontFamilyGroupTwo),
    look: lookAtScreen,
    landed: onFontLanded
  });

  let useExploredCharCount = false;

  let isResizing = false;

  let bookmarkTopAdjustment: string | undefined;

  let bookmarkLeftAdjustment: string | undefined;

  let bookmarkRightAdjustment: string | undefined;

  let fontLoadingAdded = false;

  /** WP13: waiting for a server font to be registered (see onHtmlLoad). */
  let serverFontWait = false;

  let stopServerFontWait: (() => void) | undefined;

  let currentSectionId = '';

  const width$ = new Subject<number>();

  const height$ = new Subject<number>();

  const sectionIndex$ = new BehaviorSubject<number>(-1);

  const pageChange$ = new Subject<boolean>();

  const virtualScrollPos$ = new BehaviorSubject(0);

  const sectionRenderComplete$ = new Subject<number>();

  const sectionReady$ = new Subject<SectionCharacterStatsCalculator>();

  const currentSection$ = sectionIndex$.pipe(map((index) => sections[index]?.innerHTML || ''));

  const cssClassOverflowHidden = 'overflow-hidden';

  const gap = 40;

  const destroy$ = new Subject<void>();

  const pageCurl = new PageCurl({
    text: () => scrollEl,
    enabled: () =>
      curlOn && allowDisplay && !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    verticalMode: () => verticalMode,
    duration: () => clampPageCurlDuration($pageCurlDuration$),
    colors: () => ({ paper: backgroundColor, ink: fontColor }),
    canPeek: (step) => !!concretePageManager?.canPeek(step),
    peek: (step) => concretePageManager?.peek(step),
    endPeek: () => concretePageManager?.endPeek(),
    turn: (step) => concretePageManager?.flipPage(step)
  });

  /** A finger (or the mouse) that may take the page for the page curl. */
  let pageDrag:
    | {
        id: number;
        x: number;
        y: number;
        at: number;
        lastX: number;
        lastAt: number;
        speed: number;
        step: TurnStep | 0;
      }
    | undefined;

  /** The page curl took the last drag: the swipe and mouse-drag turns leave it alone. */
  let dragTaken = false;

  let swallowClickUntil = 0;

  let pageSurround: Element | undefined;

  $: bookmarkData.then((data) => {
    useExploredCharCount = false;
    updateBookmarkScreen(data);
  });

  $: if (width) width$.next(width);

  $: if (height) height$.next(height);

  // Off is the reader as it always was: nothing of the curl runs or listens.
  $: curlOn = $pageTurnAnimation$ === 'curl' && !$einkMode$;

  $: markPageHeld(scrollEl?.parentElement, curlOn);

  $: stopCurlBefore(width, height, verticalMode, htmlContent, curlOn);

  $: columnCount = verticalMode ? 1 : pageColumns || Math.ceil(width / 1000);

  $: {
    if (htmlContent) {
      scrollWhenReady = true;
    }
  }

  $: {
    if (browser) {
      const tempContainer = document.createElement('div');
      tempContainer.innerHTML = htmlContent;
      sections = Array.from(tempContainer.children);
      sectionIndex$.next(0);
    }
  }

  $: {
    if (contentEl && scrollEl && sections) {
      concretePageManager = new PageManagerPaginated(
        contentEl,
        scrollEl,
        sections,
        sectionIndex$,
        virtualScrollPos$,
        width,
        height,
        gap,
        verticalMode,
        pageChange$,
        sectionRenderComplete$
      );
      concretePageManager.turnByUser = (step, y) => pageCurl.turn(step, y);
      concretePageManager.dragTaken = () => dragTaken;
      concretePageManager.beforeMove = () => pageCurl.interrupt();
      pageManager = concretePageManager;
    }
  }

  $: {
    if (calculator && width && height && !loadingState) {
      const c = calculator;
      requestAnimationFrame(() => {
        onContentDisplayChange(c);
      });
    }
  }

  $: {
    if (calculator && !loadingState) {
      const sectionIndex = sectionIndex$.getValue();
      const section = sections[sectionIndex];

      currentSectionId = section?.id.startsWith('ttu-') ? section.id : '';

      sectionRenderComplete$.next(sectionIndex);
    }
  }

  $: {
    if (calculator && concretePageManager) {
      concreteBookmarkManager = new BookmarkManagerPaginated(
        calculator,
        concretePageManager,
        sectionReady$,
        sectionIndex$,
        (c) => {
          previousIntendedCount = c;
          atSavedPlace = true;
          intendedCountUnmeasured = false;
          placeKeeper.release();
        }
      );
      bookmarkManager = concreteBookmarkManager;
    }
  }

  $: if (browser) {
    // because Yomitan popup creates overflow on vertical-rl
    document.body.classList.add(cssClassOverflowHidden);
  }

  $: updateAfterCustomReadingPointUpdate(customReadingPointRange);

  // Runs before the new look reaches the page, while the old layout can still be read.
  $: holdPlaceBefore(
    fontSize,
    lineHeight,
    fontFamilyGroupOne,
    fontFamilyGroupTwo,
    textIndentation,
    textMarginValue
  );

  /** Experimental Code - May be removed any time without warning */
  onMount(() => document.addEventListener('ttu-action', handleAction, false));

  async function handleAction({ detail }: any) {
    if (!detail.type || !calculator || !concretePageManager) {
      return;
    }

    if (detail.type === 'cue') {
      const targetSection = getTargetSection(detail.selector);

      if (targetSection === -1) {
        return;
      }

      const currentSection = sectionIndex$.getValue();

      if (currentSection !== targetSection) {
        const waitForSection = new Promise<void>((resolve) => {
          sectionReady$.pipe(take(1)).subscribe(() => resolve());
        });

        sectionIndex$.next(targetSection);
        concretePageManager.scrollTo(0, false);

        await waitForSection;
      }

      const scrollPos = getTargetScrollPos(calculator, detail.selector);

      if (scrollPos < 0) {
        return;
      }

      concretePageManager.scrollTo(scrollPos, true);

      if (currentSection !== targetSection) {
        document.dispatchEvent(new CustomEvent(SECTION_CHANGE));
      }
    } else if (detail.type === 'pauseTracker') {
      const targetSection = getTargetSection(detail.selector);

      if (targetSection === -1) {
        return;
      }

      if (targetSection !== sectionIndex$.getValue()) {
        dispatch('trackerPause');
        return;
      }

      const scrollPos = getTargetScrollPos(calculator, detail.selector);

      if (scrollPos < 0) {
        return;
      }

      const currentScrollPos = calculator.getScrollPosByCharCount(
        calculator.calcExploredCharCount(customReadingPointRange)
      );

      if (scrollPos !== currentScrollPos) {
        dispatch('trackerPause');
      }
    }
  }

  function getTargetSection(selector: string) {
    let targetSection = -1;

    for (let index = 0, { length } = sections; index < length; index += 1) {
      const element = getExternalTargetElement(sections[index], selector);

      if (element) {
        targetSection = index;
        break;
      }
    }

    return targetSection;
  }

  function getTargetScrollPos(
    calculatorInstance: SectionCharacterStatsCalculator,
    selector: string
  ) {
    const targetElement = getExternalTargetElement(document, selector);
    const nodeRange = document.createRange();

    if (!targetElement) {
      return -1;
    }

    nodeRange.setStart(targetElement, 0);
    nodeRange.setEnd(targetElement, targetElement.childNodes.length);

    return calculatorInstance.getScrollPosByCharCount(
      calculatorInstance.calcExploredCharCount(nodeRange)
    );
  }
  /** Experimental Code - May be removed or changed any time without warning */

  onDestroy(() => {
    pageCurl.destroy();
    pageSurround?.classList.remove('ttu-page-held');
    lateFonts.destroy();
    stopServerFontWait?.();
    document.removeEventListener('ttu-action', handleAction, false);

    document.body.classList.remove(cssClassOverflowHidden);

    destroy$.next();
    destroy$.complete();
  });

  combineLatest([width$, height$])
    .pipe(
      skip(1),
      switchMap(() => sectionReady$.pipe(take(1))),
      takeUntil(destroy$)
    )
    .subscribe(() => {
      if (!calculator || !concretePageManager) return;

      concretePageManager.scrollTo(0, false);
      calculator.updateParagraphPos();

      const scrollPos = calculator.getScrollPosByCharCount(previousIntendedCount);

      if (scrollPos < 0) return;

      concretePageManager.scrollTo(scrollPos, false);
      isResizing = false;
    });

  pageChange$.pipe(takeUntil(destroy$)).subscribe((isUser) => {
    if (!calculator) return;

    if (!isResizing) {
      showCustomReadingPoint = false;

      pulseElement(customReadingPointRange?.endContainer?.parentElement, 'remove', 1);

      customReadingPointRange = undefined;
    }

    exploredCharCount = calculator.calcExploredCharCount(customReadingPointRange);

    if (isUser) {
      previousIntendedCount = exploredCharCount;
      atSavedPlace = false;
      intendedCountUnmeasured = !calculator.isMeasured;
      placeKeeper.release();

      if ($selectionToBookmarkEnabled$) {
        clearRange(window);
      }
    }

    lateFonts.note();

    bookmarkData.then((data) => {
      useExploredCharCount = isUser || !!customReadingPointRange;
      updateBookmarkScreen(data);
    });
  });

  if (autoBookmark) {
    pageChange$
      .pipe(debounceTime(autoBookmarkTime * 1000), takeUntil(destroy$))
      .subscribe((isUser) => {
        if (isUser) {
          dispatch('bookmark');
        }
      });
  }

  currentSection$.pipe(distinctUntilChanged(), takeUntil(destroy$)).subscribe(() => {
    allowDisplay = false;
  });

  currentSection$.pipe(takeUntil(destroy$)).subscribe((html) => {
    const nestAnimationFrame = (fn: () => void, count: number) => {
      if (count === 0) {
        fn();
        return;
      }
      requestAnimationFrame(() => nestAnimationFrame(fn, count - 1));
    };

    // 2x for loading screen to render
    nestAnimationFrame(() => {
      displayedHtml = html;
    }, 2);
  });

  iffBrowser(() => fromEvent<WheelEvent>(document.body, 'wheel', { passive: true }))
    .pipe(
      filter(() => !$disableWheelNavigation$ && !$skipKeyDownListener$),
      throttleTime(50),
      takeUntil(destroy$)
    )
    .subscribe((ev) => {
      let multiplier = (ev.deltaX < 0 ? -1 : 1) * (verticalMode ? -1 : 1);
      if (!ev.deltaX) {
        multiplier = ev.deltaY < 0 ? -1 : 1;
      }
      pageCurl.turn(multiplier as TurnStep);
    });

  function updateAfterCustomReadingPointUpdate(updatedCustomReadingPosition: Range | undefined) {
    if (!calculator) {
      return;
    }

    exploredCharCount = calculator.calcExploredCharCount(updatedCustomReadingPosition);
    previousIntendedCount = exploredCharCount;

    updateSectionData(updatedCustomReadingPosition);
  }

  function updateSectionData(updatedCustomReadingRange: Range | undefined) {
    if (!concretePageManager || !calculator) {
      return;
    }

    concretePageManager.updateSectionDataByOffset(
      calculator.getOffsetToRange(updatedCustomReadingRange, columnCount)
    );
  }

  function onHtmlLoad() {
    if (skipFirstHtmlLoad) {
      skipFirstHtmlLoad = false;
      return;
    }
    if (!scrollEl) return;

    calculator = new SectionCharacterStatsCalculator(
      scrollEl,
      sections,
      virtualScrollPos$,
      () => width,
      () => height,
      () => gap,
      verticalMode,
      scrollEl,
      document
    );
    exploredCharCount = 0;
    previousIntendedCount = 0;
    bookCharCount = calculator.charCount;

    let fontLoaded = false;

    try {
      fontLoaded = document.fonts.check(
        `${fontSize}px ${cssFontName(fontFamilyGroupOne || 'Noto Serif JP')}`
      );
      // WP13: a server font not registered yet looks "loaded" to fonts.check.
      serverFontWait = isServerFontPending(fontFamilyGroupOne);
      fontLoaded = fontLoaded && !serverFontWait;
    } catch (error: any) {
      logger.error(`Error checking Font Load: ${error.message}`);
      fontLoaded = true;
    }

    if (fontLoaded || fontLoadingAdded) {
      triggerContentChange();
    } else if (!fontLoadingAdded) {
      fontLoadingAdded = true;

      const timeout = reservedFontNames.has(fontFamilyGroupOne) || serverFontWait ? 30000 : 10000;
      const fontLoadTimer = setTimeout(() => {
        logger.error(`Error loading primary Font: ${fontFamilyGroupOne}`);
        triggerContentChange();
      }, timeout);

      document.fonts.addEventListener('loadingdone', () => {
        clearTimeout(fontLoadTimer);
        triggerContentChange();
      });

      if (serverFontWait) {
        stopServerFontWait?.();
        stopServerFontWait = whenServerFontReady(fontFamilyGroupOne, () => {
          clearTimeout(fontLoadTimer);
          triggerContentChange();
        });
      }
    }
  }

  function triggerContentChange() {
    if (!calculator || !scrollEl) return;

    calculator.updateCurrentSection(sectionIndex$.getValue());
    dispatch('contentChange', scrollEl);
  }

  function onContentDisplayChange(_calculator: SectionCharacterStatsCalculator) {
    _calculator.updateParagraphPos();
    lateFonts.measured();
    exploredCharCount = _calculator.calcExploredCharCount(customReadingPointRange);

    if (intendedCountUnmeasured) {
      // Paging back into a section: the count taken on the way was the section's start.
      intendedCountUnmeasured = false;
      previousIntendedCount = exploredCharCount;
    }

    sectionReady$.next(_calculator);

    if (scrollWhenReady) {
      scrollWhenReady = false;
      bookmarkData
        .then((data) => {
          if (!data || !bookmarkManager) return;
          exploredCharCount = data.exploredCharCount || 0;
          bookmarkManager.scrollToBookmark(data);
        })
        .finally(() => {
          dispatch('positionRestored');
          placeRestored = true;
          lateFonts.note();
        });
    } else {
      bookmarkData.then(updateBookmarkScreen);
    }
    allowDisplay = true;
    lateFonts.note();
  }

  /** Names what the screen shows, so a place found on it can be used again. */
  function shownPage() {
    return [sectionIndex$.getValue(), virtualScrollPos$.getValue(), width, height].join('|');
  }

  function findShownPlace(root: Element) {
    if (customReadingPointRange) {
      const { startContainer, startOffset } = customReadingPointRange;
      return placeOfPoint(root, startContainer, startOffset);
    }

    const geo: Geometry = {
      box: root.getBoundingClientRect(),
      axis: verticalMode ? 'y' : 'x',
      sign: 1
    };
    return findPlace(root, geo);
  }

  function lookAtScreen() {
    const root = scrollEl;

    if (!root || !calculator?.isMeasured || !allowDisplay) return undefined;
    if (!placeRestored || placeKeeper.holding) return undefined;

    return {
      place: placeKeeper.placeOn(customReadingPointRange ? '' : shownPage(), () =>
        findShownPlace(root)
      )
    };
  }

  /** Lays the section out again around what the page showed, when the font moved the text. */
  function onFontLanded(shown: ReturnType<typeof lookAtScreen>) {
    pageCurl.interrupt();

    // Not measured yet, or about to be laid out for a new look: that uses this font.
    if (!calculator?.isMeasured || placeKeeper.holding) return;

    if (!calculator.hasMoved()) {
      lateFonts.measured();
      lateFonts.note();
      return;
    }

    // The page a book opens on begins wherever the wrong font broke it. Holding its first
    // character could take the saved place off the screen, a page back at each opening.
    returnToSavedPlace = atSavedPlace && !customReadingPointRange;
    placeKeeper.hold('', () => shown?.place);
    dispatch('fontLanded');
  }

  function holdPlaceBefore(..._look: unknown[]) {
    holdPlace();
  }

  /** Remembers what the screen shows, before a new look or font changes the layout. */
  export function holdPlace() {
    pageCurl.interrupt();

    const root = scrollEl;

    if (!root || !calculator?.isMeasured || !allowDisplay) return;

    placeKeeper.hold(customReadingPointRange ? '' : shownPage(), () => findShownPlace(root));
  }

  /**
   * WP10e: re-measures the current section after a style change (font, size, line height,
   * indentation) and shows the page that holds the reading place. Without a place (nothing
   * on the page) it returns to the intended character, like a window resize does.
   */
  export async function relayout(waitForFonts = true) {
    if (!calculator || !concretePageManager) return;

    pageCurl.interrupt();
    placeKeeper.settling();
    const target = previousIntendedCount || exploredCharCount;
    await layoutSettled(waitForFonts);

    if (!calculator || !concretePageManager || !scrollEl) return;

    const root = scrollEl;
    let place = placeKeeper.take(customReadingPointRange ? '' : shownPage(), () =>
      findShownPlace(root)
    );

    isResizing = true;
    concretePageManager.scrollTo(0, false);
    calculator.updateParagraphPos();
    lateFonts.measured();

    const countPos = calculator.getScrollPosByCharCount(target);

    if (returnToSavedPlace && atSavedPlace && countPos >= 0) place = undefined;
    returnToSavedPlace = false;

    const drawn = place && boxOfPlace(root, place);
    const scrollPos = drawn
      ? pagePosOf(drawn.box, root.getBoundingClientRect(), verticalMode, calculator.screenSize)
      : countPos;

    if (scrollPos >= 0) {
      concretePageManager.scrollTo(scrollPos, false);
    }

    previousIntendedCount = scrollPos === countPos ? target : exploredCharCount;
    placeKeeper.shown(shownPage(), customReadingPointRange ? undefined : place);
    isResizing = false;
    lateFonts.note();
    bookmarkData.then(updateBookmarkScreen);
  }

  function updateBookmarkScreen(data: BooksDbBookmarkData | undefined) {
    const bookmarkCharCount = data?.exploredCharCount;
    if (!calculator || !bookmarkCharCount) return;

    const result = calculator.checkBookmarkOnScreen(bookmarkCharCount);

    if (scrollEl && result.isBookmarkScreen) {
      const dimentionAdjustment = Number(
        getComputedStyle(scrollEl)[verticalMode ? 'marginTop' : 'marginRight'].replace(/px$/, '')
      );

      if (!result.bookmarkPos) {
        setDefaultBookmarkPositions(dimentionAdjustment);
      } else if (verticalMode) {
        bookmarkTopAdjustment = dimentionAdjustment ? `${dimentionAdjustment}px` : '0.5rem';
        bookmarkLeftAdjustment = `${result.bookmarkPos.left}px`;
        bookmarkRightAdjustment = undefined;
      } else {
        bookmarkTopAdjustment = `${result.bookmarkPos.top}px`;
        bookmarkRightAdjustment = undefined;
        bookmarkLeftAdjustment =
          result.bookmarkPos.left > 0
            ? `calc(${result.bookmarkPos.left}px - ${$isMobile$ ? '15' : '20'}px)`
            : `calc(${Math.max($isMobile$ ? 15 : 20, dimentionAdjustment)}px)`;
      }
    } else {
      setDefaultBookmarkPositions(0);
    }

    if (result.isBookmarkScreen && data.exploredCharCount) {
      if (result.node && !useExploredCharCount && !result.isFirstNode) {
        updateSectionData(createRange(result.node));
      } else if (result.isFirstNode) {
        updateSectionData(undefined);
      }

      exploredCharCount = useExploredCharCount ? exploredCharCount : data.exploredCharCount;
      previousIntendedCount = exploredCharCount;
    }

    useExploredCharCount = true;
    isBookmarkScreen = result.isBookmarkScreen;
  }

  function setDefaultBookmarkPositions(dimensionAdjustment: number) {
    if (verticalMode) {
      bookmarkTopAdjustment = dimensionAdjustment ? `${dimensionAdjustment}px` : '0.5rem';
      bookmarkLeftAdjustment = $firstDimensionMargin$
        ? `${width - $firstDimensionMargin$}px`
        : undefined;
      bookmarkRightAdjustment = $firstDimensionMargin$ ? undefined : '0.75rem';
    } else {
      bookmarkTopAdjustment = $firstDimensionMargin$ ? `${$firstDimensionMargin$}px` : '0.5rem';
      bookmarkLeftAdjustment = dimensionAdjustment
        ? `calc(${dimensionAdjustment}px + 0.75rem)`
        : '0.75rem';
      bookmarkRightAdjustment = undefined;
    }
  }

  /** The blank space around the text belongs to the page too; scroll mode shares its element. */
  function markPageHeld(parent: Element | null | undefined, held: boolean) {
    if (!parent) return;
    pageSurround = parent;
    parent.classList.toggle('ttu-page-held', held);
  }

  function stopCurlBefore(..._layout: unknown[]) {
    pageCurl.interrupt();
  }

  /** The book's page: its text, the blank space around it, and the strips at its edges. */
  function isPage(target: EventTarget | null) {
    return (
      target instanceof Element &&
      (target === document.body ||
        target === document.documentElement ||
        target === scrollEl?.parentElement ||
        !!target.closest('.book-content, [data-ttu-page-edge]'))
    );
  }

  function onPointerDown(ev: PointerEvent) {
    const second = pageDrag && ev.pointerId !== pageDrag.id;

    if (second || !ev.isPrimary) {
      // A second finger: not a page turn.
      if (pageDrag?.step) pageCurl.release(false);
      pageDrag = undefined;
      return;
    }

    dragTaken = false;
    pageDrag = undefined;

    if (!curlOn || $skipKeyDownListener$ || !isPage(ev.target)) return;

    // The mouse selects text: it takes the page only from blank space, as mouse-drag turns do.
    if (
      ev.pointerType === 'mouse' &&
      (ev.button !== 0 ||
        ev.altKey ||
        ev.ctrlKey ||
        ev.metaKey ||
        ev.shiftKey ||
        !$mouseDragPageTurn$ ||
        isPointOverText(document, ev.clientX, ev.clientY))
    ) {
      return;
    }

    pageDrag = {
      id: ev.pointerId,
      x: ev.clientX,
      y: ev.clientY,
      at: ev.timeStamp,
      lastX: ev.clientX,
      lastAt: ev.timeStamp,
      speed: 0,
      step: 0
    };
  }

  function onPointerMove(ev: PointerEvent) {
    const drag = pageDrag;
    if (!drag || ev.pointerId !== drag.id) return;

    const dx = ev.clientX - drag.x;
    const dy = ev.clientY - drag.y;

    if (ev.timeStamp > drag.lastAt) {
      drag.speed = (ev.clientX - drag.lastX) / (ev.timeStamp - drag.lastAt);
      drag.lastX = ev.clientX;
      drag.lastAt = ev.timeStamp;
    }

    // Vertical text goes on to the right, horizontal text to the left.
    const onwards = verticalMode ? 1 : -1;

    if (!drag.step) {
      if (Math.abs(dx) <= Math.max(10, $swipeThreshold$) || Math.abs(dx) <= Math.abs(dy)) return;

      const selection = window.getSelection();
      const step: TurnStep = dx * onwards > 0 ? 1 : -1;

      // Text being selected, or a chapter's first or last page: the usual swipe decides.
      if ((selection && !selection.isCollapsed) || !pageCurl.hold(step, drag.y)) {
        pageDrag = undefined;
        return;
      }

      drag.step = step;
      dragTaken = true;
    }

    const way = onwards * drag.step;
    pageCurl.drag(dragProgress(dx * way, drag.step, window.innerWidth), dy);
  }

  function onPointerEnd(ev: PointerEvent) {
    const drag = pageDrag;
    if (!drag || ev.pointerId !== drag.id) return;

    pageDrag = undefined;
    if (!drag.step) return;

    const way = (verticalMode ? 1 : -1) * drag.step;
    const dx = (ev.clientX - drag.x) * way;

    swallowClickUntil = performance.now() + 400;
    pageCurl.release(
      ev.type === 'pointerup' &&
        dragTurnsPage({
          dx,
          dy: ev.clientY - drag.y,
          speed: drag.speed * way,
          progress: dragProgress(dx, drag.step, window.innerWidth),
          durationMs: ev.timeStamp - drag.at,
          swipeThreshold: $swipeThreshold$
        })
    );
  }

  /** Letting go of the page isn't a tap on what lies under the finger. */
  function onClickCapture(ev: MouseEvent) {
    if (performance.now() >= swallowClickUntil) return;

    swallowClickUntil = 0;
    ev.preventDefault();
    ev.stopPropagation();
  }

  function onSwipe(ev: CustomEvent<{ direction: 'top' | 'right' | 'left' | 'bottom' }>) {
    if (!concretePageManager || $skipKeyDownListener$ || dragTaken) return;
    if (ev.detail.direction !== 'left' && ev.detail.direction !== 'right') return;
    const swipeLeft = ev.detail.direction === 'left';
    const nextPage = verticalMode ? !swipeLeft : swipeLeft;
    pageCurl.turn(nextPage ? 1 : -1);
  }

  function onKeydown(ev: KeyboardEvent) {
    if (
      !concretePageManager ||
      $skipKeyDownListener$ ||
      ev.altKey ||
      ev.ctrlKey ||
      ev.shiftKey ||
      ev.metaKey ||
      ev.repeat
    )
      return;
    switch (ev.code) {
      case 'ArrowLeft':
      case 'KeyA':
        pageCurl.turn(verticalMode ? 1 : -1);
        break;
      case 'ArrowRight':
      case 'KeyD':
        pageCurl.turn(verticalMode ? -1 : 1);
        break;
      case 'ArrowUp':
        pageCurl.turn(-1);
        break;
      case 'ArrowDown':
        pageCurl.turn(1);
        break;
      default:
    }
  }

  nextChapter$.pipe(takeUntil(destroy$)).subscribe((chapterId) => {
    const nextSectionIndex = sections.findIndex(
      (section) => section.id === chapterId || section.querySelector(`[id="${chapterId}"]`)
    );

    if (nextSectionIndex > -1) {
      sectionIndex$.next(nextSectionIndex);
      concretePageManager?.scrollTo(0, true);
    }
  });
</script>

<div
  bind:this={scrollEl}
  style:color={fontColor}
  style:font-size="{fontSize}px"
  style:--ttu-text-size="{fontSize}px"
  style:line-height={lineHeight}
  style:padding-top={!verticalMode && firstDimensionMargin
    ? `${firstDimensionMargin}px`
    : undefined}
  style:padding-bottom={!verticalMode && firstDimensionMargin
    ? `${firstDimensionMargin}px`
    : undefined}
  style:padding-left={verticalMode && firstDimensionMargin
    ? `${firstDimensionMargin}px`
    : undefined}
  style:padding-right={verticalMode && firstDimensionMargin
    ? `${firstDimensionMargin}px`
    : undefined}
  style:max-width={width ? `${width}px` : undefined}
  style:max-height={verticalMode && height ? `${height}px` : undefined}
  style:--font-family-serif={cssFontName(fontFamilyGroupOne)}
  style:--font-family-sans-serif={cssFontName(fontFamilyGroupTwo)}
  style:--book-content-hint-furigana-font-color={hintFuriganaFontColor}
  style:--book-content-hint-furigana-shadow-color={hintFuriganaShadowColor}
  style:--book-content-child-width="{width}px"
  style:--book-content-child-height="{height}px"
  style:--book-content-child-column-width={!verticalMode && columnCount === 1 ? `${width}px` : ''}
  style:--book-content-column-count={columnCount}
  style:--book-content-image-max-width="{verticalMode
    ? width
    : (width + gap) / columnCount - gap}px"
  style:--book-content-text-margin="{textMarginValue ?? 0}rem"
  style:--book-content-text-intendation="{textIndentation ?? 0}rem"
  style:font-feature-settings={fontFeatureSettings}
  style:text-orientation={verticalTextOrientation}
  class:book-content--avoid-page-break={avoidPageBreak}
  class:book-content--writing-vertical-rl={verticalMode}
  class:book-content--writing-horizontal-rl={!verticalMode}
  class:book-content--hide-furigana={hideFurigana}
  class:book-content--hide-spoiler-image={hideSpoilerImage}
  class:book-content--furigana-style-hide={furiganaStyle === FuriganaStyle.Hide}
  class:book-content--furigana-style-partial={furiganaStyle === FuriganaStyle.Partial}
  class:book-content--furigana-style-toggle={furiganaStyle === FuriganaStyle.Toggle}
  class:book-content--furigana-style-full={furiganaStyle === FuriganaStyle.Full}
  class:ttu-apply-important={prioritizeReaderStyles}
  class:ttu-apply-justification={enableTextJustification}
  class:ttu-text-wrap-pretty={enableTextWrapPretty}
  class:ttu-own-paragraphs={$bookLook$.language !== 'ja'}
  class:ttu-page-held={curlOn}
  class="book-content m-auto"
  use:swipe={{ timeframe: 500, minSwipeDistance: $swipeThreshold$, touchAction: 'pan-y' }}
  on:swipe={onSwipe}
>
  <div class="book-content-container" id={currentSectionId || null} bind:this={contentEl}>
    <HtmlRenderer html={displayedHtml} on:load={onHtmlLoad} />
  </div>
</div>

{#if !allowDisplay}
  <div
    class="fixed inset-0 flex h-full w-full items-center justify-center text-7xl"
    style:color={fontColor}
    style:background-color={backgroundColor}
  >
    <Fa icon={faSpinner} spin />
  </div>
{/if}

{#if isBookmarkScreen}
  <div
    class="fixed h-3 w-3 text-base opacity-25 sm:text-xl"
    style:color={fontColor}
    style:top={bookmarkTopAdjustment}
    style:left={bookmarkLeftAdjustment}
    style:right={bookmarkRightAdjustment}
  >
    <Fa icon={faBookmark} />
  </div>
{/if}

<!-- The on-screen keyboard's resize isn't one: the page keeps its size (on-screen-keyboard.ts). -->
<svelte:window
  on:keydown={onKeydown}
  on:pointerdown={onPointerDown}
  on:pointermove={onPointerMove}
  on:pointerup={onPointerEnd}
  on:pointercancel={onPointerEnd}
  on:click|capture={onClickCapture}
  on:resize={() => {
    if (!keyboardMayBeOpen(window)) isResizing = true;
  }}
/>

<style lang="scss">
  @import '../styles';

  .book-content {
    overflow: hidden;
    width: var(--book-content-child-width, 95vh);
  }

  .book-content-container {
    column-count: var(--book-content-column-count, 1);
    column-width: var(
      --book-content-child-column-width,
      auto
    ); // required for WebKit + column-count 1
    column-gap: 40px;
    column-fill: auto;
    height: var(--book-content-child-height, 95vh);

    :global(.ttu-illustration-container) {
      max-width: var(--book-content-image-max-width, 95vh) !important;
      max-height: var(--book-content-child-height, 95vh) !important;
    }
  }

  .book-content {
    :global(svg),
    :global(img) {
      max-width: var(--book-content-image-max-width, 100vw);
      max-height: var(--book-content-child-height, 100vh);
    }

    &.book-content--avoid-page-break {
      :global(p) {
        break-inside: avoid;
      }
    }

    :global(.ttu-img-container) {
      // Needed for Blink rendering engine
      break-inside: avoid;
    }
  }

  .book-content--writing-vertical-rl {
    .book-content-container {
      column-width: var(--book-content-child-height, 100vh);
      width: 100%;
      height: auto;
    }

    :global(.book-content-container > *:not(.ttu-book-html-wrapper) > *:has(ruby):has(rt)),
    :global(
      .book-content-container
        > div.ttu-book-html-wrapper
        > div.ttu-book-body-wrapper
        > *
        > *:has(ruby):has(rt)
    ) {
      padding-right: 10px !important;
    }
  }

  .book-content--writing-horizontal-rl {
    :global(.book-content-container > *:not(.ttu-book-html-wrapper) > *:has(ruby):has(rt)),
    :global(
      .book-content-container
        > div.ttu-book-html-wrapper
        > div.ttu-book-body-wrapper
        > *
        > *:has(ruby):has(rt)
    ) {
      padding-top: 10px !important;
    }
  }
</style>
