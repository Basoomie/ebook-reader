---
paths:
  - 'apps/web/src/lib/components/book-reader/reading-place*.ts'
  - 'apps/web/src/lib/components/book-reader/on-screen.ts'
  - 'apps/web/src/lib/components/book-reader/relayout.ts'
  - 'apps/web/src/lib/components/book-reader/late-fonts*.ts'
  - 'apps/web/src/lib/components/book-reader/book-reader-paginated/**'
  - 'apps/web/src/lib/components/book-reader/book-reader-continuous/**'
---

# The reading place across a font, size, line height or indentation change

- `exploredCharCount` can't carry the place through a new layout: it moves only at the end of a paragraph (text node), so inside a long paragraph it is the paragraph's start. `reading-place.ts` holds the exact first character on the screen instead (a number of non-space characters in the section or book, never a DOM node: sections are drawn again on entry, whispersync wraps text).
- The place is read BEFORE the new look is drawn: `$: holdPlaceBefore(fontSize, …)` in both readers runs before Svelte patches the page, and `fontSwapsIn$` (`server-fonts-browser.ts`) fires just before a downloaded font is registered. `relayoutInPlace` in `routes/b/text-reader.svelte` (the text reader; `routes/b/+page.svelte` is only the door that chooses the reader since the picture reader, 2026-12-23) runs 350 ms later, when the old layout is gone. A new setting that changes the layout in place must be in the `changes(...)` list there AND in both `holdPlaceBefore` calls: a held place no relayout comes for is dropped after 5 s, and the change then keeps no place.
- While a place is held, scroll mode ignores scroll events: the browser scrolls by itself when text above grows (scroll anchoring), and the paragraph positions are still the old layout's.
- `ReadingPlaceKeeper` keeps the same place for as long as the page the last change made is showing, also after turning away and back. That is what stops drift; taking the new page's start each time moves back up to a page per change.
- Scroll mode knows that page by where the place's line stands (`laidOut` in `book-reader-continuous.svelte`), to within half a line, not by the scroll position: PageDown then PageUp can end a pixel off. The count the layout started from is kept with it: turning pages replaces `prevIntendedCharCount`, and starting from the new one slid the page up a paragraph per change (measured 2026-12-22).
- Pages mode shows the page holding the character. Scroll mode first goes where the count says and moves on only when the character isn't wholly on the screen, so places that were right before look the same.
- A jump in scroll mode sets `prevIntendedCharCount` at once (`onJump` of `BookmarkManagerContinuous`). The reader's own resize handler fires a few ms after a reopened reader is measured and scrolls to that count: at 0 it undid the return after a direction or margin change, and the net in `finishRemount` only catches 3,000 characters or more (a place in a book's first pages was lost, 2026-12-23).
- `previousIntendedCount` taken while paging back into a section is the section's start (nothing is measured yet); `onContentDisplayChange` corrects it. A window resize uses it too.

# A font that lands after the page was measured

- `document.fonts.check('20px Noto Serif JP')` is true when a font of that name is installed on the device, also while the page's own file of that name is still loading (Chrome, proven with a two-line page, 2026-12-22). The reader then measures at once with the fallback font and registers no `loadingdone` listener. Without the installed font it shows the spinner until the font is there. Never take `check` as "the text is drawn with this font": look at each `FontFace.status`.
- A bold file is only asked for once bold text is laid out, so it can land after the measuring even when the regular font was there.
- `late-fonts.ts` (`LateFonts`) follows every font the text can use from the moment the page is measured (`measured()` right after every `updateParagraphPos`; `note()` after every move). It must be told both: a new place that measures or moves the page calls them too. The place is noted while the font LOADS, because once it has landed the old layout is gone and the browser has scrolled by itself.
- When a font lands and `calculator.hasMoved()`, the reader holds the noted place and sends `fontLanded`; `routes/b/text-reader.svelte` lays out again through `relayoutInPlace(false)`, which doesn't wait for other fonts still loading. Nothing moved: nothing happens, so a font already there changes nothing.
- Pages mode, no page turned since the book opened (or jumped) at a saved place: the page holding the SAVED count is shown, as when the font was there from the start, not the page holding the first character. Measured: one character slipping over the page edge took a vertical book a whole page back, off its saved place. After a page turn the first character is held.
- It happens on any first opening, not only on slow networks: a 4.5 MB font from this PC's own server was already too late (Animal Farm 63820 for 55029, 2026-12-22).
- Scroll mode ignores scroll events between a font landing and that relayout (`lateFonts.landing`, then `placeKeeper.holding`). When that font moved nothing there is no relayout, so the skipped scroll is counted then (`scrollUncounted`): without it the counter stayed at 0 when a font landed as the saved place was restored (found on the live reader, 2026-12-23).

# Going to a place in another section (2026-12-26)

- `scrollToBookmark` (`bookmark-manager-paginated.ts`) asks for the section and waits for `sectionReady$`. A window that changes size (a turned phone, the browser extension taking over a tab) sends that signal too, while the OLD section is still the one drawn: the place was then looked up there, the only try was used up, and the book opened at the start of the right section (3 of 16 openings with a resize in the first 0.2 s). It waits until `currentSectionIndex` is the section asked for; a newer place replaces a waiting one, and leaving the section drops it. Scroll mode never had this.
