# BUG-0290: A signed-in phone could get the chat key only from a recovery code

- Area: Chat (end-to-end encryption)
- Status: Fixed, not yet run on a phone
- Reported: 2026-12-03 (owner, Android app)
- Related: BUG-0232 (the missing-key line this replaces), BUG-0257 (password sign-in keeps the key)

## Seen

In the Android app, in an encrypted direct chat, every earlier message read
"Your chat key is not on this device, so this message cannot open here yet."
Above the composer a line said the chat key was missing, to enter the recovery
code or sign in again by QR, with "Not now" and "Enter recovery code". Three
complaints:

1. On the phone the line's text was squeezed into a column one or two words
   wide, about fifteen lines tall, beside the two buttons.
2. "Enter recovery code" left the chat for Account > Security.
3. The line also showed in conversations that are not end-to-end encrypted.

## Cause

### Why the phone never got the key

The account key reaches a device by exactly four paths, all in
`lib/chat/e2ee/account-key-client.ts`: a password sign-in opens the password
lock (`settleAfterPassword`), a passkey sign-in opens the passkey lock
(`settleAfterPasskey`), a QR sign-in approved from a device that holds the key
carries it (`sealForScannedCode` / `acceptKeyDelivery`), or the recovery code
(`recovery-kit-client.ts`). Three of the four run only at the moment of a
sign-in. Two facts make them all miss a phone that is already signed in:

1. **The key made by opening chat has no lock.** An account whose first key is
   made when a browser opens chat (`setUpAccountKey`, BUG-0102) keeps it behind
   that browser's device lock only; its doc says "the password lock is sealed
   from this copy at the next password sign-in". A computer that stays signed
   in never has a next password sign-in, so the account has no password lock,
   no passkey lock, and the key exists on that one browser. A password sign-in
   on the phone then finds nothing to open and nothing it can seal
   (`reachableKey` answers null without the key), which is why #1327 / BUG-0257
   could not help: they keep a key a password sign-in released, and there was
   none to release.
2. **A device already signed in is never asked again.** The phone's session
   predates the key, or was made by a link, a code or a connection, none of
   which runs an unlock. Once signed in, nothing on any screen offered to open
   the key with the password or a passkey; the only offer was the recovery code,
   behind a link to Account > Security.

Nothing passes the key from one signed-in device to another on its own, and
that is deliberate: the server relays everything between devices, so a
transfer with no check on both screens would let the server take the key. The
QR hand-over exists because the QR carries a commitment the server cannot
forge (`packages/chat-crypto/src/qr-approval.ts`); Signal and WhatsApp link
devices by QR, Element by a check on both screens, for the same reason.

### Why it showed in plain conversations

The line was rendered under `sealedChatActive()` (`channel-view.tsx`), which is
true for every conversation of an account with sealed chat switched on, and it
decided on `kitStatus()`, which is about the account and this browser. Neither
looks at the conversation, so a device without the key showed it in every
conversation, plain ones included.

### Why it was a column

The bar is a wrapping flex row whose text had `flex-1`, a basis of 0. A
zero-basis item never forces a wrap, so the buttons stayed on the text's row
and the text shrank to what was left. The same class list was on every sibling
line above the composer: the safety-number and group key change lines, the key
log alarm (`key-change-bar.tsx`) and the disappearing-messages proposal
(`vanish-controls.tsx`).

## Changed

- `account-key-client.ts`: `unlockWithPassword` opens the key on a signed-in
  browser through the same OPAQUE unlock a sign-in runs (`unlock-start` /
  `unlock-finish`, throttled per account on the server; the password never
  leaves the tab). `unlockWithPasskey` asks a passkey that holds a lock for its
  PRF output and opens that lock, with no server round trip for the assertion
  (the output is the proof, as with the vault). `lockWithPassword` seals a
  password lock for the key this browser holds, so the account's other devices
  can open it with the password.
- `recovery-kit-client.ts`: `kitStatus` also says which locks exist
  (`locks.password`, `locks.passkey` at the current version, `locks.adopted`).
- `sealed-chat.ts`: `sealedWaitingIn(channelId)` / `onSealedWaiting` - whether
  this conversation has sealed rows waiting for a key on this page.
- `chat-key-notice.tsx` (replaces `recovery-kit-notice.tsx`), shown only when
  the conversation is sealed:
  - On a device without the key, only while this conversation has messages
    waiting: "Earlier messages are locked on this device." with Unlock, which
    opens a dialog in place - a passkey, the password, or the recovery code,
    whichever the account has. With none of them, the dialog says what to do:
    confirm the password on a device where the messages open, then unlock here,
    or sign in again by QR from that device.
  - On the device holding the key, when the account has no password lock: one
    line asking to confirm the password so other devices can open encrypted
    chats; the dialog seals the lock.
  - Otherwise, once, the recovery kit, as before.
- Every line above the composer gives its text a real basis
  (`flex-[1_1_16rem]` / `18rem`) and right-aligns its buttons, so on a phone
  the buttons drop to a row of their own under full-width text.
- The new-device alert no longer sends a device without the key to the recovery
  code: it says earlier messages stay locked until unlocked in a chat on that
  device, and lands on the sessions page.

## Verified

- `test/chat/e2ee/chat-key-notice.test.tsx`: not shown in a plain conversation
  or a sealed one with nothing waiting; unlock with the recovery code and the
  password in a dialog with no link to Account > Security; wrong password said;
  the no-lock sentence; the holder's password ask seals the lock.
- `test/chat/e2ee/sealed-stuck.test.ts`: `sealedWaitingIn` answers per
  conversation and clears when the row opens.
- `test/chat/e2ee/recovery-kit-client.test.ts`: the locks in `kitStatus`.
- `test/e2e/chat-e2ee/late-device.e2e.ts`: the phones now restore with the
  recovery code from the conversation's Unlock dialog and must stay in the chat
  (CI workflow `chat-e2ee-e2e.yml`; needs Docker, not run locally).
- Rendered headless at 360 and 768 px: the line went from 289 px tall at
  360 px to 71 px, 45 px at 768 px.

## Not verified

- On the owner's phone. The Android app shows the instance's own page, so no
  new APK is needed; whether its WebView offers passkeys is untested, and the
  passkey button only appears where the browser has WebAuthn.
- The live account's locks were not read. If the account has no password lock,
  the phone's dialog says to confirm the password on the computer first: that
  computer shows the line asking for it the next time a sealed chat is open
  there.

## If it comes back

Collect, for the account: `ChatAccountKey.akVersion`, whether a password lock
row and passkey lock rows exist and at which version, whether a recovery-code
envelope exists, and the phone's device id and `holdsAccountKey` from the
stuck-device log line (`polaris: sealed messages stuck on a device`).
