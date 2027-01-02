# BUG-0560: Encrypted chats stayed locked on a second device, and one phone held the only copy of a key

- Area: Chat (end-to-end encryption)
- Status: Fixed, watching
- Reported: 2026-12-31 (owner: browser, Windows desktop app, a second account on a PC and an old Android phone)
- Related: BUG-0103, BUG-0141, BUG-0232, BUG-0257, BUG-0259, BUG-0295, BUG-0307

## Seen

- Opening a chat showed "Earlier messages open here by themselves once one of
  your other devices is open", with another device of the account open.
- A message just sent from the browser showed as locked in Polaris Desktop,
  signed in to the same account and open at the same time.
- On a second account every message stayed locked on the PC until an old phone
  was switched on and a chat opened on it. The PC then asked for the password.
- "Save it now" under the recovery kit line led to the Security page.

## Cause

1. **A second device of an account was never added to a group by a sender.**
   `reconcileLeaves` added accounts with no leaf, not devices. A later device of
   an account joined only by opening the conversation, so anything sent before
   that was readable there only with the account key. The same since BUG-0232,
   whose fix covered keys held on a device, not this.
2. **A stream closed for good was never reopened.** A web container being
   replaced answers 502, `EventSource` gives up, and neither `mux.ts` nor
   `shared-stream.ts` opened it again. Every update left open pages deaf to
   `device-key` and `keys` frames until a reload (the path BUG-0259 relies on).
3. **The `device-key` frame reached the hand-over only through the chat
   screen** (`chat-shell.tsx`). Every other page waited for its next poll
   (BUG-0307 noted this and added polling).
4. The waiting line showed at once, and counted any signed-in session as a
   device that would answer.
5. An answer sealed before a key rotation stayed on the request for good.
6. A key store that did not answer read as "no key here".
7. **One copy of a key.** An account's password lock is sealed only when the
   password is typed where the key is. A password typed on a browser without
   the key was thrown away, so the lock was asked for again once it arrived.
8. **A device added by a sender could keep its rows locked after joining.**
   `joinOnOpen` answered "did not join" when the Welcome put the device in, so
   rows the screen had read before the join were never opened again. Found by
   reading the code after `second-device.e2e.ts` failed twice in CI; the logs do
   not show the browser's side, so its link to that failure is not proven.
   Also: a warm-up ignored `unjoined` (one refused send), a device at an epoch
   waited for the message carrying that epoch's key although it can derive it,
   and one refused key package kept every other newcomer out of the commit.

Not established: why the second account's PC had no copy of the key, and why
its phone did not answer before a chat was opened on it. A request that never
returns holding the hand-over's one look is one possibility, now bounded.

## Fix

- `roster` answers `unjoined`: the signed-in devices of the group's own people
  that hold no leaf. The next sender adds them before sealing.
- A closed stream is opened again, with backoff.
- `DeviceKeyHandover` follows the stream itself, on every page. Key requests
  time out after 30 seconds.
- Nothing is said for 15 seconds. After that the line offers Unlock and promises
  no device.
- A join by Welcome counts as a join, the key of the current epoch comes from
  the group's exporter, and additions fall back to one at a time.
- A stale answer is dropped when the device asks again.
- A password typed anywhere on the dashboard seals the missing password lock,
  at once or when the key arrives (memory only, 10 minutes).
- The browser is asked to keep the origin's storage (not in Firefox, which
  prompts).
- The recovery kit is made and shown in the chat.

## Limits

- A message sealed before a device was added still needs the account key.
- An account with no password, passkey or recovery lock and no device holding
  its key cannot be recovered. The server holds no key, by design.
- An account that signs in only without a password gets a password lock only
  when it next types one.
- A phone app in the background does not answer; its notification service cannot
  run the page's cryptography.
- A desktop app whose system key store refuses to seal cannot keep a key.
