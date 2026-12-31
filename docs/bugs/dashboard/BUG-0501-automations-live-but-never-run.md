# BUG-0501: Home automations show as live but never run on their own

- Area: Automations
- Status: Fixed, watching
- Reported: 2026-12-29 (owner)
- Where: `dashboard/apps/places/src/lib/automation-central.ts`, `automation-nodes.ts`, `automation-engine.ts`, `device-watch.ts`

## Seen

An automation to keep the bathroom lights in step was published, showed as live
and "Never run", and never fired. Running a node by hand from the editor worked.

## Cause

Two faults, read from the code.

1. The Places trigger schema accepted node ids of 4-24 lowercase letters or
   digits only, while the central automation graph accepts `[\w-]{1,64}`. Polar
   wrote ids with underscores (`luz1_encendida`), so the trigger failed to parse
   and was dropped without a word. Actions do not carry the id, which is why
   running them by hand still worked.
2. The clock pass and the device watcher read only the old Places automation
   table. Everything had moved to the central engine, so time, sun, interval and
   "for at least" triggers were never evaluated.

## Fix

Any node id the central graph allows is read (a read-time fix, no migration), and
a trigger that cannot be read is logged. The clock pass and the watcher include
central automations. Trigger words are checked at save. Polar is told to use the
existing multi-device trigger and `mirror` step: two nodes keep any number of
devices in step. #2127.

Behavior change: triggers that were dead start firing after the update, and a
"stays ... for N minutes" whose time already passed fires once.

## Guard

`dashboard/apps/web/test/home/automations/automation-tick-central.test.ts`,
`automation-mirror.test.ts`, `devices-live/device-coordinator.test.ts`.

## Verified

Tests only; not run against real devices.

## If it comes back

The automation's id and its run history, and whether the device changed state
in Places at that time.
