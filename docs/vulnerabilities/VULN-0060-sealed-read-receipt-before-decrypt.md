---
id: VULN-0060
title: A sealed chat showed "Read" for a message the recipient's device had not decrypted
status: fixed
severity: low
cwe: CWE-451
stride: Repudiation
location: dashboard/apps/web/src/app/(app)/chat/sealed-receipts.ts
component: chat-e2ee
reachability: AUTHENTICATED
exploitability: EASY
confidence: 95
discovered: 2026-11-29
last_seen: 2026-11-29
fixed: 2026-11-29
fix_commit:
---

## Summary
In an end-to-end encrypted conversation the sender's tick said "Read" for a
message the recipient's device had not decrypted and shown. A sender relies on
that tick as evidence the other person saw the words; in a sealed chat it must
only follow a successful decrypt, as in WhatsApp and Signal. Reproduced by the
two-browser test (BUG-0127, run 46294656258, scenario 3).

## Root cause / data flow
Read marks are times, so marking the newest message read marks every earlier
one. `catchUpMark` (`app/(app)/chat/channel-view.tsx`) stopped the mark only
before a sealed row that `sealedWaiting` reported - one whose open had already
answered "waiting for the key". A row not opened yet, or one that did not open,
passed, so the mark (`/api/chat/channels/{id}/read`) went past it as soon as the
conversation was on screen.

## Impact
Integrity of a trust signal, not confidentiality: no plaintext leaks. The sender
is told a message was read when it was not, and can act on that (assume a
warning was seen, a deadline acknowledged). No attacker control is needed; it
happened on every new device and on every conversation opened before its rows
decrypted.

## Fix
`sealedUnreadHere` (`lib/chat/e2ee/sealed-chat.ts`) treats a sealed version as
unread unless it opened to its content; `unreadSealed` (`sealed-receipts.ts`)
holds the mark before any other person's such row. The delivered tick already
waited for a decrypt (`sealed-delivered.ts`).

## Test
`test/chat/e2ee/sealed-late-device.test.ts`, "read marks stop at any sealed
message not shown here (BUG-0127)"; `test/e2e/chat-e2ee/sealed-chat.e2e.ts`
scenario 3.
