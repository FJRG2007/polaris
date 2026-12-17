# BUG-0408: The Polaris database backup fails with "Invalid string length"

- Area: Backups
- Status: Fixed, watching
- Reported: 2026-12-17 (owner)
- Where: `dashboard/apps/web/src/lib/backups/sources/databases.ts`, `dashboard/apps/web/src/lib/backups/sources/polaris-snapshot.ts`

## Seen

The "Polaris database" backup failed on every run with "Invalid string length",
and the last good copy was months old. The server's NVMe disk was by then
logging critical medium errors, so the missing copy mattered.

## Cause

Proven from the code and the size of the database (1.4 GB; largest tables
RuntimeLogLine 376 MB, AnalyticsEvent 270 MB, SecurityScan 266 MB, MetricSample
214 MB). `polarisDatabaseSource.produce()` called `findMany()` with no bounds on
every model, kept every row in memory, then `JSON.stringify`d the whole database
into one string. That string exceeds V8's maximum string length, and the same
shape was an out-of-memory risk for the dashboard process well before that.

## Changed

- The copy is now written incrementally: `snapshotChunks()` yields the same
  `polaris-backup` version 1 object (`format`, `version`, `createdAt`,
  `tables`) in small pieces, which go through gzip into the file with
  backpressure. Per model, rows are read 500 at a time ordered by the primary
  key, each page asking for the rows after the last one read by value
  (`id > last`, or the tuple comparison for a composite key) rather than with
  a Prisma `cursor`, which returns nothing once its row is deleted - log
  retention prunes exactly the oldest rows while the walk is running. Each row is stringified on its own (BigInt
  tagged `__bigint__<n>`, Bytes in Buffer's JSON shape, as before).
- Ordering key per model, from `Prisma.dmmf`: composite primary key
  (`@@id`), else the `@id` column, else a required `@unique` column, else a
  unique index over required columns (NULL compares to nothing, so a nullable
  key cannot be walked by value). A model with none is paged by offset ordered
  by every column, not skipped.
- Same `format` and `version` (the shape did not change), so nothing that reads
  version 1 changes. The artifact metadata keeps `models` and gains `rows`.
- There is no restore for this kind in the code (it is offered as a download),
  so there was no reader to change. A copy this large cannot be read with a
  single `JSON.parse` for the same reason it could not be written as one string;
  any reader needs a streaming parser.
- pg_dump of the Polaris Postgres container was not adopted: nothing restores it
  without a terminal step, and the Prisma path also covers the SQLite dev
  database.

## Verified

- `test/backups/polaris-snapshot.test.ts`: pages come in key order and never
  exceed the page size, composite and keyless models are handled, bigint and
  Bytes round-trip, the walk carries on when the last row read is deleted
  before the next page, a nullable unique key is never used, a 3,500-row snapshot arrives as many small chunks, and
  `produce()` writes a gzip file that parses back as version 1 with the
  expected metadata.

## Not verified

- A run against the real 1.4 GB Postgres database, and the time and memory it
  takes there. Nothing was run against Docker or a live database.

## If it happens again

Collect the failing run's error from the backup's history, the table it stops
on, and the dashboard process memory at that time.
