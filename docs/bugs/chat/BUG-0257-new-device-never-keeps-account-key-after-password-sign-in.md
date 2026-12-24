# BUG-0257: A new device signed in with the password never kept the account key

- Area: Chat, end-to-end encryption (Android app, browser, desktop app)
- Status: Fixed, watching
- Reported: 2026-12-02 (CI run 46900710997, "Chat E2EE two browsers")
- Location: dashboard/apps/web/src/lib/chat/e2ee/sign-in-client.ts,
  dashboard/apps/web/src/lib/chat/e2ee/account-key-client.ts,
  dashboard/apps/web/src/app/oauth/login/login-form.tsx,
  dashboard/apps/web/src/lib/chat/e2ee/held-password.ts,
  dashboard/apps/web/src/app/oauth/2fa/two-factor-view.tsx

## Seen

On a phone signed in for the first time, every sealed conversation said "Your
chat key is not on this device, so this message cannot open here yet", and kept
saying it. In CI, `late-device.e2e.ts` scenario c (PR #1274) failed on Fay's new
devices; their traces show the sign-in's last request aborted when the page
moved on to the dashboard.

## Cause (confirmed in the traces and the code)

After a password sign-in over OPAQUE the server releases the account key's
password envelope, and the browser opens it with the login's lock key - but
only after one more request (`keyState()`, to check the key against the one the
account published) and only then writes the device lock. That work was queued
in the background and never awaited: the form moved to the dashboard at once.
A move that reloads the page aborts the request in flight, and the module
holding the queue and the lock key is gone with it, so the device lock was never
written. The phone app's move after a sign-in is always a whole page load
(`landAfterSignIn`, `window.polarisMobile`), so on Android it was cut off every
time; in a browser it depended on timing. The next sign-in on that phone hit the
same race, so it never recovered on its own.

BUG-0238's follow-up (`preloadPasswordLock()`, PR #1270) removed one wait from
that window - the password lock chunk - but the window itself was still there.

## Changed

- The sign-in no longer leaves the page while the key step is in flight. The
  form waits for the queued work (`settledWithin()`, at most `SETTLE_MS` =
  15 s) before it lands, and the button says "Securing this device" meanwhile.
  The second-factor page does the same for the work it queues. A wait that
  runs out still signs in. Passkey sign-ins already awaited their key step.
- The key a password sign-in releases is put aside on this browser first thing,
  before any request (`keepReleasedKey()`): opened from the envelope in memory
  and kept under its own slot (`<userId>/password`), sealed by a fresh
  non-extractable key in IndexedDB - the same form and protection as the device
  lock, and under the phone or desktop app's key store where the app offers one.
  The OPAQUE export key and the lock key derived from it are never stored. The
  next call that reaches for the key (`fromDevice()`, which every sealed chat
  goes through) checks it against the published key and promotes it to the
  device lock, or drops it if the account no longer publishes it. A finished
  sign-in deletes the slot, and signing out deletes it with the other slots.
- Steps that need the password itself - moving an account onto OPAQUE, or
  sealing a password lock - cannot be resumed after a load, because the
  password is never stored; the wait above is what covers them, and a cut one
  is retried at the next sign-in as before.

The Android and desktop apps host this same sign-in page; nothing in either app
changed, so neither has a new version.

Prior art: password managers derive the vault key during unlock, before the
vault opens, and keep it in memory; Element runs its "complete security" step
after sign-in, before the app is entered. The same here: the device secures the
key before the dashboard, with the page saying so.

## Verified

- `test/chat/e2ee/sign-in-moves-on.test.ts`, through the real sign-in and
  account-key clients and the real IndexedDB store code: the form's wait leaves
  the device lock written; a page loaded again the moment the sign-in was
  answered (every later request aborted) still ends with the key on the device
  on the next page; a put-aside key the account no longer publishes is dropped;
  a hanging key step stops the wait in time and leaves the key put aside.
- `test/chat/e2ee/login-form-kill-switch.test.tsx`: the form does not navigate
  until the key step is settled.
- `test/e2e/chat-e2ee/sealed-chat.e2e.ts` 1b: a new context with the phone app's
  `window.polarisMobile` (so the move is a whole page load) signs in and holds
  the device lock in IndexedDB the moment it lands. Runs in CI only.

## Not verified

On a real Android phone or the desktop app. The e2e case runs in CI
("Chat E2EE two browsers"), not on this machine.

## If it happens again

The phone's IndexedDB databases named `polaris-chat-keys:<userId>` and
`polaris-chat-keys:<userId>/password` (whether either holds a `device-lock`
record), and a trace of the sign-in showing which `/api/e2ee/keys` request was
aborted, if any.
