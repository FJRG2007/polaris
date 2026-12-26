# BUG-0467: A router with two internet lines was never set up for failover, and lines flapped

- Area: Router; Equipment; internet lines
- Status: Fixed, not exercised on a router
- Reported: 2026-12-25 (owner)
- Where: `dashboard/apps/web/src/lib/router/equipment/` (`routeros.ts`, `wan.ts`,
  `network-service.ts`, `loop-guard.ts`, `system.ts`), `dashboard/apps/web/src/lib/router/alerts/`

## Seen

On a CCR2004 (RouterOS 7.23.1) with two lines, Polaris never applied a failover
plan of its own; the router ran on records written by hand, whose one-ping watch
flapped within a second. The web log repeated
`internet lines could not be set up on their own: Error: bad record /file **KCRj...`.

## Cause

- RouterOS 7.23 gives `/file` records ids such as `**KCRj...`. The client accepted
  only `*1A`, so rewriting a captive portal page threw, and with a portal on the
  router every apply failed, the automatic line setup included.
- The watches sent one ping a second and acted on a single loss, returned a line
  the moment it answered once, and left a line even when the other was down.
- A leased line with no internet behind it was reported as up.

## Changed

- Long file ids are accepted.
- Each watch tests five pings every three seconds; a line is left only while
  another line's watch is up, and taken back after staying up for 15 seconds.
- Routers with a saved plan are brought to this once, lines only.
- A copy of the configuration (`polaris-preapply-*.backup`, three kept) is saved
  on the router before an apply. The timed undo already there is unchanged.
- Loop protect on access ports, only where the bridge runs no spanning tree. No
  storm limit: the CCR2004 has no switch chip to do it in hardware.
- Notices for router and access point restarts; a line without internet counts as
  down; the Router screen shows it, the last outages and a shared address range.

## Sources

- Netwatch: https://help.mikrotik.com/docs/spaces/ROS/pages/8323208/Netwatch
- Failover with recursive routes:
  https://help.mikrotik.com/docs/spaces/ROS/pages/26476608/Failover+WAN+Backup
- Loop protect: https://help.mikrotik.com/docs/spaces/ROS/pages/128221186/Loop+Protect

## Not verified

Nothing was applied to a router: the netwatch scripts, `packet-interval`, the
backup call and the loop-protect write have only run against tests.

## If it happens again

Collect the web log lines starting with `polaris:`, the router's log, and
`/tool/netwatch` and `/ip/route` as the router prints them.
