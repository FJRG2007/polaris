# BUG-0102: sealed chat needed "Set up key", and read ticks counted unread messages

Reported 2026-11-29 (owner, DM between two accounts in the pilot).

## What was seen

- The safety number said "Your account has no encryption key yet ... Set one up" with a "Set up key" button. Until it was pressed nothing could be sealed to that account.
- "Demo has seen it" showed while Demo saw only an empty bubble.

## Cause

- The account key was created at sign-in or from that button only; opening chat did not create it, so the device opened without the account's HPKE pair and could not open any history key.
- The read mark is a time: marking the newest message read marked every earlier one, including those that did not open.

## Fix

- `accountHpkeFor` (`lib/chat/e2ee/sealed-chat.ts`) creates the key silently (`setUpAccountKey`, no passphrase: it is kept behind the device lock as before) when the account has none, and `prepareSealedDevice` opens the device as soon as chat is shown, so key and key packages exist before anybody sends. An account whose key lives on another browser still brings it over by sign-in, QR or recovery - nothing new is created over it.
- The safety screen sets the key up itself and shows a one-line note meanwhile; the button is gone. The peer-without-key case is a calm one-line note.
- `readableUpTo` (`app/(app)/chat/sealed-receipts.ts`): the read mark stops before the first sealed message still waiting for its key, as WhatsApp/Signal send a read receipt only for a decrypted message.

## Tests

`test/chat/e2ee/sealed-late-device.test.ts`.

## Not verified

Two real browsers. The delivered (second) tick is still sent when a message arrives on the device, before it is opened.
