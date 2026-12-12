---
paths:
  - 'apps/storage-server/src/notifications/**'
  - 'apps/web/src/lib/notifications/**'
  - 'apps/storage-server/tests/notifications*'
---

# Notifications (N1, N2) and their messages

Moved word for word from CLAUDE.md (2026-12-12). Standing rules stay in CLAUDE.md; this file loads when you work on matching files.

**Notifications (alongside Phase 6)**: design `docs/design/notifications-design.md`. **N1** (branch `notifications-n1`, merged 65cae167): `apps/storage-server/src/notifications/` (Discord webhook and Gmail via nodemailer; secrets encrypted in ttsu.db with the key in `DB_DIR/notification-secrets.key`; a watcher that only reads job, PC, cleanup and indexer state; one alert per problem; the daily digest with `addDigestLine()`/`registerEvent()` for later work), migration 25, Settings > Notifications and the Diagnostics log. Cleanup hooks are only `onStagePaused` (`cleanup/stages.ts`) and `onAudioStagePaused` (`cleanup/audio/audio-stages.ts`). Decisions: `decisions.md` "Notifications: N1 implementation decisions". **N2** (branch `notifications-n2`, merged 56c0d724): the daily, weekly and monthly stats messages in `notifications/stats-report.ts` (each period sent once when it ends at the synced global day start in the notifications' time zone; a missed one goes when the server is back unless the next has ended), the Stats section of Settings > Notifications (off by default), migration 26 (log kind `report`). The totals are the Stats page's own code, bundled as `vendor/stats.cjs`; never compute stats totals separately on the server. Decisions: `decisions.md` "Notifications: N2 implementation decisions". **Follow-up, markdown and the comparison switch** (branch `claude/stats-comparison-formatting-c413f6`, merged 2026-11-21; user): Discord messages are markdown and email gets the plain form of the same layout (`messages.ts` `TextFormat`, rendered per channel when queued: alerts a bold first line and a small `-# [Open](…)`, the digest a heading and a list, stats a heading, one bullet per number with the change in italics and a `-# vs … · [View Stats](…)` footer; text that isn't ours goes through `escapeMarkdown`); each stats message has its own "Compare with the previous period" switch (`stats.compare`, on by default). Decisions: `decisions.md` "Notifications: markdown messages and the stats comparison switch".
