---
paths:
  - 'apps/web/src/lib/components/book-reader/page-curl/**'
  - 'apps/web/src/lib/components/book-reader/book-reader-paginated/**'
  - 'apps/web/src/lib/components/book-reader/mouse-drag*.ts'
  - 'apps/web/src/lib/data/page-turn-animation.ts'
---

# The page curl (Settings > Reader > Turning pages > Page turn animation)

- Per device, off by default (the user, 2026-12-24: "an optional setting defaulted to the current behavior"). Off, in E-ink mode, with reduced motion, in a browser without view transitions, and over a chapter's edge (the next chapter loads first), a turn is exactly `flipPage` as before.
- The choice is in two places, the same store and options (`PAGE_TURN_OPTIONS`): Settings, and the Appearance panel inside a book under Reading (pages mode only), where the user first looked for it (2026-12-24).
- The browser's picture of the page being LEFT (a view transition, works on plain http) is folded over the real page arrived at. Never make the arriving page a picture or show it only at the end: the user saw that as a "pop". So `view-transition-name: none` is set on the root inside the callback.
- Only the user's own turns curl: they call `turnPageByUser` / `PageCurl.turn`. Audio following, read-aloud, the pacer and jumps call `nextPage` / `flipPage` / `scrollTo`, which stay instant; `beforeMove` puts a running curl in order first. A new control the user turns pages with calls `turnPageByUser`.
- While a finger holds a page it is only `peek`ed at: no `virtualScrollPos$`, no `pageChange$`, so the place, count and tracker don't move. `endPeek` then `flipPage` on letting go. `peekTarget` mirrors `flipPage`'s arithmetic: change both together (`page-manager-paginated.test.ts` compares them).
- The parts are placed by paused animations on `documentElement`'s pseudo-elements. Cancel them at the end: left alone they apply to the NEXT turn's parts and push the paper off the screen (found 2026-12-24 after four turns, not on the first).
- `page-back.ts` draws the back's text on a canvas from the text's rectangles; it never touches the book's DOM (Yomitan, whispersync). Hidden furigana and all pictures are left out, so no spoiler shows. The element with the columns has the box of the chapter's first page only: never skip it as off the screen.
- `drag.ts` keeps every quick swipe that turned a page before the curl turning it. Selected text, and a mouse drag that starts on text, never take the page.
- Checking it: take turns first, then look (one turn hides leftovers). Two screenshots compared on Windows differ at letter edges (ClearType is off during a turn); the text's place must be the same.
