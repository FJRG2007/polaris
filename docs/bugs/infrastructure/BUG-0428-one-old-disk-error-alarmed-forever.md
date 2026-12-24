# BUG-0428: One old disk read error kept the "disk is failing" alarm up for good

- **Area:** Servers, disk health
- **Status:** Fixed, watching
- **Reported:** 2026-12-19, by the owner ("me sale todo el rato")

## What happened

The banner "faspeed P8-1TB (nvme0n1) has data it could not read back correctly
(1 errors). Back up now and replace the disk" came back on every new tab,
administrators were told again every day, and an emergency copy of Polaris's
own data started every six hours.

On lirio-0 the disk read: SMART health PASSED, available spare 100%, 11% used,
error log empty, `Media and Data Integrity Errors: 1`.

## Why

- `assess.ts` judged any media and data integrity error above zero as
  critical. That counter covers the disk's whole life and never goes down, so
  one error from the past kept the disk "failing" forever: a daily reminder
  and an emergency copy every cooldown.
- The banner's dismissal lived in `sessionStorage`, so it was forgotten with
  every new tab.

## Fix

- `lib/disk-health/assess.ts`: the count is kept with the reading
  (`nextCounters`, when it last grew). It is critical when it first appears
  and for a week after it grows; a count that has not grown for a week is the
  warning `mediaErrorsSteady`, which starts no copy and is not reminded. A
  count that grows again is critical and news at once.
- `lib/disk-health/service.ts`: a reading kept before counts were recorded
  carries its count as old, so an existing install calms down on its next
  reading instead of a week later.
- `components/disk-health-banner.tsx`: a dismissal is kept in `localStorage`
  for exactly what the banner said, so it stays hidden until a count, a
  finding or the level changes.

Verified: `test/disk-health/assess.test.ts`. Not yet seen on lirio-0 after
the update.
