# BUG-0232: Encrypted messages wait forever on a new device

- Area: Chat (end-to-end encryption)
- Status: Fixed, not yet run on a phone
- Reported: 2026-12-01 (owner, Android app, account `demo`)

## Seen

In the Android app, signed in as `demo`, every message of the encrypted direct
chat with `FJRG2007` read "Waiting for this message. This may take a while."
The new-device security notice had arrived, and restarting the app changed
nothing.

## Evidence (live instance, read-only, 2026-12-01 19:40 UTC)

- Conversation `01a0720a-e8fc-7003-8e98-3c02f25a5211` (dm): MLS group at epoch 1,
  one commit (seq 2, 2026-11-29 15:23:39) and one Welcome, to
  `demo/3af5aa1e...` (the Windows browser). 5 sealed rows: 2 at epoch 0
  (2026-11-29 12:42, from `FJRG2007/69711049...`), 3 at epoch 1 (the last one
  2026-12-01 19:33:01).
- `ChatHistoryKey` for the conversation: one row, epoch 1, recipient `demo`.
  None for epoch 0, and none for `FJRG2007` at all.
- `ChatAccountKey`: `FJRG2007` created 2026-11-29 15:22:07, `demo` 15:23:07 -
  both after the epoch-0 messages, and `FJRG2007`'s after its device
  `69711049...` (registered 12:39:52) had opened.
- `demo`'s Android device `0846c865...` registered 2026-12-01 19:34:03 (the
  security notice). Its session `90261e49...` dates from 2026-11-20, before the
  account had a key. `demo` has no `ChatAccountKeyLock` of any kind (no
  password, passkey or recovery-code lock) and no OPAQUE record.

## Cause

Two faults, one symptom.

1. **A device without the account key shows a wait that can never end.**
   A sealed row is opened with its epoch's history key, which reaches an
   account's new device only through an envelope sealed to the account key
   (`findHistoryKey`, `mls-client.ts`). The Android browser never got `demo`'s
   account key: it was signed in before the key existed, and the key lives only
   on the Windows browser that made it, with no lock a new device could open.
   With no key, `findHistoryKey` answers null, the row is marked `waiting`, and
   the screen promises it "may take a while"; asking the other members for keys
   (`askForEpochKeys`) only ever seals to the account key this device lacks.
   Separately, `device()` in `sealed-chat.ts` read the account key once per page,
   so a key that reached an open page later was never used.
2. **A key held only on a device was never passed on.** `FJRG2007`'s device
   opened before its account had a key, so neither the epoch-0 key nor the
   epoch-1 key was sealed to its own account (`sealHistoryKey` skips the own
   envelope without `account`), and nothing sealed them later. The server names
   a key's holders by their envelopes only (`epochKeyGaps`, `mls-delivery.ts`),
   so when `demo` asked for epoch 0 it found no holder, and `FJRG2007`'s other
   two devices could open none of the five messages either.

## Changed

- `mls-delivery.ts` `epochKeyGaps`: an epoch the asker sealed messages in counts
  as held, beside the epochs sealed to them. A device that does not hold such a
  key seals nothing, as before.
- `mls-client.ts`: a key the device holds (made, read in the group or kept from
  an earlier run) is sealed to its own account once the account key is there,
  once per key and run, in the background, when the account has no envelope of
  it yet (`sealOwnCopy`). `adoptAccount` gives an open device an account key that
  arrived later; `holdsAccountKey` says whether it has one.
- `sealed-chat.ts`: a device opened without the account key looks for it again
  at most every 30 seconds and, once found, takes it and reopens every waiting
  row. `sealedKeyMissingHere` / `onSealedKeyHere` expose the state.
- `sealed-receipts.ts` / `message-list.tsx`: a waiting row on a device without
  the key reads "Your chat key is not on this device, so this message cannot
  open here yet." (`messageList.sealedNoKey`).
- `recovery-kit-notice.tsx`: on such a device the chat shows what is missing and
  how to fix it - the recovery code, or signing in again by QR from a device
  where the chats open - with a button to the recovery-code form.

## Recovering the messages already sent

No data change is needed. After this ships:

1. The next time `FJRG2007` opens the chat on the browser that sent them
   (device `69711049...`), it seals the epoch-0 and epoch-1 keys to its own
   account; its other devices then open all five messages. When `demo` asks
   again (a waiting row asks every few minutes), that browser seals the epoch-0
   key to `demo`'s account too.
2. The Android device still needs `demo`'s account key, which exists only on
   `demo`'s Windows browser. Either sign in on the phone again with the QR code,
   approved from that browser (the QR hand-over carries the key), or create a
   recovery kit on that browser (Account > Security) and enter the code on the
   phone. The phone then opens everything without a reload.

No new APK is needed: the app shows the instance's own page.

## The new-device alert

The account was told "A new device can now read your encrypted chats" when the
phone registered, so the owner took the phone to hold the keys. Registering a
device gives it nothing to read with: what is sealed to the account opens only
with the account's chat key, and a new device of a member already in a
conversation is not added to its group by the others - it joins by its own
external commit the first time it sends there (`reconcileLeaves` adds missing
accounts, not missing devices).

