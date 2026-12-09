# ttsu-cleanup-fetch

The library cleanup's fetch container (WP20d, stage 4: online sources). It runs inside gluetun's
network, so Amazon, BOOK☆WALKER, RanobeDB, Bookmeter, Natively and Web NDL Authorities see the
VPN's address, never the home one.

- **Stateless.** The reader's storage server owns the queue (cleanup.db) and every site's pace:
  the fetcher claims at most one due request per site, fetches it, compresses the answer
  (brotli) and posts it back with its lease token. While the server is away (the nightly backup
  stop) the answer is kept and posted again. Restarts lose nothing.
- **Only allowlisted https hosts** (`src/hosts.ts`), redirects only within them, the reference
  run's browser headers. Challenge pages are never answered: the server backs the site off.
- **One fetcher normally; up to three when wanted.** Its id is `FETCHER_ID` (kept across
  restarts). Extra fetchers, each behind its own VPN container, get their own slot with their own
  pace and back-off per site (see "More than one fetcher" below); with only the usual fetcher
  running the server behaves exactly as with one.
- **Generated author readings** for names Web NDL Authorities doesn't know: SudachiPy 0.6.10 with
  sudachidict-core 20260428 (the PC TTS's pins), `sudachi/readings.py`, only for names written in
  kana and kanji; always marked for spot checks.
- No volumes, read-only root, user 99:100, `/tmp` in memory.

Environment: `TTSU_URL` (the storage server as reached from inside gluetun, e.g.
`http://192.168.1.5:3081`), `FETCH_TOKEN` (`cli token fetch "<label>"`).

Tests run in the storage server's suite (`tests/wp20d-stage4.test.ts` drives this code against a
stand-in internet).

## More than one fetcher (dormant)

Used for stage 4 from 2026-11-19 to 2026-12-09, then removed from the NAS; the server side
(`apps/storage-server/src/cleanup/stage4/fetch-slots.ts`, `tests/wp20d-fetch-slots.test.ts`) stays
so it can be used again. Up to `MAX_FETCHERS` (3) fetchers: the usual `ttsu-cleanup-fetch` is slot
0 and always takes it back after a restart; the English-book sites are asked only by slot 0.

Measured 2026-11-19: Amazon treats several fetchers as one client (with fetchers 2 and 3 off,
fetcher 1 had 0 of 223 refused; with all three each had 6-7 % refused), so Amazon goes about
1.5-2x faster, not 3x. BOOK☆WALKER, 読書メーター and Natively scaled per fetcher.

How it was set up on the NAS (a separate Compose project `parallel`, so nothing in the reader
project changes):

- `/mnt/user/appdata/ttsu/parallel-fetchers.yaml`, generated on the NAS so the VPN settings never
  leave it: for n in 2 and 3, a `gluetun<n>` service (the same image as the media project's
  `gluetun`, `cap_add: [NET_ADMIN]`, `devices: [/dev/net/tun:/dev/net/tun]`,
  `restart: unless-stopped`, and an `environment:` list copied from
  `docker inspect gluetun`'s env with each line single-quoted and `$` doubled; it includes
  `FIREWALL_OUTBOUND_SUBNETS` so the fetcher reaches the server) and a `ttsu-cleanup-fetch<n>`
  service:

  ```yaml
  ttsu-cleanup-fetch2:
    extends:
      {
        file: /boot/config/plugins/compose.manager/projects/reader/compose.yaml,
        service: ttsu-cleanup-fetch
      }
    container_name: ttsu-cleanup-fetch2
    network_mode: service:gluetun2
    environment:
      - FETCHER_ID=ttsu-cleanup-fetch2
  ```

  The file holds the VPN key: never print or copy it off the NAS.

- Started with `docker compose -p parallel -f /mnt/user/appdata/ttsu/parallel-fetchers.yaml
--env-file /boot/config/plugins/compose.manager/projects/reader/.env --profile fetch up -d --build`;
  check that the three gluetuns report different public IPs (`docker logs gluetun2 | grep -i 'public ip'`)
  and that the server logs `joined as fetcher 2` / `3`. Removed with the same command and
  `down --rmi local`.
- The User Script `restart-vpn` switched the three VPNs one after another (wait for each
  gluetun's health check, then restart the containers on its network), with a lock so runs never
  overlap; with one VPN it switches only `gluetun`.
- `FETCHER_USER_AGENT` and `FETCHER_MAX_JITTER_MS` (read in `src/fetcher.ts`) are optional and
  unset on the usual fetcher.
