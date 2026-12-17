# BUG-0415: Saved Wi-Fi that failed to apply is never applied again

- Area: Router; UniFi
- Status: Fixed, unverified on the reporter's router
- Reported: 2026-12-18 (owner)
- Where: `dashboard/apps/web/src/lib/router/equipment/wifi-reconcile.ts`,
  `wifi-drift.ts`, `wifi-drift-state.ts`, `network-service.ts`
  (`applyToStoredController`), `dashboard/apps/web/src/lib/cron/jobs.ts`

## Seen

An Apply saved a network with Wi-Fi but the controller refused the Wi-Fi
(BUG-0414). After the fixed version was installed the Wi-Fi still did not
exist; it appeared only when the owner opened the network and pressed Apply
again by hand.

## Cause

The desired networks are saved before the controller is asked, and the push to
the controller ran only inside the Apply request. A failure was shown once on
that screen and nothing ever retried it, so a saved state could stay unapplied
for good.

## Changed

- A scheduled pass (`router-saved-wifi`, every two minutes, leased) lists each
  controller's Wi-Fi networks and compares them with the saved networks and the
  record map (`wifiToReapply`). Only a network whose Wi-Fi has no record, or
  whose record is gone from the controller, is pushed, through the same
  function the Apply button uses. The router is not touched and networks that
  are already there are not written again.
- A controller that fails backs off (2 minutes doubling to an hour, kept as a
  setting so a restart does not reset it); failures are logged server-side.
- After three failures in a row the Router screen says the saved Wi-Fi is not
  on the controller yet and that Polaris keeps retrying.

## Verified

- Vitest: `apps/web/test/router/equipment/wifi-drift.test.ts` (decision and
  backoff), `networks-apply.test.ts` (writing only the named networks removes
  none of the others).
- Not exercised against a real controller.

## Kept from happening again

- Whatever is saved as desired and can fail on a second system has a pass that
  brings it in line on its own, never only the button that saved it.
