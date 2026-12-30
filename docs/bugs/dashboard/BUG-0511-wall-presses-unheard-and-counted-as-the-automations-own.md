# BUG-0511: A press at a multi-gang switch does not start its automation

- Area: Automations
- Status: Fixed, watching
- Reported: 2026-12-30 (owner)
- Where: `dashboard/apps/places/src/lib/integrations/tuya-lan.ts`, `tuya-mqtt.ts`, `drivers/tuya-local.ts`, `drivers/tuya-app.ts`, `device-push.ts`, `automation-cause.ts`

## Seen

An automation keeps one switch and both gangs of a two-gang switch together. The
single switch's changes reached the gangs; a button on the two-gang switch never
started anything. The stored observations of both gangs had only ever changed
with the automation's own commands.

## Cause

Each gang is its own device row and each row's change was emitted on its own.
Two faults beside that.

1. Tuya devices were only polled, at the cloud account's 30 s (60 s with no
   screen open), although they push every change. A button pressed and pressed
   back inside that window was never seen. That this is what happened at the
   reported switch is read from the data, not observed.
2. The context that marks work as part of a run (`causeContext`) is carried by
   every timer armed inside it. A step's command armed the coordinator's next
   read, so the loop kept that run's depth: a later press was read one deeper,
   and after a mirror step that automation ignored every change.

## Fix

- One held connection per device on the network (protocol 3.3/3.4/3.5, 10 s
  heartbeat, reconnect with backoff); commands go over it. As tinytuya's
  persistent mode and LocalTuya do.
- An app sign-in also hears Tuya's cloud push channel (MQTT), as
  `tuya-device-sharing-sdk` does.
- An account every change of which is pushed is read every 5 minutes, and when
  a connection drops.
- The coordinator's timer, the engine's drain and the hand-over to the central
  engine are armed outside the run context.

## Guard

`test/home/tuya-push.test.ts` (a pushed point fires the trigger with no query),
`test/home/automations/automation-multi-gang.test.ts`,
`test/home/driver-push-contract.test.ts` (every driver listens or says why not).

## Lesson

A device that can say when it changes must be heard, not asked. A held
connection takes the one local slot most Tuya devices have, so the maker's app
reaches them through its cloud while Polaris runs. A developer-project account
has no cloud push here: it needs the Message Service switched on by hand.

See [places-push-audit.md](../places-push-audit.md) for every other driver.
