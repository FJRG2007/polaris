# BUG-0345: The copy-address button showed no check and copied nothing on a plain-http address

- Area: Hospitality, shared UI
- Status: Fixed
- Reported: 2026-12-08, by the owner
- Where: `dashboard/packages/ui/src/lib/clipboard.ts`, `dashboard/packages/ui/src/components/copy-button.tsx`, `dashboard/apps/calendar/src/screens/contact-links.tsx`

## What happened

In Hospitality > Devices, the button beside a device's address showed no check
mark and nothing reached the clipboard when the dashboard was opened on a
plain-http LAN address.

## Cause

- `navigator.clipboard` does not exist outside a secure context. The copy
  button in builds before #1432 returned early when it was missing, so it never
  tried another way and never showed the check.
- The shared fallback (`copyWithSelection`) appended its hidden textarea to
  `document.body`. Inside a dialog, such as the address QR dialog, the focus
  trap takes focus back from anything outside it, so the selection was empty
  and `execCommand("copy")` copied nothing.
- The calendar's contact links kept their own copy wrapper instead of the
  shared helper.

## What was changed

- The fallback places the textarea inside the open dialog when there is one,
  and reports failure when focus does not land on it, so the button falls back
  to showing the value for a manual copy instead of a false check.
- The calendar's contact links use the shared `copyText`.
- The clipboard guard test now also catches a clipboard alias write and a
  hand-rolled `execCommand("copy")`, with an allowlist entry per file that
  writes an image, and fails on a stale allowlist entry.

## Verified

- `packages/ui` clipboard tests pass; the two new ones (copy inside a dialog
  trap, focus that never lands) fail without the fix.

## Not verified

- A real browser on a plain-http device address.
