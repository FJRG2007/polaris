# BUG-0094: A one-to-one chat's safety number is never worked out, and Try again changes nothing

- Area: Chat
- Status: Fixed, watching
- File: dashboard/apps/web/src/lib/chat/e2ee/account-key-client.ts (`pairSafetyNumber`, `setUpAccountKey`), dashboard/apps/web/src/lib/chat/e2ee/key-log-handler.ts, dashboard/apps/web/src/app/(app)/chat/safety-number.tsx, dashboard/apps/web/src/app/(app)/chat/conversation-info.tsx
- Date: 2026-11-29

## What happened

A one-to-one conversation's info > Safety number always said "The safety
number could not be worked out." Try again asked the same question and showed
the same sentence.

## Cause

Several different situations all ended as the one "unavailable" answer:

1. The reader's own account had no published account key (it is made at a
   sign-in, so an account signed in since before sealed chat has none).
   `pairSafetyNumber` returned "unavailable" for it, and no retry can ever end
   that.
2. `/api/e2ee/key-log` answered 404 unless the rollout was `on` or `pilot`
   (`chatE2eeAccounts()`), while chat and `/api/e2ee/mls` are served while
   `held` too. In a held rollout every number failed.
3. A 404 (switched off), 426 (app too old), 429 (rate limit) and a server
   error were not told apart.
4. The row was shown in every one-to-one while sealed chat was served
   (`sealedChatActive()`), including a pilot chat that still sends in the
   clear, against "Only where it is true" in docs/chat-e2ee-mls.md.

## Fix

- No own key is its own state ("own-no-key") with a Set up key button
  (`setUpAccountKey`: the first key, made and kept on this device as a
  sign-in makes it; the password lock is sealed from it at the next password
  sign-in).
- The key log is served whenever sealed chat is (`sealedChatServed()`).
- "unavailable" carries a reason from the route's status: off, update-app,
  busy, failed, each with its own sentence and Try again.
- The Safety number row appears only in a conversation that is sealed
  (`useConversationSealed`).

## Test

- `test/chat/e2ee/account-key-client.test.ts`, "the safety number": no own
  key, set up, then ready; the peer's missing key; each route status mapped to
  its reason.
- `test/chat/e2ee/key-log.test.ts`: the route answers in pilot and held, 404
  only while off.

Both fail on the code before the fix.
