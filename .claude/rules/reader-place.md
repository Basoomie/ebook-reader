---
paths:
  - 'apps/web/src/lib/components/book-reader/reading-place*.ts'
  - 'apps/web/src/lib/components/book-reader/on-screen.ts'
  - 'apps/web/src/lib/components/book-reader/relayout.ts'
  - 'apps/web/src/lib/components/book-reader/book-reader-paginated/**'
  - 'apps/web/src/lib/components/book-reader/book-reader-continuous/**'
---

# The reading place across a font, size, line height or indentation change

- `exploredCharCount` can't carry the place through a new layout: it moves only at the end of a paragraph (text node), so inside a long paragraph it is the paragraph's start. `reading-place.ts` holds the exact first character on the screen instead (a number of non-space characters in the section or book, never a DOM node: sections are drawn again on entry, whispersync wraps text).
- The place is read BEFORE the new look is drawn: `$: holdPlaceBefore(fontSize, …)` in both readers runs before Svelte patches the page, and `fontSwapsIn$` (`server-fonts-browser.ts`) fires just before a downloaded font is registered. `relayoutInPlace` in `routes/b/+page.svelte` runs 350 ms later, when the old layout is gone. A new setting that changes the layout in place must be in the `changes(...)` list there AND in both `holdPlaceBefore` calls: a held place no relayout comes for is dropped after 5 s, and the change then keeps no place.
- While a place is held, scroll mode ignores scroll events: the browser scrolls by itself when text above grows (scroll anchoring), and the paragraph positions are still the old layout's.
- `ReadingPlaceKeeper` keeps the same place for as long as the page the last change made is showing, also after turning away and back. That is what stops drift; taking the new page's start each time moves back up to a page per change.
- Scroll mode knows that page by where the place's line stands (`laidOut` in `book-reader-continuous.svelte`), to within half a line, not by the scroll position: PageDown then PageUp can end a pixel off. The count the layout started from is kept with it: turning pages replaces `prevIntendedCharCount`, and starting from the new one slid the page up a paragraph per change (measured 2026-12-22).
- Pages mode shows the page holding the character. Scroll mode first goes where the count says and moves on only when the character isn't wholly on the screen, so places that were right before look the same.
- `previousIntendedCount` taken while paging back into a section is the section's start (nothing is measured yet); `onContentDisplayChange` corrects it. A window resize uses it too.
