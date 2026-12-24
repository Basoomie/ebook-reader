# CLAUDE.md

Self-hosted fork of ッツ (ttu) Ebook Reader with integrated whispersync, served from the user's Unraid NAS.
The app works today. Every change must be intentional and must not break reading.

## Done means (user-facing work)

Read this before calling anything done (user's choice, 2026-12-11, after setup gaps reached the user).

- `pnpm check` (eslint, svelte-check, the server's tsc), `pnpm format:check`, `pnpm test` (web and server) and the full builds (`pnpm build`, `npm run build` in `apps/storage-server`) pass, plus `pnpm e2e` (the fresh-install browser test) when pages, settings or startup changed. The pre-push hook runs lint and formatting on the pushed files, the types of each app they change (`tools/push-checks.mjs`; everything when a shared config changes) and the tests related to the pushed files (`tools/related-tests.mjs`: the web's on every push, the server's too on pushes to `main`; a whole suite only when the push changes what every test uses: the user, 2026-12-14): never push with `--no-verify`. Push to main with `node tools/push-main.mjs [HEAD:refs/heads/<branch>]`: it holds the push lock on GitHub (`tools/push-lock.mjs`, one push to main at a time, so no push is ever refused because another landed first) and merges main's newest commits first; every check is of the pushed commit (`tools/push-gate.mjs`: lint and formatting read the pushed files' text from it, never the disk; types and tests run only once git finds the disk equal to it, else the push stops at once and names the files). By hand, run the related tests or named test files, never a whole suite (the PC's test-guard, `C:\Data\Projects\local-ttsu\tools\test-guard`, refuses it).
- Every new server setting, stored key or helper token is in `apps/storage-server/src/readiness/registry.ts` with the words the user sees, its Settings link, how it starts and why; a stored key gets a read-only Check (`src/readiness/key-checks.ts`, the store's `checkSecret`). A new global synced setting that starts off or empty goes in `apps/web/src/lib/setup/global-settings.ts`. `tests/readiness.test.ts` and `lib/setup/global-settings.test.ts` fail otherwise.
- A feature that isn't set up refuses to run and says what is missing, with links (its entry in `src/readiness/features.ts`, shown in Settings › Setup). It never runs half set up.
- Settings live in Settings. Nothing the user must set sits only on a working page.
- The final report lists every setting the user must set and every default that starts off or empty, copied from Settings › Setup (its To do and Features lists, which come from `registry.ts` and `features.ts`) and `lib/setup/global-settings.ts` (Setup no longer shows the latter: the user removed its "Every setting" view, 2026-12-13), and every choice you made on your own.

## Design docs (read before starting any work)

- `docs/design/design-doc.md`: the agreed design (v1), organized by system. Section 13 maps it to current code; section 14 lists risks.
- `docs/design/dependency-map.md`: work packages (WP1-WP19), their prerequisites and the agreed phase order.
- `docs/design/decisions.md`: the log of individual decisions and verified facts about the code and the NAS.

If code and docs disagree, or a task needs a decision the docs don't cover, STOP and ask. Do not guess or silently extend the design.

## Current phase

Phases 0-5 are done and deployed; Phase 6 (the Calibre library cleanup), the audiobook cleanup (WP21-22), the English books, manga, ratings, reviews, summaries and the library features are built, each described in `.claude/rules/*.md` (one file per subject, loaded when you work on its files; read the matching file before working on a subject whose files it doesn't name). `docs/design/dependency-map.md` and `decisions.md` hold the detail.

Before any further cleanup (WP20) work, read `docs/design/decisions.md` "WP20 lessons and testing rules" and "WP20 lessons (2)" through "(4)"; before audiobook cleanup (WP21) work, "WP21 lessons (1)".

Code rules learned the hard way (each comes from a feature in `.claude/rules/`; kept here because they apply everywhere):

- **Never hold a read lock on a live metadata.db for more than a moment, and never copy it in one step.**
- **Never query a live metadata.db by uuid, or at all on the main thread, outside live-book.ts.**
- **A new library-wide query or loop on the main thread is cut into slices; time it on a copy at the live size.**
- **A migration that recreates `proposed_changes` or `calibre_arrival_files` must recreate their count triggers.** The same for `fetch_requests` and `batch_items`.
- **A new planner ends with `createApplyBatch`, never `createBatch`.**
- **A field write never accepts another stage's value as its base.**
- **A new long-running job gets a progress source; a new arrivals step a count.**
- **Measure rules changes with the series order cleared, as a deploy decides.**
- Never use `saveLink` for path rewrites.
- Never compute stats totals separately on the server (use the bundled Stats code).

Every modal uses `apps/web/src/lib/components/modal/modal.svelte` (2026-11-21, decisions.md "One modal frame for every dialog"): header (title, subtitle, ✕), `modal-section.svelte` sections, a footer only when there is an action (no Close/Cancel beside ✕; a question, `role="alertdialog"`, keeps Cancel and has no ✕), `dirty` for unsaved typing. Esc, ✕ and a click outside close every modal (`modal-stack.ts`), and on phones a swipe down from the header or a body at its top (`sheet-swipe.ts`; the book page's expanded picture swipes away up or down); open dialogs with `dialogManager.open()`, which settles however they close. Reader side panels close on an outside tap through `panel-dismiss.svelte`. The on-screen keyboard (2026-11-22, decisions.md "The on-screen keyboard"): while a text box is focused on a touch device the reader ignores the shorter viewport (`lib/functions/on-screen-keyboard.ts`), and the modal layer and `.c-reader-panel` follow `--c-kb-inset`/`--c-vv-top` so they sit on top of the keyboard; never size the reader from the viewport without `nextReaderSize`.

Buttons (2026-11-21, decisions.md "Buttons: one modern set across the app"): `c-btn-primary` (one per screen or dialog), `c-btn-secondary` (soft fill, no outline), `c-btn-ghost` (view controls, rows, Close), `c-btn-danger` (destructive confirmations only); a pressed toggle (`aria-pressed`) is a tint, and a mode button turns into a filled Done. Sizes come from tokens (`--c-btn-h`: 48 px touch and E-ink, 40 px with a mouse): use `c-btn-sm` and `c-btn-icon`, never fixed `h-12`/`min-h-[…]`; filter chips and tags are `c-chip`/`c-chip-sm`. 10 px corners everywhere; no per-component radius.

The reader's bars (2026-11-22, reader toolbars session 1, decisions.md "Reader toolbars session 1"; design `docs/design/reader-toolbar.md`): the top bar and the bottom bar's left side are built from two per-device lists, `readerToolbar` (entries in order, `bar` / `menu` / `hidden`, incl. the menu button, a `gap` and the `speed` readout) and `readerBottomBar` (six entries, `shown`), in `lib/reader-toolbar/`. Show what `resolveTopBar` / `resolveBottomBar` give, never the stored list; a new button goes at the END of the defaults as hidden (decision 7; one exception, the user's choice 2026-12-24: `otherReader`, the switch between the text and the picture reader, starts in the menu). Every button keeps its own condition and event, and keys work whether or not it is shown. Edited in Settings > Reader > Toolbars (session 2, 2026-11-22, decisions.md "Reader toolbars session 2": `components/settings/toolbar-settings.svelte`, edits in `toolbar-edit.ts`, words in `toolbar-labels.ts` shared with the settings catalog); the old Anki / Read aloud / return-marker switches are only its bottom-bar rows now. The automatic Save my place never closes the top bar (`autoSavePlace`; the manual one and B do).

The old sync is off. Still don't change the migration pages or the old-sync switch. Existing `stat-day` rows stay frozen as "before device tracking": never delete or rewrite them. Don't rewrite existing position records.

Stop condition: each work package is finished on its own branch, with a summary of what changed, how it was verified, and anything unexpected. Then stop for review. Do not start the next work package or phase without approval.

## Standing rules

- **Zero regressions (unbreakable).** Every change to the library, the cleanup's rules or its data must be a pure improvement: no book or series may end up worse than it is now, in any field. Values known to be wrong are never written, and a write that includes them is never offered as an option ("On now, fix later" is not an option; Undo is not a fix). Before any write, On or deploy that changes results: the before/after on live copies, every changed book checked, and every spot-check or labeled item marked wrong resolved (fixed and checked again, or held out of the write). If anything known-wrong remains, the only options to offer are fixing it or holding those changes. "Measured accuracy is good" or "most changes are right" never justifies writing the wrong ones.
- Never write into or near Calibre-managed ebook folders. Calibre libraries are read-only to this app: the storage server and the web app never write to them. The only writer is the cleanup apply sidecar (`ttsu-cleanup-apply`), only through the running Calibre content server via `calibredb --with-library http://…`, and only for cleanup batches and the user's edits from the reader (decided by the user for the Phase 6 cleanup, 2026-11-13; the user's edits added with Calibre metadata editing, 2026-11-23).
- Preserve whispersync's match/re-match/reset semantics; do not "improve" them.
- Keep audio out of the replicator.
- The app is served over plain http (HTTPS deferred). Feature-detect every secure-context API (service worker, `navigator.storage` persist/estimate, Web Locks, `crypto.randomUUID`, Clipboard API) and degrade gracefully; it must switch on automatically when `isSecureContext` is true.
- If a component secretly depended on the removed sandbox/chrome.runtime, STOP and report.
- Execute one phase (and one work package) at a time; honor each stop condition.
- Keep the browser tab title format `<book title> | ッツ Ebook Reader` (`lib/functions/format-page-title.ts`). Yomitan copies it into the user's Anki Comment field.
- Stats and tracking code must never block or break reading: isolate it and catch its errors.
- Behavior thresholds (timeouts, counts) are user settings, not hardcoded values.
- Work on a branch per work package; never commit directly to the main branch. Commits follow Conventional Commits (commitlint is configured).
- Before merging anything to `main`, run the full builds, not only the tests: `pnpm build` for the web app and `npm run build` (tsc, as used by the Docker image) for the storage server. Tests run transpile-only and miss type errors (this broke the Docker build once, fixed in `96a16b2`).

## Memory: no always-on dev servers (unbreakable)

On 2026-11-25 a `vite dev` server a session left running grew to 70 GB (it rebuilt every page on each branch update, for no browser) and filled the PC's memory. PC Guard (`C:\Program Files\PC Guard`, source `C:\Data\Projects\local-ttsu\tools\pc-guard`, README there) now enforces:

- **Claude Code rule (both Windows accounts):** `vite dev`, `npm/pnpm/yarn run dev` and launch.json `dev` configs are refused. To look at pages: `pnpm build` in `apps/web`, then `npx vite preview --host 127.0.0.1 --port <port> --strictPort`; rebuild after changes. Stop every server, preview and test stack you started when its check is done; a server is never left running between turns "in case". When a session in a worktree ends, its Node programs are stopped.
- **Watchdog (SYSTEM, every minute):** a Node program from `C:\Data\Projects` (or a Playwright test browser) over 8 GB is stopped, and at 90% committed memory the biggest one (2 GB or more) is stopped; you get a Windows message and a line in `C:\ProgramData\PC Guard\watchdog.log`. `last-check.txt` there shows it is running. If a program of yours was stopped, read the log, fix the leak, and don't work around the guard.
- Never disable, edit or bypass PC Guard, and never stop another session's programs: only the session that started a program stops it (ask the user otherwise).

## Disk space: test data never stays on the PC (unbreakable)

Sessions filled the PC's C: drive twice: 600 GB in five days (2026-11-20 to 11-25), mostly copies of live databases in `.tmp-e2e` (563 files, 271 GB), plus worktrees and `%TEMP%\claude`. Every session follows these rules, with no exceptions:

- **One folder per session.** All test data goes under `C:\Data\Projects\local-ttsu\.tmp-e2e\<short-session-name>\`. Never in the repo, never loose in `%TEMP%`.
- **One copy per database.** Copies of live databases (`ttsu.db`, `cleanup.db`, `metadata.db`, `summaries.db`, …), audiobook/ebook copies and archives are made once per session and overwritten for the next try: never `copy2`, `copy3`, `before.db`/`after.db` side by side. Before making a new copy, delete the old one.
- **Delete at the end.** When the work the data tested is merged and deployed (or dropped), delete every database, audio, ebook and archive file in the session's folder before the final message. Keep only scripts, reports, logs and decision files (small text). Say in the final message what was deleted and how many GB the folder holds now.
- **Report the size.** Every final message that used `.tmp-e2e` states the session folder's size. A session folder over 20 GB is a problem to fix in that session, not later.
- **Never delete what isn't yours.** Only the session's own folder; never another session's, and never `.tmp-e2e/wp20a`, `wp20b`, `wp20c` (shared real-calibre test setups), `scripts`, `edits`, `pw-profiles` or `docs-backup-*`.
- **Docker:** remove the test images a session built (`ttsu-*:<tag>`) when its work is deployed, never `ttsu-irodori:3`, the PC worker's pinned images (`ttsu-keep/*`) or other projects' images. Never run `docker image prune`: it deletes the worker's digest-pinned images.

## NAS disk1: deletes and copies (unbreakable)

On 2026-12-01 the whole NAS stopped for over an hour and needed an unclean reboot: deleting english-old (73 GB) on disk1 during a parity check made ZFS free cloned blocks (block cloning is on; each free is a random read of the block-reference table on one HDD), one disk1 sync took 49 min, every write to disk1 waited, and shfs (every `/mnt/user` share, appdata included) hung behind a session's cross-share `mv`. Details and evidence: `decisions.md` "The NAS stall of 2026-12-01".

- No bulk delete on disk1 in one go or while a parity check runs (`mdResyncPos` and `mdResync` both ≠ 0 in `/proc/mdstat`; `mdResync` 0 with a position is a paused check, which doesn't stop deletes: the user, 2026-12-01): batches of a few GB, each waiting for disk1 to commit, stopping when a sync is slow (disk1's last sync time is in `/proc/spl/kstat/zfs/disk1/txgs`).
- Never copy or move between user shares through `/mnt/user`; use the pools' own paths (`/mnt/cache/…`, `/mnt/disk1/…`), in the background with a time limit.
- Before any disk1-heavy step, check disk1's last sync time; if it is over a few seconds, wait and say so.
- Scratch data never under `appdata/ttsu/db` (ttsu-storage's `/db`) or anywhere the reader's containers mount.
- The code follows these (disk1-paced-deletes.md): every bulk delete of the cleanup goes through `src/cleanup/disk-pace.ts` (one delete batch at a time across deleters, at most `disk.deleteBatchGb`, after each batch `disk.commitGroups` groups committed, waits while a parity check runs or a sync passes `disk.slowSyncSeconds`; fails closed when /proc can't be read), and the linking sidecar (1.7.0, `zfs.ts`) looks again between entries. A new bulk delete on disk1 uses DiskPace; never `rm -rf`, `fs.rm` recursive or Calibre's own trash expiry for it. Calibre's trash is emptied by the card "Calibre's trash" (sidecar `trash.ts`) before Calibre's 14 days; the alert `disk_sync_behind` (Settings › Notifications) fires when a pool hasn't committed for `diskSyncBehindSeconds`.

## Playwright / Windows lockout

- In e2e scripts, never import `chromium` from `playwright-core` (nor `node_modules/playwright-core/index.mjs`). Import it from `C:\Data\Projects\local-ttsu\.tmp-e2e\scripts\lib\pw.mjs` (relative path from the script; `require` it with `createRequire` in CommonJS). Its `chromium.launch()` and `browser.newContext()`/`newPage()`/`close()`/`version()` work as before.
- Why: Chrome and Edge on Windows check once per profile whether the Windows password is blank by calling `LogonUser(<you>, ".", "", LOGON32_LOGON_INTERACTIVE, …)` (`chrome/browser/password_manager/password_manager_util_win.cc`, `CheckBlankPasswordWithPrefs`). At startup, every new tab's `ChromeAutofillClient` constructor reaches that check (`SupportsDeviceReauth` → `CanAuthenticateWithBiometricOrScreenLock` → `CanAuthenticateWithScreenLock`, behind `AutofillAiWalletPrivatePasses`/`AutofillAmbientAutofill`, on by default). The answer is cached only in the profile's `Local State` (`password_manager.os_password_blank`, `os_password_last_changed`). Playwright's plain `chromium.launch()` makes a new temp profile every time, so every launch is one failed logon (Event 4625, type 2, 0xC000006A), and 10 launches within 10 minutes lock the user's Windows account. Proven with the Security log on 2026-11-20 (`.tmp-e2e/lockout/results.jsonl`).
- How `pw.mjs` avoids it: each context is a persistent context on a new empty dir under `.tmp-e2e/pw-profiles/` (deleted on close, so no cookies, IndexedDB or localStorage carry over between contexts or runs, and parallel runs are safe), seeded with only the `password_manager` block of `Local State` that Chrome itself wrote on this PC (`pw-profiles/seed/`, refreshed after every run).
- Never point e2e scripts at a fresh `--user-data-dir` or a new `launchPersistentContext` dir without that seed. To check a change, run `.tmp-e2e/lockout/export-events.ps1` in an admin PowerShell and read failures with `node .tmp-e2e/scripts/lockout-count.mjs <since ISO time>`. `lockout-repro.mjs` deliberately imports `playwright-core` directly to reproduce the problem: run it only through its lockout governor.

## Repo facts

- pnpm workspace. `apps/web` (SvelteKit 2, Svelte 4, Vite 5) and `apps/storage-server` (Express file server), plus two Node programs without dependencies whose tests run in the storage server's suite: `apps/gpu-worker` (the PC) and `apps/cleanup-apply` (the cleanup's apply sidecar; `tests/wp20a-sidecar.test.ts` with a stand-in calibredb).
- Root scripts: `pnpm dev`, `pnpm build`, `pnpm check` (eslint, svelte-check, the server's `tsc --noEmit`), `pnpm lint`, `pnpm format`, `pnpm format:check`, `pnpm test` (web and server), `pnpm test:web`, `pnpm e2e`. In `apps/web`: `pnpm check` (svelte-check).
- Tests: Vitest in both apps (`pnpm test` in `apps/web`, `npm test` in `apps/storage-server`; the server's suite takes about 15 minutes). `pnpm test:parity` in `apps/web` is opt-in and needs the NAS shares.
- Fresh-install test: `pnpm e2e` (Playwright, `apps/web/e2e/`; builds both apps, then starts the real storage server on an empty database in a temp folder and the built reader with `vite preview`, connects a new device and opens every link Settings › Setup shows). Skipped on Windows (Windows lockout, below); cloud sessions run it. GitHub runs only lint and build (`ci.yml`): the user removed the test runs there, 2026-12-12. The upstream Cloudflare Pages `deploy.yml` was removed too (the user, 2026-12-13): the reader is served from the NAS. `E2E_CHROMIUM` points it at a preinstalled Chromium.
- Readiness (Settings › Setup, user's choice 2026-12-11): `apps/storage-server/src/readiness/registry.ts` lists every server setting (`SERVER_SETTINGS`, role needed / optional / works / internal), every stored key (`CREDENTIALS`) and helper token (`ISSUED_TOKENS`); `features.ts` says per feature what is needed and what is off by choice; `GET /api/v1/readiness`; Checks recorded in ttsu.db `key_checks` (migration 46). Web `lib/setup/`, `components/settings/setup-panel.svelte` (the first Settings tab), the count on the Setup tab (nothing outside Settings: the user, 2026-12-12). Links name a control's DOM id (`setting-<row>`, `s-<section>`, `cleanup-set-<group>`); pages call `revealHash` from `lib/setup/reveal-hash.ts` after loading.
- Feature details live in `.claude/rules/*.md`, each loaded only when you work on matching files. A new feature adds its facts there (with `paths:`), not here.
- The server counts characters with a bundle of the web app's EPUB import code (`apps/storage-server/vendor/epub-count.cjs`). After changing that code, run `pnpm build:server-counter` in `apps/web` (a test fails otherwise), and bump `EPUB_COUNT_VERSION` in `count-epub.ts` if counts can change.
- The server parses library searches with a bundle of the web app's parser (`apps/storage-server/vendor/library-query.cjs`, from `apps/web/src/lib/library/query/`). After changing it, run `pnpm build:server-query` in `apps/web` (a test fails otherwise).
- The server's stats messages use a bundle of the web app's Stats code (`apps/storage-server/vendor/stats.cjs`, from `apps/web/src/lib/stats/server-entry.ts`). After changing `lib/stats/` or `lib/sync/book-state.ts`, run `pnpm build:server-stats` in `apps/web` (a test fails otherwise); after a deliberate change to the Stats rules, also rewrite the shared parity fixture with `npx vite-node scripts/server-stats/make-parity-fixture.ts` in `apps/web`.
