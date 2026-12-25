# BUG-0454: A light pressed from the Stream Deck turned off and on again by itself, and the key showed the wrong state

- Area: Stream Deck, Places (devices)
- Status: Fixed, watching
- Reported: 2026-12-25 (owner, Kitchen and Living Room Tuya switches, after BUG-0440)
- Where: `dashboard/apps/streamdeck/src/actions.ts`, `dashboard/apps/streamdeck/src/polaris.ts`,
  `dashboard/apps/streamdeck/src/optimistic.ts`, `dashboard/apps/web/src/app/api/deck/run/route.ts`,
  `dashboard/apps/web/src/lib/deck/press-once.ts`, `dashboard/apps/places/src/lib/deck-actions.ts`,
  `dashboard/apps/places/src/lib/mcp-tools.ts`

## Seen

Pressing the "Switch a device" keys for two Tuya switches, the lights went off
and on again on their own, and the keys drew a state the lights were not in.
Reported as the same thing BUG-0440 was meant to have fixed.

Read from the live install on 2026-12-25 (read-only):

- 14 deck `POST` calls in the 12:00 UTC hour and 14 device events, all
  between 12:31:52 and 12:32:48 and all by the deck's key, none from an
  automation (the only enabled one is a battery
  notifier). Pairs such as Kitchen off 12:32:36.5 -> on 12:32:44.7 and Living
  Room off 12:32:38.0 -> on 12:32:46.1 are 8 s apart, which is the plugin's
  per-address timeout: they fit one press and its second arrival.
- The deck key's `POST` calls that hour took 5.7 s on average; 8 of 14 took
  more than 5 s (`ApiKeyCallHour`). The hours before: 4.1 to 4.6 s.
- The plugin's log on the deck's computer: `Polaris did not answer
  places.device-toggle in time` at 12:32:51.578, 15 s after 12:32:36.578.
- The install advertises four addresses with a local CA, so the plugin's
  address failover has local addresses to send to.

## Why

Three things together:

1. **A press was a bare "toggle".** The plugin sent only the key's settings,
   and Polaris chose turn-on or turn-off from the state it had stored at that
   moment.
2. **A press could reach Polaris twice.** The plugin sends through the address
   failover (`packages/core/src/instance-fallback.ts`, since 79742ca6b). It
   waits 8 s for an address, then sends the same request to the next one,
   while the first is still being carried out on the server. The second
   arrival read the state the first had just written and flipped it back.
3. **A press took long enough for that.** `places_device_control` waited up
   to 8 s more for a read of the account to confirm the command. A Tuya cloud
   account is read 2 s after a command and takes seconds itself, so presses
   regularly ran 5 to 10 s.

The key then showed the wrong thing. A press that ran out of time was drawn
as failed, back on its old face, though the light had switched. Its next press
went the opposite way from what the key showed. Two quick presses also
crossed: the first press's answer was drawn over the second press's face, and
both could read the same stored state and send the same command.

## Why BUG-0440 did not catch it

BUG-0440 found one way a newer state was written over (a slow account sync)
and closed it. It also stopped deck keys starting a sync on every press. But
the press was still a server-side flip, and the control tool still waited for
confirmation. Its test covered the sync, not a press arriving twice, and the
failover that resends was in the plugin, not in the code it changed.

## Fix

- A toggle sends where its key showed it going (`on` in `/api/deck/run`,
  `pressedTo` in the plugin, `switchTo` and `naturalTo` in Places). The light
  group, several-devices, device, switch and camera privacy keys ask for that
  instead of flipping what is stored, so a second arrival asks for the same
  thing again. An older plugin sends no `on` and gets the old behavior.
- Every press carries an `idempotency-key`, kept the same when the failover
  sends it again. `/api/deck/run` runs an id once per key and answers its
  second arrival what the first answered (`press-once.ts`, held 2 minutes,
  at most 10,000). This covers every action, not only toggles: a timer's
  added minute, a call's mute, a dial's push.
- Deck keys tell `places_device_control` not to wait for confirmation
  (`wait: false`). The state stream already brings what the device reports,
  and a press now answers in about the time the command itself takes.
- A press of a Places key has its area's keys sent again 3 s later, as
  core's actions already did. A key whose press ran out of time, or a second
  key showing the same device, then shows what happened.
- On the deck, a key pressed again before its last press is answered sends
  its new press after the first, and keeps the newest face until the last
  answer (`InFlight` counts presses). `hub.run` no longer draws an earlier
  answer over it.
- Tests: `apps/streamdeck/test/press-twice.test.ts` (two quick presses, a
  stale reading during them, a failover resend carrying the same id and
  target), `apps/web/test/deck/press-once.test.ts`,
  `apps/web/test/deck/routes.test.ts` (the same press twice runs once),
  `apps/web/test/deck/deck-service.test.ts` (a second arrival after the first
  switched the light off sends off again), `apps/web/test/deck/places-groups.test.ts`
  (group, several devices, device, lock, opener, camera privacy),
  `apps/web/test/mcp/app-tools-places-freshness.test.ts` (`wait: false`).

## Not verified

- Not run on the deck or the Tuya switches. The plugin release reaches the
  deck through its self-update; the server side needs the dashboard update.
- Which address each arrival went to: there is no access log on the edge, so
  the resend is inferred from the timing above, not seen.
- A Tuya cloud read made right after a command may still report the state
  from before it (no evidence of it in this report). If the keys still draw
  the old state for a few seconds after a press, look there:
  `syncAccount` only protects against a read that began before the command.
- The Companion module sends `on` too, but does not queue presses of one
  button, so two of them can still cross over the wire.

## How to keep it from coming back

A press a client may send twice must be safe to send twice. It should say what
it wants ("off"), never what to change ("flip"), and carry an id the server
runs once. Anything that waits on the device inside a press must answer well
before the client's per-address timeout (8 s).
