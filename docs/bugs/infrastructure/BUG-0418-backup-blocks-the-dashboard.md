# BUG-0418: A backup of Polaris's own database slows every dashboard page

- Area: Backups
- Status: Fixed, watching
- Reported: 2026-12-18 (owner)
- Where: `dashboard/apps/web/src/lib/backups/sources/databases.ts` (`polarisDatabaseSource`),
  `dashboard/apps/web/src/lib/backups/sources/polaris-snapshot.ts`,
  `dashboard/apps/web/src/lib/backups/sources/polaris-snapshot-worker.ts`,
  `dashboard/apps/web/src/lib/backups/service.ts` (`produceAndReplicate`)

## Seen

While the backup of the Polaris database ran (about 410 MB once compressed),
the web container sat near 110% CPU and dashboard pages took 8 to 14 seconds to
answer. Measured at 12:05, 18:05 and 23:06 UTC, each a few minutes after a
backup started. A screen that only said "running" gave no hint how long it
would last or whether it was alive.

## Cause

Proven from the code; not profiled on the owner's server, which this machine
cannot reach.

- `polarisDatabaseSource.produce()` ran on the Next.js server's own thread. Every
  page of rows (`snapshotChunks`, 500 at a time) came back from the Prisma
  engine and was turned into JavaScript objects there, then `JSON.stringify`d
  row by row there, for the whole database (1.4 GB of JSON, millions of rows).
  The gzip pass is native, but it is fed by that loop, so the loop never idled
  for the minutes the copy took and a request waited behind whichever slice was
  running.
- Nothing about the run was written anywhere while it ran, so there was nothing
  for the screen to read but the row that said "running".
- Sealing and the uploads were already streams (64 KiB chunks, no whole-file
  buffer) and are not the cost; they were left as they are.

## Changed

- The read, the JSON and the gzip run in a `worker_threads` worker
  (`polaris-snapshot-worker.ts`) with a Prisma client of its own: one connection,
  given only `PATH`, `HOME`, `PRISMA_*` and the database URL. The server hears a
  progress message each second and nothing else. The same `snapshotChunks` code
  writes the same `polaris-backup` version 1 file, so nothing that reads it
  changes. The worker's recycle-bin rows follow the raw client: a backup now
  also holds rows the dashboard hides as deleted.
- The worker is bundled by esbuild next to the server
  (`backup-snapshot-worker.bundle.cjs`, `docker/Dockerfile`) and loads the
  generated Prisma client from `apps/web/generated`. An install without that file
  (an image from before this, a checkout) copies on the server's thread as
  before and logs a warning; the update that ships the file ends the problem with
  no setting to change.
- A run reports itself on its job: `BackupJob.progress` (nullable text column,
  additive migration `20290327000000_backup_job_progress`) holds bytes done,
  bytes expected and the last 40 steps as codes. Writes are throttled to one per
  1.5 s; a failed write is dropped and never fails the run.
- The expected size is the last successful run's size for the same resource,
  times the stages ahead (read, seal, one copy per remote destination); once the
  copy exists its real size replaces it. The time left is bytes remaining at the
  rate so far, and past the expected size the screen says "taking longer than
  usual" instead of a time.
- The resource page and the Activity tab read the run again every 2 to 3 s while
  one is running, so another tab or a reload sees the same bar. They draw it with
  the Updates screen's `ProgressBar` and `LogViewer`. A failed run says what went
  wrong in plain words (`failure-words.ts`) with the reported error under it.

## Verified

- Vitest: `test/backups/snapshot-thread.test.ts` builds the worker bundle and
  runs it against a synthetic table of 1,000,000 rows (about 470 MB of JSON).
  Event loop of the calling thread: on the server's thread, 82% busy and a
  99 ms worst stall; on the worker, 0.2% busy. Wall time was the same (3.3 s and
  3.2 s). The synthetic client has no database latency, so the stalls are a
  floor: the real ones are what Prisma's result handling adds on top.
- Vitest: `progress.test.ts` (time left, overdue, steps, failure words),
  `progress-store.test.ts` (throttling, failed write, previous size),
  `backup-run-progress.test.tsx` (bar, steps, failure, Spanish).
- Not exercised: the worker against a real Postgres through the generated Prisma
  client, the image build and the live pages (no Docker here); the numbers on the
  owner's server are still to be taken after the next scheduled backup.

## Kept from happening again

- Work that is CPU all the way through (reading rows, JSON, compression) does not
  run on the request-serving thread; the test measures the calling thread's
  event loop and fails if the worker stops taking the load.
- A change to what the worker loads (the generated client path, the bundle name)
  changes `locateWorker` and the Dockerfile together; the test builds the bundle
  from source the way the image does.
- A long run reports on its own job, so a screen never has to guess whether it
  is alive.
