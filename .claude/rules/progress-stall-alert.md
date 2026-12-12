---
paths:
  - 'apps/storage-server/src/progress/**'
  - 'apps/storage-server/src/cleanup/arrivals/step-line.ts'
  - 'apps/storage-server/tests/run-stall-alert*'
---

# The stall alert of long-running jobs

Moved word for word from CLAUDE.md (2026-12-12). Standing rules stay in CLAUDE.md; this file loads when you work on matching files.

**The stall alert of long-running jobs** (branch `claude/run-stall-alert`, plan approved 2026-12-01 "Approve, build it", after new arrivals run 34 sat an hour in one step with a count that never moved; merged and deployed 2026-12-01 as f51e4fdf on the user's "Merge and deploy"; no migration of its own): `src/progress/` registers one source per kind of long-running job (Calibre stages 1-5, the passes with cards, batches, Calibre's trash, new arrivals runs, audiobook stages 1-6, daily runs, switch, covers, the fetch queue per site, Series from RanobeDB), each reading the progress its bar already shows; the notifications watcher keeps when each last moved (ttsu.db `notification_state` `progress_marks`) and sends `run_stalled` (Library and data, on) once per stall after `waits.runStalledMinutes` (15), a `run_stalled_cleared` digest line when it moves again; a wait the job records (its reason) or a step waiting on something with its own entry (fetch, batch, apply helper, disk) never alerts. New arrivals set their step line only through `arrivals/step-line.ts` (`showStep` with a count on the bar, `waitFor` with a reason; a test reads the code). **A new long-running job gets a progress source; a new arrivals step a count.** Tests `tests/run-stall-alert.test.ts`, `tests/helpers/step-counts.ts`; design `docs/design/run-stall-alert.md`; decisions `decisions.md` "The stall alert of long-running jobs".
