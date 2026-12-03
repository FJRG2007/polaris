# BUG-0259: A sealed message took a minute or more to open on a device of the account whose phone had just joined

- Area: Chat (end-to-end encryption)
- Status: Fixed, watching
- Reported: 2026-12-02 (Android app users: sealed chats not loading; PR #1274, run 46932377250, job 143644457620)

## Seen

`late-device.e2e.ts` scenario a timed out waiting for "after the phones opened
it" on Ben's computer. Both phones opened it about three seconds after it was
sent; Ben's computer still read "This message has not opened here: nobody who
can read it has passed its key to this device yet" a minute later, and the
server logged `sealed messages stuck on a device` for that conversation.

The traces (`trace-late-1.zip` Ben's phone, `trace-late-3.zip` Ben's computer)
show the order:

1. Ben's phone, signed in before his account had a chat key, joins on opening
   (`commit` epoch 2 -> 3) and sends the epoch's key into the group.
2. It calls `put-history-keys` for epoch 3 with one envelope, to Ada's account.
   Ben's own account gets none. Its later `index-stretch` for epoch 3 answers
   `noHistoryKey`.
3. Ada sends the message under epoch 3. Ben's computer holds the account key
   but is not in the group, so it reads epochs from the account's envelopes:
   `history-keys from 3` answers `[]`, and the row waits.
4. The computer's ask for keys was throttled: it had asked for epoch 0 eighteen
   seconds before, and the ask was rate-limited per conversation, so no
   `request-history-keys` named epoch 3. Nothing else woke the row until the
   one-minute stuck bound asked again.

## Cause

- `MlsDevice.sealHistoryKey` never sealed an epoch to the device's own account
  unless the device held the account key. A device without it that moved the
  group on (a phone joining on open) sealed the new epoch to every member but
  its own account, so that account's devices outside the group had no way to
  the key except another member passing it over on request.
- The live `keys` frame that tells screens a key arrived skipped the account
  that wrote it, so the account's other devices were never told even when an
  own-account envelope was written.
- `askForWaiting` throttled asks per conversation, not per epoch: a row of a
  new epoch waited out the rest of an ask made for an earlier one.
- A recovery code, sign-in or QR hand-over on a page that already had chat
  open was noticed only at the next look, up to 30 seconds later.

## Changed

- `dashboard/apps/web/src/lib/chat/e2ee/mls-client.ts`: `sealHistoryKey` seals
  to the device's own account under the key the server serves, only when the
  device lacks the account key and the key log vouches for that key.
- `dashboard/apps/web/src/lib/chat/e2ee/mls-handler.ts` and
  `dashboard/apps/web/src/app/api/chat/stream/route.ts`: a `keys` frame for keys
  given reaches the writer's own account too; its own ask still does not.
- `dashboard/apps/web/src/lib/chat/e2ee/sealed-chat.ts`: asks for waiting keys
  are throttled per epoch; an account key kept on this browser
  (`onAccountKeyKept` in `account-key-client.ts`) is picked up at once.
- `dashboard/apps/web/test/e2e/chat-e2ee/late-device.e2e.ts`: scenario a
  asserts every device opens within 15 s of what unblocks it (the send, the
  key arriving, the recovery code), and reports each time.

## Verified

- `test/chat/e2ee/mls-delivery.test.ts`: a keyless device that joins seals the
  epoch to its own account and its screens are told; the account's computer
  outside the group opens the next message from the envelope. A key the log
  does not vouch for gets no own-account envelope. The first test fails with
  the `mls-client.ts` and `mls-handler.ts` changes reverted.
- `test/chat/e2ee/sealed-stuck.test.ts`: a row of a new epoch is asked for at
  once, two seconds after an ask for another epoch.
- `test/chat/e2ee/sealed-key-kept.test.ts`: a key kept while chat is open is
  adopted at once and the waiting conversation is reopened.
- The live frame filter in `app/api/chat/stream/route.ts` has no unit test of
  its own; the e2e run covers it.
- Not exercised locally: the two-browser e2e needs Docker. The PR's
  "Chat E2EE in two browsers" run is the check.

## If it happens again

The traces of every device in the scenario, `server.log` (the `stuck on a
device` lines with `holdsAccountKey`), and for the late device: the
`put-history-keys` recipients of the commit that made the message's epoch, the
`history-keys` answers for that epoch, and whether a `request-history-keys`
naming that epoch was sent.
