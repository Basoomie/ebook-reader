---
paths:
  - 'apps/storage-server/src/cleanup/stage2*.ts'
  - 'apps/storage-server/src/cleanup/file-metadata.ts'
  - 'apps/storage-server/scripts/tier4-*'
---

# Stage 2 leftovers (tier 4)

Moved word for word from CLAUDE.md (2026-12-12). Standing rules stay in CLAUDE.md; this file loads when you work on matching files.

**Stage 2 leftovers** (tier 4, Part 1, branch `tier4-stage2-leftovers`; design `docs/design/cleanup-finish.md`; merged and deployed 2026-11-24 as eac00b42; **done 2026-11-24**: "Run the analysis again" + On wrote 61 changes on 23 of the 94 unwritten books, all 61 checked against Calibre with `/mnt/user/appdata/ttsu/repair/check-tier4-stage2.cjs`): three root causes in stage 2, no book-specific code. A value a later cleanup stage wrote (`applied_values` of any stage but 2) that Calibre still holds is Calibre's own (`CalibreFacts.owned`: that field leaves the Unknown/processed groups: review, never automatic, never normalized); the analysis finds a book not at its snapshot path by UUID in the live metadata.db (`currentCalibreEpub`; 4,277 books had been recorded `file_missing`); the cover sent to Calibre and Calibre's old cover are read from the book's current folder; the gate's title margin compares the file with Calibre's value before stage 2 first changed it (`ScoredBook.before`). Also: names Calibre splits at "and"/"with" (calibre 9.18 `string_to_authors`) go to review; a re-run keeps new-arrivals rows. Copy-run tool `scripts/tier4-stage2-copy.ts` (working copies + a NAS file listing). Part 2 (the 11 records without files) waits for a new-arrivals On run; deletion then by one-time commands on the user's word. Decisions: `decisions.md` "Tier 4 parts 1-2".
