# BUG-0358: A UPS that dropped off USB stayed unread until hostd restarted

- Area: Servers (UPS), host daemon
- Status: Fixed, watching
- Reported: 2026-12-08
- Where: `crates/polaris-hostd/src/ups.rs`, `dashboard/apps/web/src/lib/ups/ups-events.ts`, `dashboard/apps/web/src/lib/ups/ups-service.ts`

## What happened

A USB UPS stopped answering: the log showed it lost (COMMBAD, then NOCOMM)
and it stayed that way for a long time, although the unit was plugged in and
working. It only came back when the host daemon itself restarted. Separately,
short trips on battery (a few seconds on a mains flicker) notified the
operators twice, once for ONBATT and once for ONLINE.

## Cause

- hostd supervises the NUT drivers and `upsd`, but `reconcile` only respawned
  a driver whose process had exited. `usbhid-ups` does not exit when it loses
  its device: it stays alive and `upsd` answers `ERR DATA-STALE` or
  `ERR DRIVER-NOT-CONNECTED` for it. NUT documents that the driver retries on
  its own, but a controller that drops off the bus (a USB reset, a controller
  that "falls asleep") is not always found again, and the only reliable
  recovery is a fresh driver.
- The driver section pinned `bus` even when the unit had a serial. Bus numbers
  are not stable across re-plugging or kernel re-enumeration (usbhid-ups(8)
  marks the option "NOT RECOMMENDED"), so a fresh driver could still miss a
  unit that came back on another bus.
- The dashboard notified every ONBATT and ONLINE it logged, with no delay.

## What was changed

- hostd records, per driver, what `upsd` answered on each read. A driver that
  stays stale or not connected for 45 s is stopped and started again, with the
  USB bus re-read first so the unit is looked for where it is now. Further
  restarts back off (30 s doubling, capped at 5 min); a driver that reads well
  for 5 min after its last restart starts over from the shortest wait. `upsd`
  is left running; it reconnects to the driver's socket by itself.
- A USB unit with a serial is matched by vendor, product and serial only; the
  bus is written only for a unit with no serial, which needs it to be told
  apart from a twin.
- A driver restart raises only COMMBAD/COMMOK in the event log: the last flags
  seen are kept while the UPS cannot be read, so the first reading after it
  compares against them and raises ONLINE only for a real return to the mains.
- An ONBATT is still logged at once, but operators are told only after the UPS
  has been on battery for 60 s (`ONBATT_NOTIFY_AFTER_MS`), or at once if
  something urgent comes with it (low battery, forced shutdown, a shutdown
  Polaris sends). A trip that ends inside the delay logs both events and
  notifies nobody. Automations still fire for every event.

## Verified

- `cargo fmt -p polaris-hostd --check` is clean; `cargo test -p polaris-hostd
  ups` passes (18 tests): backoff schedule and cap, which `upsd` errors count
  as a lost driver, restart after the grace and less often after, reset after
  a healthy stretch, serial versus bus in the driver section.
- `test/servers/ups/ups-events.test.ts` passes (8 tests, `--maxWorkers=1`): a
  driver restart logs only COMMBAD/COMMOK; a short trip notifies nobody; a long
  outage notifies both sides; an urgent pass notifies at once.

## Not verified

- No real UPS was unplugged and replugged, and no container was exercised
  (Docker is not run on the development machine). No full test suite or full
  web typecheck was run locally.
- A held ONBATT lives in memory: if the dashboard restarts inside the 60 s
  window, that trip is logged but not notified.

## If it happens again

Note how long the UPS showed as lost, whether hostd's log has
`UPS driver ... has no data, restarting it` lines and how many attempts, and
whether the unit has a serial number.
