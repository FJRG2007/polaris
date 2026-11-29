# BUG-0103: messages sealed before the recipient had a key arrived empty

Reported 2026-11-29 (owner): Demo saw empty bubbles for what Javier sent before Demo's key existed; after a reload only later messages showed.

## Cause

Each epoch's history key is sealed to the members that have an account key at the time. Demo had none, so nothing could ever open those messages for Demo: no device re-sealed an ordinary epoch's key later (only the migrated history had a gap fill, `legacy-key-gaps`). The page also cached "did not open" for the rest of its life.

## Fix (WhatsApp/Signal retry receipts)

WhatsApp shows "Waiting for this message" and its client sends a retry receipt so the sender's device re-encrypts for the new device; Signal resends on a decryption error. The exact source pages were not re-read in this run (no web research was done here); the behaviour is the one the owner described. Here:

- `readSealed` marks a row `waiting` when its signature checks out but no key for its epoch reached the account; the page draws "Waiting for this message" and does not cache it as failed.
- The waiting device sends `request-history-keys`; the server tells the conversation's people with a live `keys` frame.
- Their devices run `shareEpochKeys` (also on every send, throttled 30 s): `history-key-gaps` lists, for recent epochs the holder has, members with an account key and no envelope who were already members when the epoch's messages were sent; each is sealed to only when the key log vouches for the key.
- `put-history-keys` that wrote a new envelope sends the recipient a `keys` frame; the page reopens what was waiting.

Nobody gets a key to messages sent before they joined: the member row's `createdAt` must predate the epoch's newest sealed message.

## Not verified

PostgreSQL (`epochKeyGaps`), two real browsers, the live frame end to end.
