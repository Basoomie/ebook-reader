/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import {
  ReaderImageGalleryAvailableKeybind,
  type ReaderImageGalleryKeybindMap
} from '$lib/components/book-reader/book-reader-image-gallery/book-reader-image-gallery';
import {
  turnPageByUser,
  type AutoScroller,
  type PageManager
} from '$lib/components/book-reader/types';
import {
  BookReaderAvailableKeybind,
  type BookReaderKeybindMap
} from '$lib/data/book-reader-keybind';

export function onKeydownReader(
  ev: KeyboardEvent,
  bookReaderKeybindMap: BookReaderKeybindMap,
  bookmarkPage: () => void,
  scrollToBookmark: () => void,
  multiplierOffsetFn: (offset: number) => void,
  autoScroller: AutoScroller | undefined,
  pageManager: PageManager | undefined,
  isVertical: boolean,
  changeChapter: (offset: number) => void,
  handleSetCustomReadingPoint: () => void,
  toggleTracker: () => void,
  freezeTrackerPosition: () => void,
  toggleZen: () => void = () => {},
  enrichAnkiCard: () => void = () => {},
  togglePacer: () => void = () => {},
  toggleReadAloud: () => void = () => {}
) {
  const action = bookReaderKeybindMap[ev.code || ev.key?.toLowerCase()];

  switch (action) {
    case BookReaderAvailableKeybind.BOOKMARK: {
      bookmarkPage();
      return true;
    }
    case BookReaderAvailableKeybind.JUMP_TO_BOOKMARK:
      scrollToBookmark();
      return true;
    case BookReaderAvailableKeybind.AUTO_SCROLL_TOGGLE:
      autoScroller?.toggle();
      return true;
    case BookReaderAvailableKeybind.AUTO_SCROLL_INCREASE:
      multiplierOffsetFn(1);
      return true;
    case BookReaderAvailableKeybind.AUTO_SCROLL_DECREASE:
      multiplierOffsetFn(-1);
      return true;
    case BookReaderAvailableKeybind.NEXT_PAGE:
      turnPageByUser(pageManager, 1);
      return true;
    case BookReaderAvailableKeybind.PREV_PAGE:
      turnPageByUser(pageManager, -1);
      return true;
    case BookReaderAvailableKeybind.PREV_CHAPTER:
      changeChapter(isVertical ? 1 : -1);
      return true;
    case BookReaderAvailableKeybind.NEXT_CHAPTER:
      changeChapter(isVertical ? -1 : 1);
      return true;
    case BookReaderAvailableKeybind.SET_READING_POINT:
      handleSetCustomReadingPoint();
      return true;
    case BookReaderAvailableKeybind.TOGGLE_TRACKING:
      toggleTracker();
      return true;
    case BookReaderAvailableKeybind.TOGGLE_TRACKING_FREEZE:
      freezeTrackerPosition();
      return true;
    case BookReaderAvailableKeybind.TOGGLE_ZEN:
      toggleZen();
      return true;
    case BookReaderAvailableKeybind.ANKI_ENRICH:
      enrichAnkiCard();
      return true;
    case BookReaderAvailableKeybind.PACER_TOGGLE:
      togglePacer();
      return true;
    case BookReaderAvailableKeybind.READ_ALOUD_TOGGLE:
      toggleReadAloud();
      return true;
    default:
      return false;
  }
}

export function onKeyDownReaderImageGallery(
  ev: KeyboardEvent,
  readerImageGalleryKeybindMap: ReaderImageGalleryKeybindMap,
  previousImage: () => void,
  nextImage: () => void,
  close: () => void
) {
  const action = readerImageGalleryKeybindMap[ev.code || ev.key?.toLowerCase()];

  switch (action) {
    case ReaderImageGalleryAvailableKeybind.PREVIOUS_IMAGE:
      previousImage();
      return true;
    case ReaderImageGalleryAvailableKeybind.NEXT_IMAGE:
      nextImage();
      return true;
    case ReaderImageGalleryAvailableKeybind.CLOSE:
      close();
      return true;
    default:
      return false;
  }
}
