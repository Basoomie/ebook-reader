---
paths:
  - 'apps/storage-server/src/audience/**'
  - 'apps/storage-server/src/audience-lookup/**'
  - 'apps/storage-server/scripts/audience-labels.ts'
  - 'apps/web/src/lib/library/audience*'
  - 'apps/web/src/lib/library/facets*'
  - 'apps/web/src/lib/library/query/**'
  - 'apps/web/src/lib/components/library/book-audience.svelte'
  - 'apps/web/src/lib/components/library/filter-panel.svelte'
---

# Whom a book is for: the Library's Audience filter (2026-12-28)

The user: "build it but dont include the subheading "Light novels and manga, plus all BL and TL"", on the approved prototype (https://claude.ai/artifact/MEEKmWUPsfwUuXJg35UezA). Design, measurements and decisions: `docs/design/readers-filter.md`.

- **Values** (`book_audience`, ttsu.db 53): 1 male, 2 female, 3 both, 4 not known; no row (or `auto` NULL) = no audience. Light novels, manga, and every BL / TL book in any format have one; BL and TL novels are always female. No 少年 / 青年 / 少女 / 女性 split (the user: "Keep male ／ female"). Never written to Calibre; a book's library decides nothing.
- **Where it comes from**: only what the cleanup already saved: `evidence_records` (online), stage 5's `ai_items` evidence, `manga_catalog_units`, and the BOOK☆WALKER / MyAnimeList pages in the fetch cache. It never asks a store and never spends anything. Each record or page is read once; its few facts stay in `audience_facts` under a stamp. Raise `FACTS_VERSION` (read.ts) when clues.ts reads something else, `AUDIENCE_RULES_VERSION` when a rule changes.
- **Rules** (`rules.ts`, the measured v7): its header says them. The one-sided imprints are a FROZEN list (`labels.ts`, written by `scripts/audience-labels.ts` from database copies), so a new book never changes what an imprint means. A change of a rule or the list is measured on copies first, every changed book looked at.
- **Extra answers** (`extra.ts`, ttsu.db 54 `audience_extra`, one row per book and source; the user, 2026-12-28: "List and automatic", "there must be 0 regressions to any books or series"): `list` = 2,418 light novels checked one by one (`checked-list.ts`, Calibre uuids, shipped with the server; each run saves the rows still missing under the app's book id, so a book keeps its answer when its uuid changes), `lookup` = a new arrival's own lookup (`note`: what it was told). Used ONLY for a light novel in `noClue` (rules.ts): nothing speaks about it, its series or the same title. Never over a rule's answer, never where sources disagree or for children's titles, never a clue for another book; `list` before `lookup`, yours before both. When the rules later say something else, theirs shows and the run logs the book ids.
- **New arrivals' own lookup** (`src/audience-lookup/`, the user, 2026-12-28: "List and automatic", "Build it"; design `docs/design/audience-automatic.md`): Off / Preview / On in the cleanup's settings (`arrivals.audienceLookup`, starts Off; `audienceAgainDays` 30). 45 min after a daily run ends, each new light novel in `noClue` that came after it was first switched on: one BookLive search (fetch container 1.11.1: it names itself, BookLive answers a browser-style agent with 403; a 403 makes the whole site wait, then pauses it), then, only with an answer, two models (`audience.primary` / `.secondary`) that are never told it. Filled only when all three agree and no volume says otherwise. Bookkeeping: ttsu.db 55 `audience_lookups`, one row per book; questions in cleanup.db under stage `audience`; the run's report reads both when it is opened (`report.ts`).
- **Measured, so frozen**: the matching rule (`booklive.ts`), the prompt and evidence (`prompt.ts`, `audience-b-v1`) and `MEASURED_MODELS`: 1,594 books, 2026-12-28. Changing one means measuring again first; Setup says so when other models are chosen. BookLive's "nothing found" page (404) is read too: the book can stand below it (34 of 1,629 answers). A failed or refused request is never "not found" (`classifyBooklive`), a failed question never an answer.
- **Runs** (`service.ts`): in a worker thread with read-only connections, 45 s after the start, after an index that changed books (at most every 10 min), and once a day a full look at every record (rewritten ones keep their row). The main thread is the only writer, 500 rows at a time.
- **Yours wins** (`mine`): for the whole series = every present volume of the same format, `mine_series` 1; a volume that arrives later takes the newest such answer in its first run. `mine` 0 = this one volume is automatic although its series is yours.
- **Search**: `audience:male|female|bl|tl|unknown` (also 男性向け 女性向け BL TL 不明; commas = any, `-` = not). male and female both find value 3. bl and tl are the genre tags. `readers:` is something else (読書メーター's count).
- **Panel**: the Audience rows are `AUDIENCE_TERMS`, appended to `TAG_TERMS` as `PANEL_TERMS` (`query/filter-panel.ts`); the server numbers stage-5 terms by `TAG_TERMS`, so never put anything between them. Fixed row order, no Any / All, no subheading. Hidden while the server has no answers (`audienceKnown`: a finished run that read store pages) and for offline copies without the field.
- **Accepted differences from the prototype**: the window uses the app's one modal frame (heading style, one-line title); Change needs the server.
