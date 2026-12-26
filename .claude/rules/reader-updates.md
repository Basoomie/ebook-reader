---
paths:
  - 'apps/web/nginx/**'
  - 'apps/web/src/app.html'
  - 'apps/web/src/lib/app-update/**'
---

# An open or saved page across an update

- Every build gives the code files new names and the server keeps only the newest. A page of the build before can't load what it names.
- **A page left open** (2026-12): `lib/app-update/stale-build.ts`: a lazy part that fails to load, with another version on the server, shows "The app was updated. Reload to continue."
- **A saved copy of a page** (branch `claude/suspicious-borg-cb872a`, 2026-12-25; the user: "Yes, fix it"; found right after a deploy: the cleanup page stayed on "Loading"): its start files are gone, so nothing of the reader runs and the notice above can't show. Two parts, each enough alone in the test:
  - `nginx/conf.d/default.conf`: every page (`.html`, the 404 page too) is sent with `Cache-Control: no-cache`; without it browsers kept a page for a tenth of its age without asking. An unchanged page is a 304. Code files are sent as before: never put `no-cache` on them (each load would ask for every file).
  - `app.html`: a start that fails (`unhandledrejection` before `window.ttsuStarted`, which `watchStaleBuild` sets) reloads once per server version, only when `_app/version.json` names another version than the page's. This is for restored tabs and the back button, where a browser shows its saved page without asking.
- Checked with nginx 1.31 and two real builds, the container replaced between them, Chrome at 1280 and 390 px, `/cleanup` and `/library`, opened again and by back, the browser holding no old code files: stuck 8 of 8 before, 0 of 8 after. Tests: `lib/app-update/start-page.test.ts`.
