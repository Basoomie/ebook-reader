---
paths:
  - 'apps/web/src/lib/functions/file-loaders/epub/**'
  - 'apps/web/src/lib/server/epub/**'
  - 'apps/web/tests/epub/**'
  - 'apps/storage-server/vendor/epub-count.cjs'
  - 'apps/storage-server/vendor/epub-words.cjs'
---

# The reader's EPUB import (also the server's counter and the cleanup's reader)

One import code serves three readers: the reader opening a book, the server's character counter and the cleanup's stage 3 (both through the bundles `apps/storage-server/vendor/epub-count.cjs` and `epub-words.cjs`; rebuild with `pnpm build:server-counter` and `pnpm build:server-words` in `apps/web` after any change here, a test fails otherwise). A change here changes all three.

**Books whose reading order is their pictures** (branch `picture-spine-epub`, 2026-12-22; the user: "A. Make these picture-only files readable", then "Deploy it"). Found while measuring Bookmeter's two-copy matches: 809 books of japanese-library (50.9 GB, all 集英社; 269 titles held twice) and 6 of manga-library failed with "Unable to find valid body content while parsing EPUB". They are the publisher's picture-only files: `META-INF/container.xml` lists `OPS/standard.opf` then `OPS/advanced.opf`, the spine lists `image/jpeg` manifest items directly with no XHTML page, the nav is a bare `<nav>`, and the ncx points at the pictures. `generate-epub-html.ts` threw for a spine entry with no html and no fallback.

- **The rule:** a spine entry that is a picture (manifest `image/*`) and has no html of its own or through its fallback is read as one page holding that picture (`pictureOf`, `itemIdToPictureRef`). Every entry that was read before is read exactly as before: an entry with an xhtml fallback still reads the fallback (a test holds this).
- **`EPUB_COUNT_VERSION` stays 1.** No book that was counted before counts differently; a bump would recount every book.
- **What a deploy does by itself:** the reader opens these books and new arrivals of this kind are read and counted. Nothing is recounted: a failed count is retried only when the file or the counting rules change or on `cli counts retry` (`count-service.ts`), and stage 3's daily take-in keeps an unchanged file's read error (`takenAsRead`). A full stage 3 analysis re-reads every book, because the counter build id changed.
- **Not done, on purpose:** the recount of the 809. "Move manga to the manga library" is On and holds books whose count failed (`move/select.ts`, `no_count`); with a count of 0 they are no longer held. What the move and manga-library's duplicates stage then do is not measured: rehearse on copies first. Removing a duplicate copy stays the user's decision.
- **Measured** (the NAS, read only, the stage's own reading call with the branch's bundle over every book whose stored error is "no valid body content"; `repair/p4/omf-measure*.cjs`, removed after): japanese-library 809 of 809 read, all picture books with 0 characters, 125 to 1,125 pages (median 204); manga-library 6 of 6. The first run used the bundle of `ddb5adc7`, the second the final one (`d0891c9e`, counter build `cad33b9ba962303b`). Of the 269 titles held twice, a random sample of 41 pairs (40 random and the known free edition) compared by stage 3's own picture code and rules in an index with the library's 598 picture books: 40 "the same pages" (tie on which to keep), 1 "different editions (無料): both stay", 0 pairs with any other book. The other 228 pairs: not measured.
- **Seen in the built reader** (fresh install, default settings, a local server on a one-book library holding a real 125-page volume; 1211 px and 375 px wide): the server counts it, the book opens with one picture a page and pages turn. Every picture is blurred with ネタバレ until tapped: the reader's "Blur images" setting, which starts on, applies to these pages like to any picture. Not changed.
- Tests: `apps/web/src/lib/server/epub/picture-spine.test.ts` (a file of that shape: pages in order, empty text, no chapters from the bare nav, chapters from a nav that names pictures, a text page among pictures, the fallback case).
- A picture whose file name holds `&` is not matched after the page is written out again; that was so before for any picture and is left alone.

**Files an EPUB lists but doesn't contain** (branch `claude/confident-sinoussi-ece9b9`, merged and deployed 2026-12-22; the user: "A. Warn, then open" for a missing page, "A. Everything except pages" for what may be skipped). The import used to stop with `item … not found` whenever a manifest href had no zip entry. Two causes: the href is in web-address form and the entry is not (`Orwell%20-%201984…`), or the file really is missing.

- **Names:** the exact name first, as before; only when it is not there, the decoded one (`decodeHref`). `extractEpub` gives such an entry's own name in `entryNames` (the server serves a book page's illustration by it).
- **`missingFiles`** (`missing-files.ts`), chosen by who imports. `refuse` is the default: any missing file stops the import. `skip-files`: only a missing page does. `mark-pages`: a missing page becomes a notice page. A page is what the reading order names, resolved as `generate-epub-html.ts` does.
  - The reader (`loadEpub`): `mark-pages`. `open-calibre-book.ts` asks before it stores a book with missing pages (`confirmMissingPages`); a copy already here opens without asking.
  - A stored copy whose library file changed (`file-updates.ts`): a file that lacks something the copy has never replaces it (`losesStoredParts`).
  - The server's counter, audiobook script and illustrations: `skip-files`. A book with a missing page stays "failed", never counted on partial text.
  - The cleanup's text readers (`bookTextForServer`, `bookWordsForServer`: stage 3, new arrivals, the check of converted books): `refuse`, so an incomplete file can never win against a whole copy.
- The notice's words are `aria-hidden`, which every character and word count leaves out. No apostrophes in it: vertical text puts a gap after them.
- **`EPUB_COUNT_VERSION` stays 1:** no book that was counted counts differently. A book that failed for this is recounted only for a new file or on `cli counts rebuild --book <id>` (done for the five countable ones at the deploy, 2026-12-22). Not `counts retry`: it resets every failed count, the 809 held-back picture books above included.
- Seen, not changed: `Steve McConnell/Code Complete (60)` opens in Chrome, but the server's counter runs out of memory on it (jsdom), so it has no count.
- Tests: `apps/web/src/lib/server/epub/missing-files.test.ts`, `open-calibre-book.test.ts`, `offline/file-updates.test.ts`.
