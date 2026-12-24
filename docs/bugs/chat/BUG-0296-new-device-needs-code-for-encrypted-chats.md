# BUG-0296: A new device needed a password, passkey, QR or recovery code to read encrypted chats

- Area: Chat (end-to-end encryption), sealed Drive, call keys
- Status: Fixed, not yet run on a phone
- Reported: 2026-12-03 (owner, Android app)
- Related: BUG-0232 (late devices join on opening), BUG-0295 (unlock in the chat)

## Seen

A phone signed in to the account showed every earlier message of an encrypted
chat as locked until the person typed the password into the unlock dialog,
used a passkey, scanned a QR from another device or entered the recovery code.
The owner's decision: it has to work like Discord - a device you are signed in
on reads your chats, with nothing to type - while letting an account that
wants Signal's guarantee opt into approving each device.

## Cause

Each browser was already its own MLS device and joined the account's groups on
opening (BUG-0232). What it lacked was the account key, which every history key
is sealed to, and the only ways for it to arrive were the four in
`account-key-client.ts`, three of them tied to the moment of signing in and the
fourth a code the person keeps on paper. A device whose sign-in did not carry
the key (an old session, a sign-in whose key step failed, a passkey without a
lock) had no automatic path at all, though another device of the same account
holding the key was often open at the same time.

## Fix

A browser without the key asks the account's other devices for it, and one that
holds it answers through the server, which relays only an X-Wing public key one
way and the account key sealed to it the other (docs/chat-e2ee-mls.md, "New
devices of an account"). The transfer is the QR hand-over's, so the new device
keeps the key only once it is the account's published and logged key.

- Convenient (default): answered on its own; the device that answered says
  "New device added" with Remove, and every device gets a notification. Remove
  ends that session, retires its MLS device and asks for a key rotation.
- Strict (Account > Security, "End-to-end encryption: device trust"): a person
  approves on a device holding the key after comparing the 12-digit code both
  screens show. Switching back to convenient asks for confirmation. The mode is
  signed with the account key, so the server cannot downgrade it.

Signing out or ending a session elsewhere retires its device in every group.
Migration `20290204000000_e2ee_device_handover` is additive; no row means
convenient.

## Tests

- `dashboard/packages/chat-crypto/test/device-handover.test.ts`: same offer from
  the same seed, hand-over from the relayed key alone, the same code for the
  same key and another for a swapped one, signed trust statements, and strict
  believed from anywhere but convenient only from a verified newer revision.
- `dashboard/apps/web/test/chat/e2ee/device-handover.test.ts`: the server takes
  the first answer only, refuses a strict answer without the right code, moves
  the mode only on a newer signed revision, and Remove ends the asking session.
- `dashboard/apps/web/test/e2e/chat-e2ee/device-trust.e2e.ts` (CI's chat E2EE
  two-browser job): a desktop browser and an Android-emulated Chrome (Pixel 7
  agent and viewport) of one account, in both modes.

The Android app's webview was checked for anything that would switch this off:
JavaScript, DOM storage and IndexedDB are on, storage sits in a per-server
profile kept until the server is removed, and WebCrypto and WebAssembly are the
webview's own. Nothing needed changing there.

## Not verified

Not run on the owner's phone or in the Android app itself.
