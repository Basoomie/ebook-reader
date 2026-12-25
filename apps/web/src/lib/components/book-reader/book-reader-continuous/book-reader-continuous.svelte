<script lang="ts">
  import { bookLook$ } from '$lib/reader-language/book-look';
  import { keyboardMayBeOpen } from '$lib/functions/on-screen-keyboard';
  import { browser } from '$app/environment';
  import {
    nextChapter$,
    sectionList$,
    sectionProgress$,
    type SectionWithProgress
  } from '$lib/components/book-reader/book-toc/book-toc';
  import HtmlRenderer from '$lib/components/html-renderer.svelte';
  import type { BooksDbBookmarkData } from '$lib/data/database/books-db/versions/books-db';
  import { reservedFontNames } from '$lib/data/fonts';
  import { cssFontName } from '$lib/fonts/font-names';
  import { isServerFontPending, whenServerFontReady } from '$lib/fonts/server-fonts-browser';
  import { FuriganaStyle } from '$lib/data/furigana-style';
  import { logger } from '$lib/data/logger';
  import {
    customReadingPointEnabled$,
    disableWheelNavigation$,
    skipKeyDownListener$
  } from '$lib/data/store';
  import { prependValue } from '$lib/functions/file-loaders/epub/generate-epub-html';
  import { getReferencePoints } from '$lib/functions/range-util';
  import { getExternalTargetElement } from '$lib/functions/utils';
  import { faBookmark, faSpinner } from '@fortawesome/free-solid-svg-icons';
  import {
    animationFrameScheduler,
    combineLatest,
    debounce,
    debounceTime,
    distinctUntilChanged,
    EMPTY,
    filter,
    fromEvent,
    map,
    observeOn,
    skip,
    Subject,
    switchMap,
    take,
    takeUntil,
    timer
  } from 'rxjs';
  import { createEventDispatcher, onDestroy, onMount } from 'svelte';
  import { LateFonts, usesFont } from '../late-fonts';
  import type { Geometry } from '../on-screen';
  import {
    boxOfPlace,
    findPlace,
    isWhollyOn,
    ReadingPlaceKeeper,
    type ReadingPlace
  } from '../reading-place';
  import { layoutSettled } from '../relayout';
  import Fa from 'svelte-fa';
  import type { AutoScroller, BookmarkManager, PageManager } from '../types';
  import { AutoScrollerContinuous } from './auto-scroller-continuous';
  import { BookmarkManagerContinuous, type BookmarkPosData } from './bookmark-manager-continuous';
  import { CharacterStatsCalculator } from './character-stats-calculator';
  import { horizontalMouseWheel } from './horizontal-mouse-wheel';
  import { PageManagerContinuous } from './page-manager-continuous';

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

  export let secondDimensionMaxValue: number;

  export let firstDimensionMargin: number;

  export let autoPositionOnResize: boolean;

  export let autoBookmark: boolean;

  export let autoBookmarkTime: number;

  export let loadingState: boolean;

  export let multiplier: number;

  export let bookmarkData: Promise<BooksDbBookmarkData | undefined>;

  export let exploredCharCount: number;

  export let bookCharCount: number;

  export let autoScroller: AutoScroller | undefined;

  export let bookmarkManager: BookmarkManager | undefined;

  export let pageManager: PageManager | undefined;

  export let customReadingPoint: number;

  export let customReadingPointLeft: number;

  export let customReadingPointTop: number;

  export let customReadingPointScrollOffset: number;

  const dispatch = createEventDispatcher<{
    bookmark: void;
    contentChange: HTMLElement;
    /** A font landed after the page was measured and moved the text: lay it out again. */
    fontLanded: void;
    trackerPause: void;
    /** The saved place was restored after the book loaded (also when there was none). */
    positionRestored: void;
  }>();

  let allowDisplay = false;

  let contentEl: HTMLElement | undefined;

  let calculator: CharacterStatsCalculator | undefined;

  let contentReadyEvent = {};

  let autoScrollerConcrete: AutoScrollerContinuous | undefined;

  let bookmarkManagerConcrete: BookmarkManagerContinuous | undefined;

  let pageManagerConcrete: PageManagerContinuous | undefined;

  let bookmarkPos: BookmarkPosData | undefined;

  let scrollWhenReady: boolean;

  let prevIntendedCharCount = 0;

  let isResizeScroll = false;

  /** What a font, size, line height or indentation change must keep on the screen. */
  const placeKeeper = new ReadingPlaceKeeper();

  /** The last relayout: the place it kept, where its line then stood, the count it began from. */
  let laidOut: { page: string; place: ReadingPlace; start: number; target: number } | undefined;

  /** The saved place is on the screen: before that there is nothing to keep. */
  let placeRestored = false;

  /** A font landed before the saved place was restored. */
  let landedEarly = false;

  /** A scroll wasn't counted, because a font was just landing. */
  let scrollUncounted = false;

  const lateFonts = new LateFonts<{ place: ReadingPlace | undefined; count: number }>({
    uses: (family) => usesFont(family, fontFamilyGroupOne, fontFamilyGroupTwo),
    look: lookAtScreen,
    landed: onFontLanded
  });

  let bookmarkAdjustment = window.matchMedia('(min-width: 640px)').matches ? '0.5rem' : '0.25rem';

  let fontLoadingAdded = false;

  /** WP13: waiting for a server font to be registered (see onHtmlLoad). */
  let serverFontWait = false;

  let stopServerFontWait: (() => void) | undefined;

  const scrollFn = browser
    ? horizontalMouseWheel(4, document.documentElement, requestAnimationFrame)
    : () => 0;

  const width$ = new Subject<number>();

  const height$ = new Subject<number>();

  const destroy$ = new Subject<void>();

  const sectionToElement = new Map<string, HTMLElement>();

  const sectionData = new Map<string, SectionWithProgress>();

  let scrollAdjustment = 0;

  let willNavigate = false;

  $: fullLengthDimension = verticalMode ? 'height' : 'width';

  $: modifyingDimension = verticalMode ? 'width' : 'height';

  $: boundSide = verticalMode ? (['left', 'right'] as const) : (['top', 'bottom'] as const);

  $: width$.next(width);

  $: height$.next(height);

  $: maxHeight = verticalMode && secondDimensionMaxValue ? secondDimensionMaxValue : undefined;

  $: if (secondDimensionMaxValue && contentEl) {
    const dimensionAdjustment = Number(
      getComputedStyle(contentEl)[verticalMode ? 'marginTop' : 'marginRight'].replace(/px$/, '')
    );

    bookmarkAdjustment = `min(max(calc(${`${dimensionAdjustment}px - ${bookmarkAdjustment}`}), ${bookmarkAdjustment}), ${
      dimensionAdjustment ? `${dimensionAdjustment}px` : bookmarkAdjustment
    })`;
  }

  $: {
    if (htmlContent) {
      scrollWhenReady = true;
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
    if (autoScrollerConcrete) {
      autoScrollerConcrete.multiplier = multiplier;
      autoScrollerConcrete.verticalMode = verticalMode;
    }
  }

  $: {
    if (browser && calculator) {
      bookmarkManagerConcrete =
        browser &&
        calculator &&
        new BookmarkManagerContinuous(calculator, window, firstDimensionMargin || 0, (count) => {
          prevIntendedCharCount = count;
        });
      bookmarkManager = bookmarkManagerConcrete;
    }
  }

  $: {
    if (contentReadyEvent) {
      bookmarkPos = undefined;
      bookmarkData.then((data) => {
        if (!data) return;
        bookmarkPos = bookmarkManagerConcrete?.getBookmarkBarPosition(data);
      });
    }
  }

  $: {
    if (browser) {
      pageManagerConcrete = new PageManagerContinuous(verticalMode, firstDimensionMargin, window);
      pageManager = pageManagerConcrete;
    }
  }

  $: if ($customReadingPointEnabled$ && contentEl && Number.isFinite(customReadingPoint)) {
    updateCustomReadingPointPosition();
    onScroll();
    updateSectionProgress();
  }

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

  function handleAction({ detail }: any) {
    if (!detail.type) {
      return;
    }

    if (detail.type === 'cue') {
      const { scroll, rect } = needScroll(detail.selector, detail.scrollMode);

      if (!scroll) {
        return;
      }

      willNavigate = true;

      if (verticalMode) {
        window.scrollBy({
          left: -(
            window.innerWidth -
            rect.right -
            (firstDimensionMargin || 0) -
            customReadingPointScrollOffset -
            (!customReadingPointScrollOffset ||
            (customReadingPointScrollOffset && scrollAdjustment > customReadingPointScrollOffset)
              ? scrollAdjustment
              : 0)
          ),
          top: 0,
          behavior: detail.scrollBehavior || 'instant'
        });
      } else {
        window.scrollBy({
          left: 0,
          top:
            rect.top -
            (firstDimensionMargin || 0) -
            customReadingPointScrollOffset -
            (!customReadingPointScrollOffset ||
            (customReadingPointScrollOffset && scrollAdjustment > customReadingPointScrollOffset)
              ? scrollAdjustment
              : 0),
          behavior: detail.scrollBehavior || 'instant'
        });
      }
    } else if (
      detail.type === 'pauseTracker' &&
      needScroll(detail.selector, detail.scrollMode).scroll
    ) {
      dispatch('trackerPause');
    }
  }

  function needScroll(selector: string, scrollMode: string) {
    const targetElement = getExternalTargetElement(document, selector, !verticalMode);

    if (!targetElement || !contentEl) {
      return { scroll: false, rect: { top: 0, right: 0, bottom: 0, left: 0 } };
    }

    const rect = targetElement.getBoundingClientRect();

    if (!scrollMode || scrollMode === 'Always') {
      return { scroll: true, rect };
    }

    const footerElement = verticalMode ? null : document.getElementById('ttu-page-footer');
    const {
      elTopReferencePoint,
      elLeftReferencePoint,
      elBottomReferencePoint,
      elRightReferencePoint
    } = getReferencePoints(
      window,
      contentEl,
      verticalMode,
      firstDimensionMargin,
      !verticalMode && footerElement
        ? Number.parseFloat(getComputedStyle(footerElement).height.replace('px', ''))
        : 0
    );

    if (verticalMode) {
      return {
        scroll: rect.left <= elLeftReferencePoint || rect.right >= elRightReferencePoint,
        rect
      };
    }

    return {
      scroll: rect.top <= elTopReferencePoint || rect.bottom >= elBottomReferencePoint,
      rect
    };
  }
  /** Experimental Code - May be removed any time without warning */

  onDestroy(() => {
    lateFonts.destroy();
    stopServerFontWait?.();
    document.removeEventListener('ttu-action', handleAction, false);

    destroy$.next();
    destroy$.complete();
  });

  if (browser) {
    autoScrollerConcrete = new AutoScrollerContinuous(multiplier, verticalMode, destroy$, document);
    autoScroller = autoScrollerConcrete;
  }

  combineLatest([width$, height$])
    .pipe(
      filter(() => autoPositionOnResize),
      skip(1),
      map(([w, h]) => (verticalMode ? h : w)),
      distinctUntilChanged(),
      debounceTime(10),
      observeOn(animationFrameScheduler),
      takeUntil(destroy$)
    )
    .subscribe(() => {
      if (!calculator || !pageManagerConcrete) return;

      const scrollPos =
        calculator.getScrollPosByCharCount(prevIntendedCharCount) +
        (verticalMode ? customReadingPointScrollOffset : -customReadingPointScrollOffset);
      isResizeScroll = true;
      pageManagerConcrete.scrollTo(scrollPos);
    });

  function updateCustomReadingPointPosition() {
    if (!$customReadingPointEnabled$ || !contentEl) {
      return;
    }

    const {
      elLeftReferencePoint,
      elTopReferencePoint,
      elRightReferencePoint,
      elBottomReferencePoint,
      firstDimensionMargin: firstDimensionMarginValue,
      pointGap
    } = getReferencePoints(window, contentEl, verticalMode, firstDimensionMargin);

    if (verticalMode) {
      customReadingPointTop = elTopReferencePoint;
      customReadingPointLeft = Math.min(
        Math.max(
          firstDimensionMarginValue +
            (elRightReferencePoint - elLeftReferencePoint) * (customReadingPoint / 100) -
            2,
          elLeftReferencePoint + pointGap
        ),
        elRightReferencePoint - 2
      );
      customReadingPointScrollOffset =
        window.innerWidth - firstDimensionMarginValue - customReadingPointLeft;

      return;
    }

    customReadingPointTop = Math.min(
      Math.max(
        firstDimensionMarginValue +
          (elBottomReferencePoint - elTopReferencePoint) * (customReadingPoint / 100),
        firstDimensionMarginValue
      ),
      elBottomReferencePoint - pointGap * 1.5
    );
    customReadingPointLeft = elLeftReferencePoint;
    customReadingPointScrollOffset = customReadingPointTop - firstDimensionMarginValue;
  }

  function onContentDisplayChange(_calculator: CharacterStatsCalculator) {
    _calculator.updateParagraphPos();
    lateFonts.measured();
    updateCustomReadingPointPosition();
    exploredCharCount = _calculator.calcExploredCharCount(customReadingPointScrollOffset);

    if (scrollWhenReady) {
      scrollWhenReady = false;

      bookmarkData
        .then((data) => {
          if (!data || !bookmarkManager) {
            return;
          }

          prevIntendedCharCount = data.exploredCharCount || 0;
          bookmarkManager.scrollToBookmark(data, customReadingPointScrollOffset);
        })
        .finally(() => {
          if (autoBookmark) {
            fromEvent(window, 'scroll')
              .pipe(skip(1), debounceTime(autoBookmarkTime * 1000), takeUntil(destroy$))
              .subscribe(() => {
                dispatch('bookmark');
              });
          }

          sectionList$
            .pipe(
              take(1),
              switchMap((sections) => {
                if (!sections.length) {
                  return EMPTY;
                }

                sections.forEach((section) => {
                  const ref = section.reference;
                  const elm = document.getElementById(ref);

                  if (elm) {
                    if (!scrollAdjustment) {
                      scrollAdjustment =
                        Number(
                          getComputedStyle(elm)[
                            verticalMode ? 'marginLeft' : 'marginBottom'
                          ].replace(/px$/, '')
                        ) / 2;
                    }

                    sectionData.set(ref, { ...section, progress: 0 });
                    sectionToElement.set(ref, elm);
                  }
                });

                if (sectionToElement.size) {
                  updateSectionProgress();

                  return fromEvent(window, 'scroll');
                }
                return EMPTY;
              }),
              debounce(() => timer(willNavigate ? 100 : 500)),
              takeUntil(destroy$)
            )
            .subscribe(updateSectionProgress);

          dispatch('positionRestored');
          placeRestored = true;

          if (landedEarly) {
            // Restored by the old font's positions: the saved count is what to return to.
            landedEarly = false;
            onFontLanded(undefined);
          } else {
            lateFonts.note();
          }
        });
    }
    contentReadyEvent = {};
    allowDisplay = true;
    lateFonts.note();
  }

  function updateSectionProgress() {
    const entries = [...sectionData.entries()];

    for (let index = 0, { length } = entries; index < length; index += 1) {
      const [ref, entry] = entries[index];

      const elm = sectionToElement.get(ref) as HTMLElement;
      const rect = elm.getBoundingClientRect();

      entry.progress = verticalMode
        ? (Math.min(
            Math.max(
              rect.right +
                (firstDimensionMargin || 0) -
                window.innerWidth +
                customReadingPointScrollOffset,
              0
            ),
            rect.width
          ) /
            (rect.width || 1)) *
          100
        : (Math.abs(
            Math.min(
              Math.max(
                rect.top - (firstDimensionMargin || 0) - customReadingPointScrollOffset,
                -rect.height
              ),
              0
            )
          ) /
            (rect.height || 1)) *
          100;

      sectionData.set(ref, entry);
    }

    willNavigate = false;
    sectionProgress$.next(sectionData);
  }

  function onWheel(ev: WheelEvent) {
    if (verticalMode && !$disableWheelNavigation$ && !$skipKeyDownListener$) {
      scrollFn(ev, fontSize, window.innerWidth);
    }
  }

  /** Where the window is scrolled to, and its size. */
  function shownPage() {
    return [window.scrollX, window.scrollY, window.innerWidth, window.innerHeight]
      .map(Math.round)
      .join('|');
  }

  /** The text's part of the window, from the reading point on; `skip` leaves out its start. */
  function screenGeometry(skipStart = 0): Geometry {
    const start = (firstDimensionMargin || 0) + customReadingPointScrollOffset + skipStart;
    const footer = verticalMode ? null : document.getElementById('ttu-page-footer');
    const box = {
      left: 0,
      top: verticalMode ? 0 : start,
      right: window.innerWidth - (verticalMode ? start : 0),
      bottom: window.innerHeight - (footer?.offsetHeight ?? 0)
    };
    return { box, axis: verticalMode ? 'x' : 'y', sign: verticalMode ? -1 : 1 };
  }

  /** What the screen shows and the count it is known by. */
  function lookAtScreen() {
    const root = contentEl;

    if (!root || !calculator?.isMeasured || !allowDisplay) return undefined;
    if (!placeRestored || placeKeeper.holding) return undefined;

    // Turning away and back can end a pixel off, and counts the page anew: it is still the
    // page the last change made, so the next one starts from the same place and count.
    const back = laidOut && isBackAt(root, laidOut) ? laidOut : undefined;

    return {
      place: placeKeeper.placeOn(back?.page ?? shownPage(), () => findShownPlace(root)),
      count: back ? back.target : prevIntendedCharCount
    };
  }

  /** Lays the page out again around what it showed, when the font moved the text. */
  function onFontLanded(shown: ReturnType<typeof lookAtScreen>) {
    if (!placeRestored) {
      landedEarly = true;
      return;
    }

    // Not measured yet, or about to be laid out for a new look: that uses this font.
    if (!calculator?.isMeasured || placeKeeper.holding) return;

    if (!calculator.hasMoved()) {
      lateFonts.measured();
      if (scrollUncounted) countScroll();
      else lateFonts.note();
      return;
    }

    scrollUncounted = false;
    placeKeeper.hold('', () => shown?.place);
    if (shown) prevIntendedCharCount = shown.count;
    // Just restored: the scroll that counts the place comes later, and is ignored until then.
    if (!exploredCharCount) exploredCharCount = prevIntendedCharCount;
    dispatch('fontLanded');
  }

  function holdPlaceBefore(..._look: unknown[]) {
    holdPlace();
  }

  /** Remembers what the screen shows, before a new look or font changes the layout. */
  export function holdPlace() {
    const now = lookAtScreen();

    if (!now) return;

    placeKeeper.hold('', () => now.place);
    prevIntendedCharCount = now.count;
  }

  /** How far the place's line is from the start of the window. */
  function startOfPlace(root: Element, place: ReadingPlace) {
    const box = boxOfPlace(root, place)?.box;
    return box && (verticalMode ? window.innerWidth - box.right : box.top);
  }

  /** Whether the screen shows what the last relayout made, to within half a line. */
  function isBackAt(root: Element, { place, start }: { place: ReadingPlace; start: number }) {
    try {
      const now = startOfPlace(root, place);
      const line = parseFloat(getComputedStyle(root).fontSize) || 0;
      return now !== undefined && Math.abs(now - start) < line / 2;
    } catch {
      // As when the page was never laid out again: the place is looked up anew.
      return false;
    }
  }

  function findShownPlace(root: Element) {
    // A line cut by more than half at the start of the screen isn't where it starts.
    const fontSizeNow = parseFloat(getComputedStyle(root).fontSize) || 0;
    return findPlace(root, screenGeometry(fontSizeNow / 2));
  }

  /** Scrolls the line of the place to the start of the screen, unless it shows already. */
  function showPlace(root: Element, place: ReturnType<typeof findPlace>) {
    const drawn = place && boxOfPlace(root, place);
    const geo = screenGeometry();

    if (!drawn || isWhollyOn(drawn.box, geo)) return false;

    const { box, node } = drawn;
    const parent = node.parentElement ?? root;
    const style = getComputedStyle(parent);
    const size = parseFloat(style.fontSize) || 0;
    const glyph = verticalMode ? box.right - box.left : box.bottom - box.top;
    const leading = Math.max(0, ((parseFloat(style.lineHeight) || glyph) - glyph) / 2);
    // Readings stand above the line (beside it in vertical text).
    const readings = parent.closest('p, div')?.querySelector('rt') ? size / 2 : 0;
    const slack = leading + readings;

    window.scrollBy(
      verticalMode
        ? { left: box.right + slack - geo.box.right, behavior: 'instant' }
        : { top: box.top - slack - geo.box.top, behavior: 'instant' }
    );
    return true;
  }

  /**
   * WP10e: re-measures the book after a style change (font, size, line height, indentation),
   * returns to the intended character, like a window resize does, and from there to the
   * reading place when that isn't on the screen.
   */
  export async function relayout(waitForFonts = true) {
    if (!calculator || !pageManagerConcrete) return;

    placeKeeper.settling();
    const target = prevIntendedCharCount || exploredCharCount;
    await layoutSettled(waitForFonts);

    if (!calculator || !pageManagerConcrete || !contentEl) return;

    const root = contentEl;
    const place = placeKeeper.take(shownPage(), () => findShownPlace(root));
    const before = shownPage();

    calculator.updateParagraphPos();
    lateFonts.measured();
    updateCustomReadingPointPosition();

    const scrollPos =
      calculator.getScrollPosByCharCount(target) +
      (verticalMode ? customReadingPointScrollOffset : -customReadingPointScrollOffset);
    pageManagerConcrete.scrollTo(scrollPos);
    const moved = showPlace(root, place);

    // No scroll event comes when the page didn't move.
    isResizeScroll = shownPage() !== before;
    exploredCharCount = calculator.calcExploredCharCount(customReadingPointScrollOffset);
    prevIntendedCharCount = moved ? exploredCharCount : target;
    placeKeeper.shown(shownPage(), place);
    const start = place && startOfPlace(root, place);
    laidOut =
      place && start !== undefined ? { page: shownPage(), place, start, target } : undefined;
    lateFonts.note();
    contentReadyEvent = {};
  }

  function onScroll() {
    requestAnimationFrame(() => {
      // Between a new look and its relayout the browser's own scrolling isn't reading, and
      // the positions are the old layout's.
      if (!calculator || placeKeeper.holding) return;

      if (lateFonts.landing) {
        scrollUncounted = true;
        return;
      }

      countScroll();
    });
  }

  function countScroll() {
    if (!calculator) return;

    scrollUncounted = false;
    exploredCharCount = calculator.calcExploredCharCount(customReadingPointScrollOffset);

    if (!isResizeScroll && exploredCharCount) {
      prevIntendedCharCount = exploredCharCount;
    }
    isResizeScroll = false;
    lateFonts.note();
  }

  function onHtmlLoad() {
    if (!contentEl) return;

    calculator = new CharacterStatsCalculator(
      contentEl,
      verticalMode ? 'vertical' : 'horizontal',
      verticalMode ? 'rtl' : 'ltr',
      document.documentElement,
      document
    );
    exploredCharCount = 0;
    prevIntendedCharCount = exploredCharCount;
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

    if (fontLoaded) {
      dispatch('contentChange', contentEl);
    } else if (!fontLoadingAdded) {
      fontLoadingAdded = true;

      const timeout = reservedFontNames.has(fontFamilyGroupOne) || serverFontWait ? 30000 : 10000;
      const fontLoadTimer = setTimeout(() => {
        if (!contentEl) {
          return;
        }

        logger.error(`Error loading primary Font: ${fontFamilyGroupOne}`);
        dispatch('contentChange', contentEl);
      }, timeout);

      document.fonts.addEventListener('loadingdone', () => {
        clearTimeout(fontLoadTimer);

        if (contentEl) {
          dispatch('contentChange', contentEl);
        }
      });

      if (serverFontWait) {
        stopServerFontWait?.();
        stopServerFontWait = whenServerFontReady(fontFamilyGroupOne, () => {
          clearTimeout(fontLoadTimer);

          if (contentEl) {
            dispatch('contentChange', contentEl);
          }
        });
      }
    }
  }

  nextChapter$.pipe(takeUntil(destroy$)).subscribe((chapterId) => {
    let targetElement = document.getElementById(chapterId);

    if (!targetElement) {
      return;
    }

    const checkForParent = !chapterId.startsWith(prependValue);

    targetElement = checkForParent
      ? targetElement.closest(`div[id^="${prependValue}"]`) || targetElement
      : targetElement;

    willNavigate = true;

    const rect = targetElement.getBoundingClientRect();

    if (verticalMode) {
      window.scrollBy(
        -(
          window.innerWidth -
          rect.right -
          (firstDimensionMargin || 0) -
          customReadingPointScrollOffset -
          (!customReadingPointScrollOffset ||
          (customReadingPointScrollOffset && scrollAdjustment > customReadingPointScrollOffset)
            ? scrollAdjustment
            : 0)
        ),
        0
      );
    } else {
      window.scrollBy(
        0,
        rect.top -
          (firstDimensionMargin || 0) -
          customReadingPointScrollOffset -
          (!customReadingPointScrollOffset ||
          (customReadingPointScrollOffset && scrollAdjustment > customReadingPointScrollOffset)
            ? scrollAdjustment
            : 0)
      );
    }
  });
</script>

<div
  bind:this={contentEl}
  style:color={fontColor}
  style:font-size="{fontSize}px"
  style:--ttu-text-size="{fontSize}px"
  style:line-height={lineHeight}
  style:max-width={!verticalMode && secondDimensionMaxValue
    ? `${secondDimensionMaxValue}px`
    : undefined}
  style:max-height={maxHeight ? `${maxHeight}px` : undefined}
  style:padding-left={verticalMode && firstDimensionMargin
    ? `${firstDimensionMargin}px`
    : undefined}
  style:padding-right={verticalMode && firstDimensionMargin
    ? `${firstDimensionMargin}px`
    : undefined}
  style:padding-top={!verticalMode && firstDimensionMargin
    ? `${firstDimensionMargin}px`
    : undefined}
  style:padding-bottom={!verticalMode && firstDimensionMargin
    ? `${firstDimensionMargin}px`
    : undefined}
  style:--font-family-serif={cssFontName(fontFamilyGroupOne)}
  style:--font-family-sans-serif={cssFontName(fontFamilyGroupTwo)}
  style:--book-content-hint-furigana-font-color={hintFuriganaFontColor}
  style:--book-content-hint-furigana-shadow-color={hintFuriganaShadowColor}
  style:--book-content-child-height="{maxHeight || height}px"
  style:--book-content-text-margin="{textMarginValue ?? 0}rem"
  style:--book-content-text-intendation="{textIndentation ?? 0}rem"
  style:font-feature-settings={fontFeatureSettings}
  style:text-orientation={verticalTextOrientation}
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
  class="book-content m-auto"
>
  <HtmlRenderer html={htmlContent} on:load={onHtmlLoad} />
</div>

{#if firstDimensionMargin}
  <div
    class="fixed z-[5]"
    class:inset-y-0={verticalMode}
    class:inset-x-0={!verticalMode}
    style:background-color={backgroundColor}
    style="{fullLengthDimension}: 100%; {modifyingDimension}: {firstDimensionMargin}px; {boundSide[0]}: 0"
  />
  <div
    class="fixed z-[5]"
    class:inset-y-0={verticalMode}
    class:inset-x-0={!verticalMode}
    style:background-color={backgroundColor}
    style="{fullLengthDimension}: 100%; {modifyingDimension}: {firstDimensionMargin}px; {boundSide[1]}: 0"
  />
{/if}

{#if bookmarkPos}
  {#if verticalMode}
    <div
      class="pointer-events-none absolute text-xl opacity-25"
      style:color={fontColor}
      style:right={`calc(${bookmarkPos.right} + 1rem)`}
      style:top={bookmarkAdjustment}
    >
      <Fa icon={faBookmark} />
    </div>
  {:else}
    <div
      class="pointer-events-none absolute text-sm opacity-25 sm:text-xl"
      style:color={fontColor}
      style:left={bookmarkAdjustment}
      style:top={`calc(${bookmarkPos.top} + 1.5rem)`}
    >
      <Fa icon={faBookmark} />
    </div>
  {/if}
{/if}

{#if !allowDisplay}
  <div
    class="fixed inset-0 flex h-full w-full items-center justify-center text-7xl"
    style:color={fontColor}
    style:background-color={backgroundColor}
  >
    <Fa icon={faSpinner} spin />
  </div>
{/if}

<svelte:body
  on:wheel|nonpassive={onWheel}
  on:mousedown={(e) => {
    if ($disableWheelNavigation$ && e.button === 1) {
      e.preventDefault();
    }
  }}
/>
<svelte:window
  on:scroll={onScroll}
  on:resize={() => {
    // The on-screen keyboard's resize isn't one (on-screen-keyboard.ts).
    if (autoPositionOnResize && !keyboardMayBeOpen(window)) {
      isResizeScroll = true;
    }
  }}
/>

<style lang="scss">
  @import '../styles';

  .book-content {
    :global(svg),
    :global(img) {
      max-height: 100vh;
    }
  }

  .book-content--writing-vertical-rl {
    height: 100%;
    > :global(*) {
      margin-left: 6rem;
    }

    :global(img) {
      max-height: var(--book-content-child-height, 100%);
    }
  }

  .book-content--writing-horizontal-rl {
    > :global(*) {
      margin-bottom: 6rem;
    }

    :global(.grouped-image) {
      display: flex;
      flex-direction: row-reverse;
      justify-content: center;

      :global(svg) {
        margin: 0;
      }
    }
  }
</style>
