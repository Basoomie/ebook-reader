---
paths:
  - 'apps/storage-server/src/cleanup/series-pairs/**'
  - 'apps/storage-server/src/cleanup/stage4/proposals.ts'
  - 'apps/storage-server/scripts/series-pairs*'
---

# Series under a short and a full name

Moved word for word from CLAUDE.md (2026-12-12). Standing rules stay in CLAUDE.md; this file loads when you work on matching files.

**Series under a short and a full name** (tier 4, Part 3, branch `tier4-series-pairs`; design `docs/design/cleanup-finish.md` Part 3; stops 1-3 in `cleanup-reference/tier4-series-pairs-stop{1,2,3}.md`; merged and deployed on the user's "Merge and deploy", last as db80661f; cleanup.db 31; **done 2026-11-23**: written on the user's "Write now", 104 pairs merged, 292 books moved (batch ad3870b3), Calibre and the reader's index 292/292 as written (`/mnt/user/appdata/ttsu/repair/check-series-pairs.cjs`), 4 stage-4 items closed and 21 re-pointed; 107 pairs stay on the card's "To decide" list as review items): pairs of series names where one name's key starts the other's (`src/cleanup/series-pairs/pairs.ts`: groups, signals, the rules measured on an 80-pair sample checked against the store pages; only store records stage 4 accepted count; a clash is counted per book and only holds a merge; a name filed under two store series is never merged automatically) and the pass (`series-pairs/pass.ts`, its own Off/Preview/On, card "Series under two names" on /cleanup with the review list Merge / Keep separate / Forget my choice; Merge refused where two books would share a number or a series is yours). One record per pair shared with the series editor (`series_pair_decisions`, `decided_by`). Merges are stage-4 `series` proposals under `series-pairs:<run>` (the short name kept as written, each book's number kept) written by stage 4's field batches, Undo per batch; after the write, stage 4's open series proposals of those books follow the merge, and stage 4 deciding again keeps a name merged into the current one (`proposals.ts` `mergedSeries`). Rehearsal `scripts/series-pairs-rehearse.ts`, measuring tools `scripts/series-pairs-{extract,sample,measure}.ts`, e2e `.tmp-e2e/spe/e2e`. Decisions: `decisions.md` "Series under a short and a full name". The card stays On; a pair you merge from the list is written by its next step.
