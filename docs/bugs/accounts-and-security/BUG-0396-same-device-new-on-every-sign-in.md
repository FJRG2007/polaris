# BUG-0396: The same computer counts as a new device on every sign-in

- Area: Auth; Session risk
- Status: Fixed, watching
- Reported: 2026-12-14 (owner)
- Where: `dashboard/apps/web/src/lib/session-risk/engine.ts` (`openSessionRisk`,
  `deviceHistory`, `noteDeviceMarks`), `dashboard/apps/web/src/lib/session-guard.ts`
  (step 7a), `dashboard/apps/web/src/lib/session-limits.ts` (`deviceStanding`,
  `releaseNewDevice`)

## Seen

Every sign-in on the same computer showed "Device trust: New" and "This sign-in
lasts: 7 days", twice on one day, although the account had no session length
limit. The sessions kept ending a week in, and the next sign-in was new again.

## Cause

The risk engine dated a device only from the single mark the session's first
request carried (the browser's mark cookie, else the desktop app's computer
id), and recorded that mark against the account only at that moment. A device
was therefore new whenever:

- the first request carried no mark, or one the account had never recorded -
  a mark that reached the session on a later request was written on the
  session but never into the account's register of devices;
- the desktop app or a browser presented a browser mark it had not kept while
  the computer's own mark was the one the account knew: only the browser mark
  was looked up, so the computer the account had used for months read as new,
  and its own mark was never recorded either.

A device read as new is not recorded later, so the next sign-in on it was new
again, each one held to the new-device length (`NEW_DEVICE_SESSION_MINUTES`).

A device held by the new-device rule (second step, passkey, approval) was not
the cause: `releaseNewDevice` records it once it clears, and keeps doing so.
The "wait before a new device can change security" setting never touches a
session's length.

## Changed

- A device is every mark it presents (`deviceMarksOf`): it is known when any
  of them is recorded, flagged when any of them is, and every one of them is
  recorded at sign-in and when a held device clears.
- A session through every gate records the marks it shows on the activity
  stamp's clock and at once when a mark arrives that the first request did not
  carry (`noteDeviceMarks`, guard step 7a), so the next sign-in on the device
  is known.
- A session taken for new whose device then proves to be one the account
  recorded before the session started gets the length a sign-in on a known
  device would have had, set again from its own signals. A device first seen
  with that session, and a flagged one, keep the new-device length. A device
  still held by the new-device rule is never recorded until it clears.
- Existing installs need no migration: a session signed in now records its
  device on its next activity stamp, and one held to 7 days only because its
  device was misread gets the usual length then.

## Verified

- Vitest: `apps/web/test/auth/session-risk/device-recognition.test.ts` drives
  the real engine and new-device register through two sign-ins on one device:
  mark on the first request, mark arriving later, a browser mark not kept with
  the computer's mark unchanged, a device cleared by the new-device rule, a
  held device never made known, a session lifted once its device proves known,
  and never lifted for a device first seen with it or a flagged one. The suite
  fails on the previous engine. The session-limit flow tests still pass.
- Not exercised against a running deployment or in the desktop app.

## If it happens again

Compare `account.session.risk` entries: `device: new` on a computer that
signed in before means none of its marks matched `RiskDevice`. Check which
marks the session row carries (`browserMark`, `machineMark`) against the rows
recorded for the account.
