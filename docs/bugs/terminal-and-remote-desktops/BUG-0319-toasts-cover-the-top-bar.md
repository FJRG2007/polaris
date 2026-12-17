# BUG-0319: Toasts cover the bell and the account menu in the top bar

- Area: Shell, notifications
- Status: Fixed
- Reported: 2026-12-06, by the owner: the "New to Polaris?" tour offer covered the bell until it was closed
- Where: `dashboard/packages/ui/src/components/toast.tsx`, `dashboard/packages/ui/src/styles/tokens.css`

## What happened

The toast stack is fixed to the top corner of the window, 1rem from the edge,
which is inside the 3rem top bar. A toast that closes itself only hides the bell
for a few seconds; the tour offer has no timeout, so the bell and the account
menu stayed under it until the reader closed it. Every other toast (call rings,
saved notices) sat over the same controls.

## Fix

The stack's top is now `--toast-top`. It keeps the corner (clear of the desktop
app's window buttons) everywhere, and a page that draws the top bar
(`.app-titlebar`, in the app shell and the public pages) moves it just under the
bar, past the connection strip when that is up. Embedded pages and device
screens, which have no bar, are unchanged.

## Not verified

Not rendered in a browser here; the check is the next dashboard image.
