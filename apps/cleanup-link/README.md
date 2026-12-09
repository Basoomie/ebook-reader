# ttsu-cleanup-link

WP21e-1: the audiobook cleanup's linking sidecar. It builds the new library
`media/audiobooks/japanese-new/` (and `japanese-generated-new/` for the AI books) next to the live
one, from the plan the reader's server keeps in cleanup.db (audiobook stage 6 on `/cleanup`).

- It is the only process that writes audiobook files. `src/writer.ts` is the only module that
  writes, and it can only create: folders, hard links to files under
  `torrents/audiobooks/japanese/` (exactly the files the plan names), and each book's
  `metadata.json`, all under the two new folders. No rename, move or delete; nothing in the
  torrents, the live library or anywhere else under `/data` is changed.
- It mounts `/mnt/disk1/data` once, read-write, at `/data` (a hard link can't cross two mounts;
  `/mnt/user` would not do: Unraid's FUSE layer).
- It works only when the server hands out a batch. Build batches are handed out only while the
  server holds the disk lock it shares with the Calibre cleanup (Calibre first).
- Before the build, it checks every planned torrent file (read only): unchanged since stage 1,
  and linkable by this process (`fs.protected_hardlinks`).

Environment:

| Name                      | Default                      |                                                                            |
| ------------------------- | ---------------------------- | -------------------------------------------------------------------------- |
| `TTSU_URL`                | `http://ttsu-storage:3001`   | the storage server                                                         |
| `LINK_TOKEN`              |                              | from `docker exec ttsu-storage node dist/cli.js token link "link sidecar"` |
| `DATA_DIR`                | `/data`                      | the mount of `/mnt/disk1/data`                                             |
| `DIR_MODE` / `FILE_MODE`  | `0777` / `0666`              | new folders / metadata files (Unraid shares)                               |
| `ZFS_PROC_DIR`            | `/proc`                      | where disk1's ZFS and parity state are read (1.7.0)                        |
| `DISK_POOL`               | `disk1`                      | the pool a delete batch watches when it names none                         |
| `SLOW_SYNC_SECONDS`       | `5`                          | a sync this slow stops a delete batch                                      |
| `DELETE_MAX_BATCH_GB`     | `20`                         | a delete batch listing more is refused whole                               |
| `CALIBRE_BOOKS_SUBDIR`    | `media/books`                | the Calibre libraries under `/data` (only their `.caltrash` is touched)    |
| `TRASH_MIN_AGE_DAYS`      | `7`                          | an entry of a trash's `b` or `f` younger than this is never deleted        |
| `QUARANTINE_SUBDIR`       | `backups/calibre-quarantine` | the cleanup's quarantine under `/data` (1.8.0; only its batch folders)     |
| `QUARANTINE_MIN_AGE_DAYS` | `7`                          | a quarantine batch folder younger than this is never deleted               |

Run it as `99:100` (Unraid's nobody:users), like the other cleanup containers.

1.7.0 (disk1-paced-deletes.md, after the NAS stall of 2026-12-01): every delete looks at disk1
between entries (`/proc/spl/kstat/zfs/disk1/txgs` and `/proc/mdstat`, visible in the container as
on the host): a running parity check or a slow sync stops the batch, and the rest is handed out
again once the server's pace allows. `src/trash.ts` empties Calibre's trash at that pace, one
entry at a time, only inside a library's `.caltrash` (`b`, `f`, or a folder renamed aside
`old-*`), only the entry the server listed, never a young one.

1.8.0 (quarantine-trim.md): `src/quarantine.ts` trims the cleanup's quarantine at the same pace,
one batch folder at a time: only a direct child named like a batch (a UUID whose `batch.json`
names it, or `arrivals-<n>`), only the folder the server listed (inode, device, mtime), never one
younger than `QUARANTINE_MIN_AGE_DAYS`. The server decides which batches no longer need their
folder.
