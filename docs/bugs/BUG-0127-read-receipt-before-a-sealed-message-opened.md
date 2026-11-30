# BUG-0127: "Read" shown for a sealed message the recipient had not opened

Found 2026-11-29 by the two-browser chat test (`.github/workflows/chat-e2ee-e2e.yml`, run 46294656258, scenario 3): Javier's message showed "Read" while Iris's screen could not show its words yet. Security finding: VULN-0060.

## What happened

Read marks are times: marking a message read says every earlier one was seen. In a sealed conversation the mark stops before a message this device has not shown (BUG-0102), but the check was `sealedWaiting` - true only once an open had been tried and answered "waiting for the key". A row not opened yet (the first round trip after the conversation is opened, on a new device also the key setup) or one that did not open at all counted as read, so the mark went past it the moment the conversation was shown, and the sender saw "Read".

## Fix

- `sealedUnreadHere` (`lib/chat/e2ee/sealed-chat.ts`): a sealed version is unread on this device unless it opened to its content - waiting, not tried yet, and did not open all count.
- `readableUpTo` takes a row predicate; `unreadSealed` holds the mark before another person's sealed row that is unread here, never before the reader's own (`channel-view.tsx`).

## Regression test

`test/chat/e2ee/sealed-late-device.test.ts`, "read marks stop at any sealed message not shown here (BUG-0127)"; the browser check is scenario 3 of `test/e2e/chat-e2ee/sealed-chat.e2e.ts`.
