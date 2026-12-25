# BUG-0440: A light switched from a key flipped back a few seconds later

- Area: Places (devices), Stream Deck
- Status: Fixed, watching (returned with another cause, fixed in BUG-0453)
- Reported: 2026-12-22 (owner, two Tuya switches pressed almost together)
- Where: `dashboard/apps/places/src/lib/devices.ts` (`syncAccount`),
  `dashboard/apps/places/src/lib/deck-actions.ts`

## Seen

Switching two lights off or on from the Stream Deck at nearly the same time,
a few seconds later Polaris acted as if the opposite had been done. Not the
first time.

## Why

An account sync lists every device (seconds on Tuya: a local read per
device) and then writes each state it read. A command sent while that list
was running writes the state it set, and the sync then wrote the older state
back over it. The key showed the old state, its next press went the wrong
way, and automations saw a change that never happened. Each deck press also
started such a sync before and after the command (`places_devices` read the
account again when its state was older than its turn), which made the overlap
likely whenever two keys were pressed close together.

## Fix

- `syncAccount` notes when its list began and leaves out the state fields of
  any device whose state was written after that (`overtaken`, `withoutState`).
- Deck keys read the held state (`stored: true`) and no longer start a sync
  on each press.
- Test: `apps/web/test/home/sync-keeps-newer-command.test.ts`,
  `apps/web/test/deck/places-actions.test.ts`.

## How to keep it from coming back

A slow read must never write back over a newer write: compare when the read
began with when the row was last set by a command.

## Returned

2026-12-25: the lights flipped back again. Not this cause: a press reached
Polaris twice (the plugin's address failover resent it after 8 s) and each
arrival flipped what was stored. See
[BUG-0453](BUG-0453-light-key-press-runs-twice.md).
