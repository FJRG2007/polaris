# BUG-0128: messages "Not sent" right after turning encryption on in a chat

Found 2026-11-29 by the two-browser chat test (`.github/workflows/chat-e2ee-e2e.yml`, run 46294656258, scenario 5): Javier chose a group for the encryption test from its details and wrote two messages; both ended as "Not sent", and Demo never received them.

## What happened

A page keeps the server's answer to "does this conversation seal its messages?" for a minute (`sealingIn`, `SEALING_TTL_MS`). Javier's page had been told "plain" when it opened the group, a few seconds before the switch. A chat chosen for the test is sealed from that moment (`conversationSealed`), so the server refused both plain sends with "This conversation is end-to-end encrypted now. Reload the page to keep writing in it." The same happens to every other member whose page asked within the minute before somebody sealed the conversation.

## Fix

- `sendAction` says a sealed-only refusal apart (`sealedOnly`, through `isSealedOnlyRefusal` in `lib/chat/messages.ts`).
- On that answer a page with sealed chat open forgets the kept answer (`forgetSealing`) and sends the same message again, sealed, once (`deliver` and `sendNow` in `app/(app)/chat/outbox.ts`). A page without sealed chat keeps the refusal; nothing is ever sent in the clear in its place.
- The pilot switch forgets the kept answer as soon as the server confirms (`sealed-pilot-row.tsx`).

## Regression test

`test/chat/e2ee/sealed-switch-send.test.ts`; the browser check is scenario 5 of `test/e2e/chat-e2ee/sealed-chat.e2e.ts`.
