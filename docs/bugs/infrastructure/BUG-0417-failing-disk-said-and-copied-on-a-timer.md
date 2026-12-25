# BUG-0417: A disk with one old error was announced, and copied for, on a timer

- Area: Servers; Backups
- Status: Fixed, watching
- Reported: 2026-12-18 (owner)
- Where: `dashboard/apps/web/src/lib/disk-health/assess.ts` (`isNews`, `shouldBackupNow`),
  `dashboard/apps/web/src/lib/disk-health/service.ts`, `dashboard/apps/web/src/components/disk-health-banner.tsx`

## Seen

A disk that once reported one media error kept its "back up now and replace the
disk" banner after being dismissed, and Polaris started a full copy of its own
data every six hours. Each copy ran inside the dashboard and pages took 8-14 s to
answer while it did; at 23:06 UTC on 2026-12-17 Polaris seemed to stop answering.

## Cause

- A critical finding was announced again every 24 h and copied for again every
  6 h, whatever it said. Media errors and bad sectors are counters that never go
  down, so one error from the past is "critical" forever.
- The banner kept its dismissal in `sessionStorage`: every new tab or restart
  showed it again.

## Changed

- A finding is said again, and copied for again, only when it got worse: a new
  finding, a warning that became critical, or a count that grew. Never on a timer.
  The scheduled backups keep copying as before.
- Records from before counts were kept are read with the counts they were judged
  on, so the update itself does not announce or copy again.
- A dismissed banner stays hidden in every tab until what it says changes.

## Verified

- Vitest: `apps/web/test/disk-health/assess.test.ts` (35 passed).
- Not seen on the owner's server yet.

## Kept from happening again

A counter that only grows is judged by its growth, not by its value: an alarm
that repeats with nothing new to say teaches people to ignore it.
