---
paths:
  - 'apps/storage-server/src/metadata-export/**'
  - 'apps/storage-server/src/api/bulk-download-routes.ts'
  - 'apps/storage-server/tests/metadata-export*'
  - 'apps/web/src/lib/library/metadata-download*'
  - 'apps/web/src/lib/library/library-sizes*'
  - 'apps/web/src/lib/components/library/library-sizes.svelte'
  - 'apps/web/src/lib/library/zip-job.ts'
  - 'apps/web/src/lib/components/library/metadata-download-dialog.svelte'
  - 'apps/web/src/lib/components/settings/settings-calibre-metadata.svelte'
---

# Downloading Calibre's metadata

Settings › Data › "Calibre metadata" (whole libraries: Excel, CSV or Calibre's own database) and select mode's Download › "Details" (the selected books: Excel or CSV), both through `metadata-download-dialog.svelte` (2026-12-26, branch `claude/calibre-metadata-download-48fba2`; the user's words and the bar: `decisions.md` "Download the metadata of my Calibre libraries").

- **Read the index's copy, never the live metadata.db or the catalog.** `CACHE_DIR/calibre/<id>.db` holds every book; the catalog only those with an EPUB (413 of japanese-library's books have none).
- **Nothing is tidied.** A value leaves as Calibre has it, invisible characters and blank lines included; only a description with HTML tags becomes plain text. (Trimming changed 10 of 2,661,162 values in the first check.)
- The table is written on a thread (`export-worker.ts`), 500 books at a time. Every identifier type and every custom column with a value gets a column of its own, so a new one needs no code.
- Excel cells are typed by `table-files.ts` (text stays text: ISBNs, "0123", "=…"), without a library. Selected books are matched by Calibre id and uuid; one the copy no longer holds is named, never swapped.
- The download is a `BulkDownloads` job (`/books/download-zip/:token` follows and cancels it). Its files wait in `CACHE_DIR/metadata-exports`: the newest 3 jobs, one hour, emptied when the server starts.
- **"Copy to share"** (`share.ts`, 2026-12-25) is lists of what goes in, never of what stays out: tags of the stage 5 vocabulary and Google's categories, IDs of public shops and book sites with a real value, the custom column #illustrator. A new column of the table is about the book (shared) or about the user's copy (inside `shape.share ? [] : …`, header and row both). Real tags name collections and habits (`TMW-collection-1`, `my_rip`, `10_ToRead`), and `asin`/`mobi-asin` come from inside the file.
- **"Library sizes"** (Settings › Data › Library server, 2026-12-27, branch `claude/calibre-library-storage-size-4e7288`; the user approved the mock with "Build it"): `GET /metadata-export/libraries` also gives `bytes`, the sum of Calibre's `data.uncompressed_size` over every format in the same copy, never a folder scan. Covers, Calibre's details files and its trash are not in it, and the row says so. Measured 2026-12-27: of 150 random books per library all 464 files had exactly the recorded size.
- Check on real copies: list each library with `calibredb list --for-machine` and compare every value of the downloaded file with it.
