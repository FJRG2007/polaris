# BUG-0103: messages sealed before the recipient had a key arrived empty

Reported 2026-11-29 (owner): Demo saw empty bubbles for what Javier sent before Demo's key existed; after a reload only later messages showed.

## Cause

Each epoch's history key is sealed to the members that have an account key at the time. Demo had none, so nothing could ever open those messages for Demo: no device re-sealed an ordinary epoch's key later (only the migrated history had a gap fill, `legacy-key-gaps`). The page also cached "did not open" for the rest of its life.

## Fix (WhatsApp/Signal retry receipts)

What WhatsApp and Signal do, and what this follows:

- WhatsApp draws "Waiting for this message. This may take a while." in place of a message the device could not open yet, named for exactly this case: the sender or the reader set up the app again (https://whatsapp.com/faq/general/26000015).
- A device that cannot decrypt asks for the message again instead of acknowledging it: Signal-Desktop answers with libsignal's `DecryptionErrorMessage` and a resend request, at most 5 tries (`ts/util/handleRetry.ts`, https://github.com/signalapp/Signal-Desktop); WhatsApp Web sends a retry receipt the sender's device answers by encrypting again (mirrored by the unofficial whatsapp-rust `src/retry.rs`, https://docs.rs/crate/whatsapp-rust/latest/source/src/retry.rs - indicative only).
- The delivered (second) tick is only for a message the device decrypted: the device ack "highlights that the recipient has received and successfully decrypted the message" (Gegenhuber et al., "Careless Whisper", arXiv:2411.11194, section II, https://arxiv.org/abs/2411.11194).

Here:

- `readSealed` marks a row `waiting` when its signature checks out but no key for its epoch reached the account; the page draws "Waiting for this message" and does not cache it as failed.
- The waiting device sends `request-history-keys`; the server tells the conversation's people with a live `keys` frame.
- Their devices run `shareEpochKeys` (also on every send, throttled 30 s): `history-key-gaps` lists, for recent epochs the holder has, members with an account key and no envelope who were already members when the epoch's messages were sent; each is sealed to only when the key log vouches for the key.
- `put-history-keys` that wrote a new envelope sends the recipient a `keys` frame; the page reopens what was waiting.

- The second tick waits too: the stream, the page read and loading Polaris stop the delivered mark just before the first sealed message past it, and the device that opened messages says which (`/api/chat/delivered` with `opened`, `markDecrypted`); the mark stops at the first one still waiting.

Nobody gets a key to messages sent before they joined: the member row's `createdAt` must predate the epoch's newest sealed message.

## Not verified

PostgreSQL (`epochKeyGaps`, the delivered statement), two real browsers, the live frame end to end. The device-level test that seals a key over (`shareEpochKeys`) runs only where the core-rs Node binding is built (CI's MLS job).
