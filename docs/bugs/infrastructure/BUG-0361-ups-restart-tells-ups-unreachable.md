# BUG-0361: A daemon or driver restart told everybody the UPS was unreachable

- Area: Servers (UPS)
- Status: Fixed, watching
- Reported: 2026-12-08
- Where: `dashboard/apps/web/src/lib/ups/ups-events.ts`, `dashboard/apps/web/src/lib/ups/ups-service.ts`, `dashboard/packages/db/prisma/schema.prisma`, `dashboard/packages/db/prisma/migrations/20290214000700_ups_comm_notice/migration.sql`

## What happened

After an update recreated the host daemon, operators were notified "Polaris
cannot read the UPS. Check its cable or network." About 30 s later the UPS
was read again and COMMOK was logged. The UPS itself was fine the whole time:
the daemon had restarted and its NUT driver had not been spawned yet.

## Cause

- The watcher notified COMMBAD on the first pass that could not read the UPS.
  A hostd restart leaves the driver unspawned for about 50 s, and the
  supervision from BUG-0358 gives a stalled driver 45 s, then 30 s, before its
  first retry, so any restart crossed at least one 30 s pass.
- Nothing told a pass that could not reach the daemon apart from a UPS that
  stopped answering a daemon that was up.

## What was changed

- COMMBAD is still logged at once, so automations fire as before (BUG-0358),
  but operators are told only once the UPS has stayed unreadable for 3 min
  (`COMMBAD_NOTIFY_AFTER_MS`). That covers the daemon's restart, the driver's
  first reading, the 45 s stale grace and the first 30 s backoff with room to
  spare, and still tells before COMMBAD becomes NOCOMM (5 min). A UPS that
  answers inside the window logs COMMBAD and COMMOK and tells nobody either
  side; an outage that was told has its end told too.
- A pass that cannot ask the daemon at all (it is down, restarting, or too old
  to say) logs nothing about the UPS and pushes a held notice back by the same
  grace, so a daemon restart in the middle of a driver outage does not tell it.
- When the loss is due is stored on the UPS (`Ups.commNoticeAt`, additive
  column), so a dashboard restart inside the window neither drops a real
  outage nor tells it twice. The notice is claimed with a conditional update
  before it is sent, so two passes cannot both send it. A row lost before this
  change has no held notice and is treated as already told, so its end is
  still told.
- The text of a real outage is unchanged.

## Verified

- `test/servers/ups/ups-events.test.ts` and the rest of `test/servers/ups`,
  with the migration, lending, guest-link and deletion-coverage tests, pass
  (9 files, 138 tests, `--maxWorkers=2`): a blip is logged but not told; a
  long outage is told once after the grace, then its end; a daemon restart
  logs and tells nothing; a held notice is pushed back while the daemon is
  down; the held notice survives a dashboard restart and is not told twice;
  an outage from before the change has its end told.
- A typecheck of the changed sources and the test is clean; `prisma generate`
  succeeds. The full web typecheck ran out of memory locally.

## Not verified

- No daemon or container was restarted (Docker is not run on the development
  machine), and no real UPS was unplugged.
- A UPS on a machine Polaris has no daemon for is still logged and told as
  unreadable after the grace, as before.
- The ONBATT hold from BUG-0358 still lives in memory only.

## If it happens again

Note the time between the COMMBAD notification and the COMMOK, and whether
hostd restarted or logged `UPS driver ... has no data, restarting it` in that
window. A gap longer than 3 min with the daemon up is a real outage.
