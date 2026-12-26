# BUG-0484: Testing an automation that was never published refused every device step

- Area: Automations
- Status: Fixed, watching
- Reported: 2026-12-26, by the owner: the "Modo cine" draft's last test read "Refused" on its first light
- Where: `dashboard/apps/web/src/lib/automations/service.ts`, `dashboard/apps/web/src/lib/automations/engine.ts`

## What happened

A draft built with Polar ("Modo cine": turn the living room, kitchen and dressing
room lights off, bathroom untouched) was tested from the editor. The first
"Places: operate a device" step showed "Refused" and nothing else ran. The editor
gave no reason.

## Cause (confirmed in the prod run row)

A run acts as the automation's `runAsId`, which is set only when the automation
is published. The engine used it for test runs too, so a draft that was never
published had no one to act as, and its first device step was refused with
`runAsGone`.

## Fix

A test run stores the tester in its cause (`testBy`, set after the sample is
merged, so a sample cannot choose it) and acts as them. The tester already passed
the edit check, and the runner still checks their permissions and shelf access.
The editor shows the run's or step's error text beside the last test's status.
Shipped in #1947.

## Tests

`history.test.ts`: the runner mock refuses when nobody is set, as the real one
does; a new case tests a never-published draft.

## Not verified

Not exercised in a browser; the owner has not run the test again since the update.

## If it happens again

Read the run's error in the editor (now shown). If it names permissions, check the
tester's access to the devices; if it names nobody, look for another path that
starts a run without `testBy`.
