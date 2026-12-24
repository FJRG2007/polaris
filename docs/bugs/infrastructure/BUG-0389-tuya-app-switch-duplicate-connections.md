# BUG-0389: Switching Tuya to the Smart Life app left three connections and the old error

- Area: Places; Devices (Tuya)
- Status: Fixed, watching
- Reported: 2026-12-13 (owner)
- Where: `dashboard/apps/places/src/lib/device-accounts.ts` (`connectAccount`, `reconnectAccount`,
  `settleTwins`), `dashboard/apps/places/src/lib/device-handover.ts` (`retireEmptied`),
  `dashboard/apps/places/src/lib/refusal-text.ts`,
  `dashboard/apps/places/src/screens/devices/connect-dialog.tsx`,
  `dashboard/apps/places/src/screens/actions.ts` (`pollDevicePairingAction`, `finishDevicePairingAction`)

## Seen

After the Tuya cloud project's IoT Core plan ran out, the owner used "Connect
Smart Life / Tuya Smart app instead" and scanned the QR code. The dialog kept
saying it was waiting for the scan for several seconds after the app had
confirmed. Then the connections list showed the cloud project still marked
"Plan ran out" and three "Smart Life / Tuya Smart app" connections made in
the same minute, holding 0, 0 and 1 devices. The note above the list read
"Smart Life / Tuya Smart app has no devices left: they moved to Smart Life /
Tuya Smart app", and its button said "Remove Tuya".

## Cause

- Every poll that came back with an accepted sign-in created a new
  connection. Nothing tied a connection to the Tuya account it signed in to.
  Tuya returns the same login result to every poll of a confirmed code, and
  the server only answered after connecting and reading every device. The
  dialog kept polling every few seconds (or retried a request that timed out
  on its end), so each answer that came back during that time added one more
  connection.
- The handover then passed the device from each new twin to the next (the
  newer one wins between two that work), which left two empty twins. The
  notes named connections by their way in only, so a move between two twins
  read as a move from the app to itself.
- The cloud project kept its refusal after handing over its last device, and
  the background reads kept marking it lapsed again.
- The dialog only had a "waiting" state. Connecting and reading devices
  happened inside the same request, so the screen gave no sign that the scan
  had worked.

## Changed

- `PlaceDeviceAccount.identityKey` plus a unique key on (install,
  connection, identityKey), added by an additive migration. Drivers that sign
  in to an account report which one (`identity`: Tuya app `uid`, Philips
  cloud email). `connectAccount` gives an existing connection for the same
  account the new sign-in instead of adding one. A concurrent create that
  hits the unique key joins the row that won.
- `settleTwins` merges existing duplicates once per install per process,
  from `listAccounts` (which the background reads call at boot), and again
  on every connect. The kept row is the one holding devices. Devices from the
  others are moved onto it with their ids, names, rooms, automations and
  history. Move notes are re-pointed to it, and the empty rows are deleted.
  It keeps the freshest working sign-in. A twin that still holds a row the
  kept one already has is left in place, so nothing is lost. Safe to run
  again.
- A failing connection that hands over its last device is marked
  `replaced`, with its error cleared. Syncs, push and the refusal banner skip
  it. The table shows "Replaced" with where the devices went.
- Move notes and the remove button name connections by their way in, plus
  their own name when two use the same way in (`account-names.ts`).
- The QR dialog polls every 2 s. It asks the server to answer as soon as the
  sign-in is stored (`defer`), then shows "Signed in. Moving your devices
  over..." while `finishDevicePairingAction` reads the devices and takes them
  over. Tuya's login result does not report a scan that has not been
  confirmed yet, so there is no separate "scanned" step to show.
- Swept for the same problem: Philips cloud (emailed code) now uses the same
  identity key. No other Places connection signs in by QR or app pairing.
- `markAccount` skips a `replaced` row: a background sync that fails against
  the old credentials can no longer flip it back to `lapsed` or `refused` and
  undo the retirement.
- `repointMoves` is scoped to the install and keyed off the `moved:` prefix,
  not a bare substring match, and pages through the event history (500 rows
  at a time) instead of only the first 1000 - a twin folded on a large
  account now gets every one of its move notes repointed, not just the first
  page, and cannot repoint another install's note that happens to share an
  id.
- `reconnectAccount`'s "that sign-in is already connected" refusal is now
  matched and translated by `placesRefusalText` (`refusals.signInTaken`),
  like every other Places refusal.
- A failed device read after a confirmed sign-in no longer surfaces as an
  error in the dialog: the connection is made either way, so it closes out
  and hands back whatever accounts it could read; the next background read
  picks up devices a failed read missed.

## Verified

- `apps/web/test/home/tuya-app-switch.test.ts` runs the whole sequence
  through the account layer, sync and handover: waiting, three concurrent
  answers -> one connection, takeover with history kept, cloud project
  replaced with its error cleared and not read again, notes naming the
  cloud project, a later scan reusing the connection and ending the old
  terminal, a merge of three existing twins (idempotent), and a twin with a
  clashing device kept.
- `apps/web/test/home/device-handover.test.ts`: a failing connection becomes
  replaced only once empty.
- `apps/web/test/home/connection-attention.test.ts`: a replaced connection
  stays replaced and silent against a later failure.
- `apps/web/test/home/places-refusal-text.test.ts`: the "already connected"
  refusal reads in Spanish with the other account's name kept.
- Not exercised: a real QR scan against Tuya, or the migration on a running
  database.

## If it happens again

Look for `places: duplicate connections could not be merged` or `places: a
duplicate connection still holds devices and was kept` in the dashboard log.
Check that the driver's `identity` returns a value for the stored
credentials.
