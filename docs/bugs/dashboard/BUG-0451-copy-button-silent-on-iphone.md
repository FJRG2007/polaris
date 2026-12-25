# BUG-0451: A copy button on an iPhone showed no check and copied nothing

- Area: Dashboard, shared UI
- Status: Open, hardened
- Reported: 2026-12-24, by the owner
- Where: `dashboard/packages/ui/src/lib/clipboard.ts`, `dashboard/packages/ui/src/components/copy-button.tsx`

## What happened

In iPhone Safari on the https domain, tapping the copy button on a Vault password, or on a router's
Wi-Fi password, did nothing: no check mark, no copy-by-hand dialog and nothing on the clipboard.

## Cause

Not confirmed. It did not reproduce in Playwright WebKit with iPhone emulation,
on an https or a plain-http origin, inside and outside a dialog. That build is
not iOS: it does not apply iOS's tap or clipboard rules.

Two gaps in the shared layer could produce the report:

- A clipboard write the browser never answers was waited on forever, so there
  was neither a check mark nor the copy-by-hand dialog.
- The shared copy button was a 14 px touch target, which a finger can miss.

## What was changed

- A write left unanswered for 1.5 s now counts as refused: the other ways are
  tried and the copy-by-hand dialog opens. The wait for a value still being
  fetched is not counted. Later taps on that page copy through the selection
  first, while the tap still counts.
- The shared copy button has a 44 px touch area on a touch screen.

## Verified

- `packages/ui` clipboard tests, including the unanswered write.
- In WebKit with iPhone emulation, an unanswered write reaches the manual-copy
  listener.

## Not verified

- A real iPhone. If it still happens, what is needed is whether the
  copy-by-hand dialog appears, and whether the address is http or https.
