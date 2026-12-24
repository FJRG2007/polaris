# BUG-0126: sealed messages drawn as empty rows while they were being opened

Found 2026-11-29 by the two-browser chat test (`.github/workflows/chat-e2ee-e2e.yml`, run 46294656258, scenario 2): a device signing in for the first time saw three message rows with no words in them - the first with only the sender's name and time, the other two blank.

## What happened

A sealed row arrives with an empty body; the device opens it and draws the words. BUG-0103 gave a row waiting for its epoch's key the "Waiting for this message" line, but only once the open had been tried and answered "waiting" (`sealedWaiting`). Until that answer - the whole first round trip on a new device, which also makes its keys - and for a row that was tried and did not open, the list drew the empty body: empty bubbles, the exact thing BUG-0103 set out to remove.

## Fix

- `sealedRowShell` (`app/(app)/chat/sealed-receipts.ts`) decides what a sealed row with no content draws: "Waiting for this message" while it is still being opened or waits for its key, and "This message could not be opened on this device." once it was tried and did not open, or where sealed chat is not open on the page at all. A row that opened is drawn as itself, even with an empty body (only files or a poll).
- `withOpened` (`opened-sealed.ts`) marks a row that did not open (`sealedUnopened`), so the list draws it again instead of keeping the waiting line.
- New string `chat.messageList.sealedUnopened` (en-US, es-ES).

## Regression test

`test/chat/e2ee/sealed-late-device.test.ts`, "a sealed row with no words is never an empty bubble (BUG-0126)"; the browser check is scenario 2 of `test/e2e/chat-e2ee/sealed-chat.e2e.ts`.
