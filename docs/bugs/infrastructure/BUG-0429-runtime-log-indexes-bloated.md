# BUG-0429: The kept service logs took 375 MB, almost all of it empty index pages

- **Area:** Deploy, database
- **Status:** Fixed, watching
- **Reported:** 2026-12-19, by the owner ("dime que es RuntimeLogLine en polaris y pq ocupa tanto")

## What happened

Databases listed `RuntimeLogLine` as the biggest table in the Polaris
database: 375.5 MB for about 179,000 rows.

`RuntimeLogLine` is what deployed services print, kept so it can be read after
a crash or a deploy (`lib/deploy/runtime-logs.ts`): 7 days at most and 50,000
lines per service. On lirio-0, 2026-12-19:

| Part | Size |
| ---- | ---- |
| Text of the 183,566 lines | 18 MB |
| Table (heap) | 64 MB |
| Indexes | 311 MB (`at` 131 MB, primary key 92 MB, service+container+stamp 52 MB, service+stamp 37 MB) |

## Why

The capture inserts lines every minute and the prune deletes the oldest every
hour. PostgreSQL's vacuum makes the deleted entries' space reusable but never
gives it back, and keys that only grow (a time, a UUIDv7, a stamp) are never
written into the pages the old ones left. The indexes grew to about ten times
what they hold.

`MetricSample` is pruned the same way but was not bloated (116 MB of indexes
for 105 MB of table).

## Fix

- `lib/db-index-bloat.ts`: `rebuildBloatedIndexes` runs
  `REINDEX TABLE CONCURRENTLY` (no lock that stops reads or writes) when a
  table's indexes are more than 4 times its size and at least 64 MB. It first
  drops any invalid `_ccnew` index a rebuild cut short left behind. It never
  throws; a failed rebuild leaves the old indexes working.
- `lib/deploy/runtime-logs.ts` (`pruneRuntimeLogs`) and
  `lib/metrics-collector-service.ts` (`purgeOldMetrics`) call it after a pass
  that deleted rows.
- On lirio-0, with the owner's approval, the rebuild was run by hand on
  2026-12-19: indexes 311 MB -> 40 MB in 0.8 s, no invalid index left, the
  database 1497 MB -> 1225 MB on disk.

Verified: `test/lib/db-index-bloat.test.ts`, `test/deploy/runtime-logs.test.ts`.
The automatic rebuild has not run on a deployment yet; it starts with the
update that carries this change.

## If it comes back

Read per index: `SELECT indexrelname, pg_size_pretty(pg_relation_size(indexrelid))
FROM pg_stat_user_indexes WHERE relname = 'RuntimeLogLine';` and look for
`polaris: could not rebuild the indexes of` in the web container's log.
