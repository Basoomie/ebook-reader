---
paths:
  - apps/storage-server/src/cleanup/pipeline/**
  - apps/storage-server/tests/pipeline-steps.test.ts
  - apps/storage-server/scripts/pipeline-whole.ts
  - apps/storage-server/src/cleanup/arrivals/run.ts
  - apps/storage-server/src/cleanup/**/pass.ts
  - apps/storage-server/src/cleanup/stage4/link-discovery.ts
  - apps/storage-server/src/cleanup/stage4/bookmeter-more.ts
  - apps/storage-server/src/cleanup/stage4/bookmeter-listing.ts
---

# One pipeline for new books (P0-P5)

**The plan** (the user, 2026-12-13, "Q2: approved"; decisions.md "One pipeline for new books"): a fix lives in exactly one place, the step every book goes through; that step runs on new books in the daily new-arrivals run and on the whole library on request or when its rules change; no repair is left that new books never get. The user's hard rule for all of it: "any change must be a unilateral improvement, with absolutely 0 regressions for any book or series."

**The quality check in place of a daily spot check** (the user, "Q1: your recommendation" = option A, approved rules): a daily step writes only while its rules are the version whose whole-library spot check the user passed; after a rules change it only lists until a new one is passed. A second automatic proof per change (option B) is measured in its own package and added only if it scores well.

**P0** (branch `pipeline-p0-steps-list`; changes no book and no result; not merged: waits for the user's word):

- `src/cleanup/pipeline/steps.ts` `PIPELINE_STEPS`: every stage, card, one-time pass and `cli cleanup` repair, with how a book the daily run adds gets it (`daily.kind`: `run-phase`, `continuous`, `in-step`, `source-fixed`, `not-book-data`, or `gap` with the package that closes it) and whether that was read in the code (`checked`; false counts as a gap of `verifyIn`).
- `tests/pipeline-steps.test.ts` reads the code (the service's `round`, every `again()`, `oneTimePassesDone`, the `cli cleanup` help, `RUN_PHASES`) and fails when something is not on the list or the gaps differ from `KNOWN_GAPS`. **A new pass, one-time pass, loop, run phase or cli repair goes on the list; `KNOWN_GAPS` only ever gets shorter.**
- The proof "scoped = whole": `pipeline/compare.ts` `compareResults` and `scripts/pipeline-whole.ts` (`run`: a card's "Look again" as a Preview on a working copy under `.tmp-e2e`, stored answers only, results per book; `compare`: exits 1 on any difference or when a run stopped at an answer nobody fetched). Run for real on the 2026-12-13 snapshot: More direct links, japanese-library, 287 books, as measured.
- "Write them too" is gone (the stage-4 card's line, `POST /cleanup/stage4/repropose-undone`, `Stage4Ai.undoneBooks`/`reproposeUndone`): on the 2026-12-13 snapshots it would act on 0 books in both libraries (all 138 undone stage-4 rows are four test batches of 11-20 to 11-22).
- Moved to P2: a "Look again" for More Bookmeter matches (a new run would ask the AI again about every near miss and checks Undo only within its own run).

**The gaps** (measured on copies of the 2026-12-13 snapshots; the full table is in decisions.md): P1 Ids of another volume and Ids on several books (a new book's ISBN is never checked against openBD: `refusesId` skips an ISBN never asked about and stage 4 never asks); P2 More direct links, Store links in a series, More Bookmeter matches; P3 Bookmeter links, Series from RanobeDB; P4 stage 4's library-only fixes (text pages, the two series holds, 608 books left `ready`, unreadable files, converted imports in re-decides) and the reported ones not yet read in the code; P5 the cards folded into one pipeline on /cleanup. Replaced books, Series under two names and Converted books already run by themselves.

**Every package**: its own branch, the scoped step proven equal to the whole-library run on a live copy, every changed book checked, nothing retired without that proof, then stop for review.
