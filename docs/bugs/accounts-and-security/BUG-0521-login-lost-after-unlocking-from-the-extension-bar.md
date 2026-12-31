# BUG-0521: A login is not saved after unlocking from the extension's bar

- Area: Browser extension
- Status: Fixed, watching
- Reported: 2026-12-30
- Where: dashboard/apps/extension/src/entrypoints/autofill.ts

## Seen

On a sign-in page the bar said "Unlock Polaris to check this login". The vault
was unlocked from its button and the login was never offered again, so it was
not saved.

## Cause

From the code, not reproduced in the reporter's browser:

- The bar asked the worker whether the vault had opened only after its own
  button was pressed, and only in the page that drew it. A sign-in that moved on
  to another page drew a new bar that never asked, and so did an unlock from the
  toolbar.
- A page that redrew its body removed the bar, which ended the asking.
- The worker dropped the waiting login before weighing it, so a failure there
  lost it.
- The restart into a new version did not count a login waiting for the unlock as
  something being held, and a restart clears session memory.

## Changed

The bar asks from the moment it is drawn and puts itself back if the page
removes it. The unlock itself weighs what was waiting, so the offer no longer
depends on the page that asked. The waiting login is dropped only once weighed,
and holds off the restart. It stays in session memory, for the tab and site, for
five minutes.

## Verification

Worker tests: capture while locked, worker recycled, unlock, save from another
page of the site; a unit test for the asking. Not exercised in a real browser.

## If it happens again

Which page the bar was on, whether the address changed before the unlock, how the
vault was unlocked, and how long after the sign-in.
