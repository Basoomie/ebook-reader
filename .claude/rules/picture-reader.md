---
paths:
  - 'apps/storage-server/src/pages/**'
  - 'apps/storage-server/src/api/page-routes.ts'
  - 'apps/storage-server/src/progress/sources/pages.ts'
  - 'apps/storage-server/scripts/picture-books-pass.ts'
  - 'apps/storage-server/tests/book-pages.test.ts'
  - 'apps/web/src/lib/picture-reader/**'
  - 'apps/web/src/lib/components/picture-reader/**'
---

# The picture reader (manga, picture books) and text over the pages

Design agreed by the user 2026-12-23 ("Agreed"): `docs/design/picture-reader.md` (seven packages; the user's decisions in section 1; "It must work flawlessly on all devices", in every situation text books work in, offline included; never ask which devices or modes they use). Package 1's plan `docs/design/picture-reader-p1-plan.md` (three stops; go-ahead 2026-12-23). The "Text from the pages" whole-library run stays off until all packages are done (the user).

**Package 1, stop 1: the server knows every book's pages** (branch `claude/image-book-reader-support-ac290c`, built 2026-12-23, not merged, not deployed; ttsu.db 47). Nothing a reader of the app sees changes.

- `src/pages/book-pages.ts` `readBookPages(zip)`: the pages are the pictures the spine documents show, in order, by the same patterns as the PC's page reading (`apps/gpu-worker/ocr/pages.py`: `<img src>` and SVG `<image href>` in the document's order; change both together). Pages here that the job's step does not have: a spine entry that is itself a picture (the job's step finds no page in such a book), and a document with text and no picture (a text page). A document with neither is no page. Only the ZIP directory, the package file, the contents files and the spine documents are read, never a picture: a picture is its path plus the CRC-32 and size the directory records, so the list's `version` (16 hex) stays the same when Calibre rewrites metadata and changes when a page, its picture, the order or the direction changes.
- Documents near each other in the file are read in one long read (`readEntries`, through up to 1 MB between two of them, 16 MB a read; `ZipFile.readRaw`): in many picture books documents and pictures alternate, and one read per document is a disk seek each (8 s for one book over the share).
- **Never the character counts.** The characters counted here (`textChars`: body text, no spaces, no ruby readings) only tell text from pictures. Nothing in `src/pages/` may use or change the counter, the import bundle, its version or `EPUB_COUNT_VERSION` (a change there recounts every book and lets the 809 held-back picture books move: `.claude/rules/epub-import.md`).
- The rule (`isPictureBook`): at least `minSharePercent` of the spine documents show exactly one picture (or are one), and the book's text is at most `maxChars`. The two numbers are synced global settings read per user (`picture-rule.ts`: `pictureBookMinSharePercent` 90, 50-100; `pictureBookMaxChars` 2000, 0-20,000 = `MAX_RULE_CHARS`). Their rows in Settings › Reader › Picture books come with stop 2; until then the server uses 90 and 2000. The answer is worked out when asked, from stored facts: a changed number needs no file read.
- ttsu.db 47 `book_page_facts` (one row per book: what the index knew of the file `source_key`, the file's own size and modified time, the counts, `complete` 0 when the pass stopped reading past 20,000 characters, `status` ok/error). `PAGE_RULE_VERSION` in the row: bump it when the same file would give other facts.
- `PageService` (`page-service.ts`): `list` (a book's pages; kept in `CACHE_DIR/pages/<aa>/<book id>.json` with where each picture lies in the file, 8 lists in memory), `picture` (one page's bytes by that place: a stat and one read; another file identity makes a new list first), and the pass: after every index (`indexer` wakes it like the thumbnails), newest first, one book at a time (`PAGES_PAUSE_MS` 50 between books, `PAGES_BACKGROUND=false` switches it off), a file Calibre only touched keeps its facts without a read, a mostly-picture book's list is kept for its first open, and a pass that found nothing left is not made again until `bookListVersion` changes. Its library-wide looks go a window of 2,000 books at a time (`added-walk.ts`). Progress source `book-pages` (the stall alert).
- Requests (`api/page-routes.ts`): `GET /books/:id/pages` (token) `{version, direction, pictureBook, facts, pages:[{n, kind:'picture', url, crc32, bytes, spread?} | {n, kind:'text', chars}], contents:[{label, page}]}` (`n` and `page` from 0); `GET /books/:id/pages/:version/:n` (signed URL like the illustrations, or the token; immutable; 409 `changed` when the list is no longer that version); `GET /pages/status`.
- The whole-library list before the rule is ever switched on: `scripts/picture-books-pass.ts <copy of ttsu.db> <calibre root>` (the pass on a copy; never opens a live metadata.db).
- Tests `tests/book-pages.test.ts`.
