# BUG-0572: Signed out after switching the computer off

- Area: Auth; Session risk; Desktop
- Status: Fixed, watching
- Reported: 2027-01-02 (owner, desktop app on Windows)
- Where: `dashboard/apps/web/src/app/api/session/risk/route.ts`,
  `dashboard/apps/web/src/app/oauth/login/` (`page.tsx`, `session-restore.tsx`),
  `clients/desktop/src/main/sign-in-on-disk.ts`

## Seen

The desktop app opened on the sign-in screen in the morning. It said the session had
reached its time limit, and that session had none. Nobody had closed it.

## Why

The session's rotating token changes every ten minutes. Chromium writes cookies to
the disk every thirty seconds, and the computer was switched off about twenty seconds
after the app was last heard from. It came back with the token before the newest one,
past its two minute grace, and the server refused every request: BUG-0436 made that
refusal soft for a phone, whose next request carries the newest token. This browser
no longer had it, so every request was refused.

The reason on screen was another session's. The session was refused without being
ended, so it had no record, and the sign-in screen showed the newest record it did
find for that account, which was from an earlier session.

## Fix

- A session bound to a device key may answer with it while it is refused for an
  outdated token, and only then. The key cannot be read out of the browser, so the
  owner's browser is handed the newest token and goes on to where it was, and a copy
  of the cookies still gets nothing. Ten times a day per session at most, so two
  copies of a whole profile cannot keep putting each other back unnoticed.
- The desktop app writes the sign-in to the disk as soon as it changes, and when it
  closes or the computer sleeps.
- An account refused without its session ending no longer shows why an older session
  of it ended.

A session with no device key (an address without HTTPS) still has nothing to answer
with, and signs in again.

## Guard

- `apps/web/test/auth/session-risk/rotor-across-navigations.test.ts`: back four hours
  later with the previous token; with the key, without it, with another one.
- `apps/web/test/auth/stale-rotor-loop.test.ts`: the sign-in screen ends nothing before
  the key had its chance.
- `clients/desktop/test/main/sign-in-on-disk.test.ts`.

## Lesson

A token that rotates is only as safe as the last one the disk holds. Before refusing
an old one, ask what the owner's own device can still prove.
