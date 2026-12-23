---
paths:
  - 'apps/storage-server/src/cleanup/edits/**'
  - 'apps/web/src/lib/book-links/**'
  - 'apps/web/src/lib/calibre-edit/**'
  - 'apps/web/src/lib/components/calibre-edit/**'
  - 'apps/web/src/routes/library/book/**'
  - 'apps/storage-server/src/catalog/**'
---

# Calibre metadata on the book page and editing it from the reader

Moved word for word from CLAUDE.md (2026-12-12). Standing rules stay in CLAUDE.md; this file loads when you work on matching files.

**Calibre metadata on the book page: illustrators and links** (tier 3 item 1, branch `calibre-links-illustrators`, approved 2026-11-22; merged and deployed on the user's "Merge and deploy"; ttsu.db 30): the ingest reads `#illustrator` (by label) and `identifiers` into `illustrators`/`book_illustrators`/`book_identifiers` (the first index after migration 30 rewrites every Calibre book once); `illustrator:` search and plain text match illustrator names (server, parser bundle, offline Library); the byline "…, illustrated by …" links to `illustrator:"<name>"`; 画 Illustrator row; the 9 store and book-site links of a Calibre book from one table (`lib/book-links/links.ts`; direct from a saved id, else a search for the title and first author; Amazon only from `amazon_jp`); Settings › Library (Look, Book page, Links, Downloading books; per-device `bookLinks`, `bookLinksPlacement`, `bookLinksMoreAs`, `bookLinksSearch`). Design `docs/design/calibre-metadata-display.md`; decisions `decisions.md` "Calibre metadata on the book page: illustrators and links".

**Calibre metadata editing from the reader** (tier 3 item 2, branch `calibre-metadata-editing`, approved 2026-11-23; merged and deployed on the user's "Merge and deploy"; ttsu.db 31, cleanup.db 29, apply sidecar 1.5.0): the user's edits are field batches of their own stage (`EDIT_STAGE` 10) on the cleanup's write path (`Stage2Batches`), claimed before queued cleanup batches and between a running batch's chunks (`/cleanup-apply/edits/claim`), no metadata.db copy first; `set_fields` adds exactly `pubdate` and `rating`; the title sort is checked from the live metadata.db (calibre refuses `--template` remotely). Every field the user edits, confirms, undoes or changes in Calibre's own program is theirs (cleanup.db `user_fields`, its triggers, the planner and the verify): no cleanup pass changes it again. The ingest queues per-field changes (ttsu.db `calibre_field_changes`; `books.rating`/`languages` with their own `meta2_hash`; `cover_sig`) and the cleanup sorts out whose change it was (`edits/attribution.ts`). Code in `src/cleanup/edits/` (`edits.ts`, `history.ts`, `series.ts` the live name pair, `yours.ts`, `edit-routes.ts`) and `stage5/tag-list.ts` ("Tags you can pick"; new arrivals' stage 5 only). Web: the pencil in place of the 蔵書 seal, Edit details / History / Edit series (`components/calibre-edit/`, side panel = the modal frame's `placement="side"`), per-device `bookEditAs`, `seriesEditAs`, `bookRatingEmpty`. The app compiles Svelte `immutable`: never `bind:value` into an object's field. Design `docs/design/calibre-metadata-editing.md`; decisions `decisions.md` "Calibre metadata editing from the reader"; e2e `.tmp-e2e/cme/real` and `.tmp-e2e/scripts/cme-e2e.mjs`.

**The sorts follow what the form showed** (2026-12-23, decisions.md "Edit details keeps the title sort and author sort readings"): a title edit without a sort keeps a title-sort reading (`keptTitleSort`, read live), an authors edit without an author sort keeps an author-sort reading (`keptAuthorSort`); only a sort that is Calibre's own default follows the new value. Never send a computed sort or an empty author sort for an edit.

**Whose change it was** (`edits/attribution.ts`, 2026-12-23): a write of ours whose value is the one that changed is not the cause (`holdsValue`). Before, the first change in Calibre's own program after any write here to that field counted as that write: it never became the user's and the cleanup could overwrite it. A change of only the language or the rating doesn't move `calibre_last_modified`, so no rule may rely on the time window alone.