Live check at 19:56 UTC: the DM's group is still at epoch 1 (since 11-29
15:23), the phone `0846c865` has no commit or Welcome in `MlsGroupEvent`, its
three key packages are unclaimed, and no message was sent in the DM after it
registered (the last is 19:33:01). A message sent there now would not open on
the phone either, until it has the chat key or sends in that chat itself.

Changed: `register-device` carries `holdsAccountKey` (optional; older callers
send none and keep the plain alert). The alert's title says a device joined,
not that it can read; its body says it opens your messages when it has the key,
and, when it said it has none, that they will not open there yet, how to get
the key (QR sign-in from a device that has it, or the recovery code), with the
link going to the recovery code. Test: `mls-delivery.test.ts`, "the new-device
alert" (failing before).

## Behavior change: a device joins a sealed chat when it opens it

Owner's decision (poll, 2026-12-01): a new device joins a sealed conversation
the first time it opens it, as a linked device does on WhatsApp, Signal and
Wire, and receives every message sent after that. Before, a new device of an
account already in the group stayed out until it sent, edited or scheduled
something there, so even messages sent after it signed in did not open on it
unless it had the account key.

- `MlsDevice.joinOnOpen` (`mls-client.ts`): nothing when the device is already
  in the group or the conversation has no group yet (opening never creates
  one); else a Welcome waiting in the log, else an external commit
  (`rejoin`). One commit per device: later opens find the group and make no
  epoch. Tabs of one browser take turns on the device under its Web Lock and
  reopen the store the first one wrote (`device-across-tabs.ts`), so a second
  tab finds the group. Two devices opening at once race on the epoch; the
  server takes one commit per epoch and `rejoin` retries the loser from the
  newer GroupInfo.
- `joinSealedOnOpen` (`sealed-chat.ts`), called by the channel view once it
  knows the conversation is sealed: once per conversation and page, tried
  again at the next open after a failure, never shown as an error. When it
  joined, rows waiting on keys are opened again.
- Earlier history still needs the account key. The alert and the chat's
  missing-key notice now say "earlier messages", not all of them.

Tests: `sealed-join-on-open.test.ts` (page side, failing before);
`mls-delivery.test.ts` "a new device of an account in the group joins when it
opens the conversation" and "two new devices opening at once" (CI MLS job
only: they need the native binding).

## A wait that cannot end is no longer silent

Nothing told anybody the phone was stuck: the row promised a wait, and the
server never heard of it. Now a sealed row that has waited on a device for
`STUCK_AFTER_MS` (one minute, `sealed-chat.ts`) reads "This message has not
opened here: nobody who can read it has passed its key to this device yet. It
opens when the sender or another member opens this chat." (`messageList.sealedStuck`;
a device without the chat key keeps the missing-key line, which names its own
fix). The device asks the holders again and reports once per conversation and
page (`report-stuck`): how many rows, and whether it holds the account key.
The server logs one line per account and conversation at most hourly
(`noteStuckDevice`, `mls-delivery.ts`), with a count of reports since the
process started:

    polaris: sealed messages stuck on a device: account=<user> conversation=<channel> device=<device> rows=<n> holdsAccountKey=<bool> reports=<n>

No message content and no key is in it. Tests: `sealed-stuck.test.ts`,
`mls-delivery.test.ts` "a device with sealed messages stuck on it".

## Browser scenarios

`dashboard/apps/web/test/e2e/chat-e2ee/late-device.e2e.ts` drives the order of
events behind this bug in real browsers (CI workflow `chat-e2ee-e2e.yml`), the
late device a phone-sized Android browser:

- a. the sender seals before its account has a chat key; the reader's rows turn
  stuck and the server logs it; the sender comes back and its key reaches the
  reader; both accounts' phones, signed in before either key existed, join on
  opening, say the key is missing for the history, open what follows, and open
  the history once the recovery code brings the key.
- b. a phone whose session predates its account key (no lock of any kind)
  joins on opening, opens what follows, keeps the missing-key line for the
  history, and is logged as stuck.
- c. two devices of one account open the chat at once: both join, one commit
  each, and opening again makes none.

## Verified

- `test/chat/e2ee/mls-delivery.test.ts`: "counts an epoch its author sealed
  messages in as held" failed before the change and passes after. "seals a key it
  held before its account key came to its own account" runs in CI's MLS job only
  (it needs the native binding, skipped on this machine).
- `test/chat/e2ee/sealed-late-device.test.ts`: the "noKey" row state failed
  before and passes after.

## Not verified

- Not run on an Android phone, nor in a browser.
- The QR hand-over into an already signed-in phone was not exercised; it needs a
  sign-out on the phone first.

## If it happens again

Collect, read-only: `MlsDevice` rows of both accounts, `ChatAccountKey` and
`ChatAccountKeyLock` of the reader, `ChatHistoryKey` rows of the conversation,
and the `e2eeEpoch` / `e2eeDevice` / `createdAt` of its sealed rows.

The dashboard's log names stuck devices too: search it for `sealed messages
stuck on a device`, which gives the account, conversation and device, and
whether the device holds the chat key.
