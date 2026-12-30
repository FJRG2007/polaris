# BUG-0511: A press at a multi-gang switch does not start its automation

- Area: Automations
- Status: Fixed, watching
- Reported: 2026-12-30 (owner)
- Where: `dashboard/apps/places/src/lib/automation-cause.ts`, `device-watch.ts`, `automation-runtime.ts`, `drivers/tuya-local.ts`, `integrations/tuya-lan.ts`

## Seen

An automation keeps one switch and both gangs of a two-gang switch together. The
single switch's changes reached the gangs; a button on the two-gang switch never
started anything. The stored observations of both gangs had only ever changed
with the automation's own commands.

## Cause

Each gang is its own device row and each row's change is emitted on its own, so
the trigger side was not at fault. Two faults beside it.

1. Tuya devices were only polled, at the cloud account's 30 s (60 s with no
   screen open and nothing watching), even when read on the local network. A
   button pressed and pressed back inside that window was never seen. That this
   is what happened at the reported switch is read from the data, not observed.
2. The context that marks work as part of a run (`causeContext`) is carried by
   every timer armed inside it. A step's command armed the coordinator's next
   read, so the loop kept that run's depth: a later press was read one deeper
   (seen live: depth 1 on a press at the wall), and after a mirror step that
   automation ignored every change. Deep enough, it is refused as a loop.

## Fix

The coordinator's timer, the engine's drain and the hand-over to the central
engine are armed outside the context. Tuya accounts now have a local watch
(`listen`): every device found on the network is asked for its points every 3 s,
and a changed on/off point reads the account at once. Connections to one device
take turns, since most admit one at a time.

## Watch

A press shorter than about 3 s can still be missed, and a device not found on
the local network is still only polled. If a switch still does not report, check
that its buttons drive its relays (a scene mode changes no switch point).
