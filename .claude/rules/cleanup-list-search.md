---
paths:
  - 'apps/storage-server/src/cleanup/list-search*.ts'
  - 'apps/storage-server/src/cleanup/routes.ts'
  - 'apps/storage-server/tests/cleanup-list-search.test.ts'
  - 'apps/web/src/lib/cleanup/list-find*.ts'
  - 'apps/web/src/lib/cleanup/cleanup-api.ts'
  - 'apps/web/src/lib/components/cleanup/**'
---

# The search box in the cleanup lists

(branch `claude/cleanup-list-search-dc84ef`, 2026-12-27; the user: "Every list: no search box", "Yes, as recommended", "Yes, build it"; no migration, no new setting. The approved prototype: `docs/design/prototype/src/find.js`; what each list needs: `docs/design/cleanup-list-search.md`.)

- **Which lists**: every list of books, files, series or authors with more than 20 rows (`FIND_OVER`, by the whole list's count, so the box stays while a search leaves fewer). Never: spot checks and random samples, the stores one by one, labeled books and their tables, term counts, daily runs, the Audiobookshelf snapshots.
- **It searches the whole list, inside the picked filter**: `?q=` on the list's own route. Every word must match (at most 8 words, 200 characters); width and case are ignored; title, author, series, or the row's own text (`found.text`: a file name, an author). A publisher does not match. A book is found by the reader's title of today, not an old title in a change.
- **Server**: a list route is registered with `list(...)` (`list-search.ts` `listRoute`), its count and page statements take `found.book` / `found.change` / `found.batch` / `found.text`, and with a search they run in one worker thread with read-only connections, never on the main thread. The answer carries `q`; without a search the SQL and the answer are as before. **A new long list: `list(...)` on its route and `found.…` in both statements.**
- **What a list must wait for** (the audiobook rows' Audiobookshelf links) goes in `list(path, handler, finish)`: the handler stays synchronous (it is run again until the worker has answered), `finish` gets the page of found rows once; a refusal is never finished.
- **Web**: `StepListView` with `search` (and `searchBy` 'files' / 'series' / 'authors'), the request through `api.finding(finding)`, a late answer dropped with `newestOnly()`. `finding` refuses an answer without `q` (an older server would show the whole list as found).
- **State kept in an object**: components compile `immutable`, so `lists[x] = …` alone redraws nothing until something else does; assign a new outer object (stage 5's lists showed the old count for a second or more).
- A phone's panel with a box keeps its full height (`step-panel.svelte`, `:has(.sf)`): sized to its rows, the box jumped down the screen when a search left few.
- Esc with text clears it; the next Esc closes the panels, as before.
