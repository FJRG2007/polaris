# BUG-0573: After a Polaris update the page stayed empty until reloaded by hand

- Area: Dashboard
- Status: Fixed, watching
- Reported: 2027-01-02
- Where: `dashboard/apps/web/src/lib/network-retry.ts`,
  `dashboard/apps/web/src/lib/use-restart-recovery.ts`

## What happened

A few seconds after an update was installed from Settings, the desktop app
showed nothing. It stayed like that for almost four minutes, until the page was
reloaded with Ctrl+Shift+R.

## Cause

Confirmed from the desktop's `perf.log`: `TypeError: network error`, twice a
second, from the restart until the reload. The page's data was cut short while
it was arriving, because the server restarted. The error screen retries a
network failure three times, further apart each time, and then says so. React
keeps a page whose data was cut, so every retry threw the very same error
object, and the count skips an object it has already counted. It never got past
one: a retry every half second, for ever, with nothing drawn.

## Fix

- The same object coming back from a retry is recognized (`retriedInVain`).
  Rendering again cannot cure it, so no more retries are scheduled.
- `useRestartRecovery` takes it from there: it asks the server until it answers
  and loads the page again, through the same guards as every automatic reload
  (never over a call or unsaved work, at most three times). If it may not
  reload, the card with Try again and Reload is shown, never an empty page.

## Verified

`test/components/network-retry.test.tsx`: the same object back loads the page
again after one retry, and waits while the server is still starting. Not seen
yet on an installed update.

## If it comes back

The `page-error` lines of the desktop's `perf.log` around the update, and what
was on screen: nothing, the "updating" card, or the connection card.
