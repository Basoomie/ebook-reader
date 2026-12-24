---
paths:
  - 'apps/storage-server/src/discord-status/**'
  - 'apps/storage-server/tests/discord-status.test.ts'
  - 'apps/gpu-worker/src/discord.ts'
  - 'apps/web/src/lib/discord-status/**'
  - 'apps/web/src/lib/components/settings/discord-status-settings.svelte'
---

# The Discord status ("Playing ッツ Reader": the book, the session's speed and time)

Agreed by the user 2026-12-24 (all devices; design `docs/design/discord-status.md`). Reader → server → PC worker → Discord's app on the PC. Off until the user switches it on in Settings › Notifications › Discord status; it needs their own Discord application ID (not a secret) and the PC worker 1.7.0 or newer.

- **Reader** (`lib/discord-status/`): `NowReadingReporter` gets the timer's Current Session every second from both readers (`book-reading-tracker.svelte`, `picture-reader.svelte`) and sends `POST /api/v1/now-reading` at the start, every `updateSeconds`, on a pause that lasts 5 s (a dictionary popup pauses the timer, so shorter ones say nothing), on resuming, and at the end. It never throws, is never awaited and keeps nothing: it can't touch the timer or the statistics. **The end is sent while the page closes, so nothing may be awaited before that `fetch`** (`reporter-for-book.ts`, `nowReadingDeps` keeps the last connection): found in the running app, where the status stayed until the silent-device limit.
- **Off means no request at all.** `discordStatusOn` (localStorage, local scope) is the server's answer kept; every `GET /sync` answer carries `discordStatus`. Not a shared setting: those travel only after "Use this device's shared settings", so on a fresh install a phone never heard of it.
- **Hidden titles** (`title-hidden.ts`): the book's own Always/Never, else any cover rule, also on a device set to show every cover; anything that can't be read = hidden. The server shows "Reading" for a hidden book, and hides unless the reader clearly said `hidden: false`.
- **Server** (`src/discord-status/`): reports live in memory only; settings are in `notification_settings` (keys `discordStatus`, `discordStatusHelperSeen`; no migration). The device read on last shows. The worker holds `POST /worker/discord/next`; the answer changes when the status does, a pause passes `hideAfterPauseMinutes` or a device is silent for `expireSeconds`. Only the user who switched it on shows (`ownerId`).
- **Worker** (`apps/gpu-worker/src/discord.ts`): its own loop beside the jobs. Discord's local pipe `\\?\pipe\discord-ipc-0..9`; closing the connection clears the status. The clock's start is sent in whole seconds, the unit Discord documents (milliseconds were sent until 2026-12-24; that did not cause the clock standing still for 15 s at a time: it froze with either unit, with and without `status_display_type`, from a program with and without a window, and with Discord active). Discord's page code (read 2026-12-24) redraws the time of every "Playing" card each second, but only every 15 s when Discord isn't focused or reduced motion is on; Windows' "Animation effects" was off on the user's PC. No field of the message sets that speed. Not yet compared side by side with a game or Hoshi on that PC, which the user says tick evenly, and the same book keeps the start it has unless it is off by over 2 s. Measured on the real Discord 2026-12-24: a title needs 2-128 characters (one character is put in 「」), `status_display_type: 2` puts the title in the member list. Never log what Discord says about the account.
- Tests: `tests/discord-status.test.ts` (the worker's own code against `tests/helpers/fake-discord.ts`), `lib/discord-status/*.test.ts`.
