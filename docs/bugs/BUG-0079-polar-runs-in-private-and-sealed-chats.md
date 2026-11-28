---
id: BUG-0079
title: Polar and app commands still run in a chat with advanced privacy or end-to-end encryption, and an approval shows as an edit
status: fixed-watching
area: chat
location: dashboard/apps/web/src/lib/chat/apps-off.ts
related:
  - dashboard/apps/web/src/lib/chat/messages.ts
  - dashboard/apps/web/src/lib/chat/app-commands.ts
  - dashboard/apps/web/src/lib/chat/polar-mention.ts
  - dashboard/apps/web/src/lib/chat/polar-calls.ts
  - dashboard/apps/web/src/lib/chat/component-actions.ts
  - dashboard/apps/web/src/lib/chat/e2ee/sealed-polar.ts
  - dashboard/apps/web/src/lib/mcp/tools/chat.ts
  - dashboard/apps/web/src/app/(app)/chat/composer.tsx
  - dashboard/apps/web/src/app/(app)/chat/channel-view.tsx
  - docs/vulnerabilities/VULN-0053-polar-reads-private-and-sealed-chats.md
reported: 2026-11-28
fixed: 2026-11-28
fix_commit:
---

## What was seen

In a chat with advanced chat privacy on ("No Polar or app commands over this
chat") and in an end-to-end encrypted chat, `/polar` and `@Polar` were still
answered. The change Polar offered for approval showed "Edit history", with raw
`conversationId:` and `body:` lines, and one offer in the chain targeted a
different conversation from the one it was asked in.

## Cause

1. Advanced chat privacy only cut the history Polar read: the question itself
   was still answered, and `/polar`, `/task` and the send path never checked
   the switch.
2. In a sealed chat Polar could be added as an MLS member; its server-run
   device opened the question and the history and handed them to the model
   (the earlier "Server-run members" design).
3. After Approve, Polar's next answer was written over the offer through an
   edit (`editedAt` plus a `ChatMessageEdit` row), so a chain of offers read as
   edit history. The fields were printed as the tool's raw input keys.
4. The system prompt never named the current conversation, so the model picked
   one itself for `chat_send`; nothing tied the target to the room it was asked
   in (the asker's own post permission still applied).

## Fix

- One check, `appsOffIn` / `requireAppsOn` in `lib/chat/apps-off.ts`: sealed
  (`conversationSealed`) or advanced chat privacy on. Used by the send
  (`messages.send` refuses a message that asks an app), `runAppCommand`,
  `answerPolarMention`, Approve and Try again, and the MCP `chat_messages` /
  `chat_send` tools.
- Polar never opens a sealed question; it can no longer be added to a sealed
  chat (removing it still works).
- The composer hides `/polar`, `/task` and `@Polar` there and refuses such a
  message with the reason, from the same rule.
- Approve closes the offer with "Approved." (not an edit) and Polar's follow-up
  is a new message. Rewrites by Polar are never edits. Fields are labelled
  (Conversation, Message, In reply to), the conversation by name with "this
  conversation" or "another conversation".
- The prompt names the current conversation. A `chat_send` from a mention to
  another conversation is refused unless the asker can post there and apps are
  on there.

## Not verified

Whether the two earlier approved offers really sent ("hola" to conversation
01a00393) was read from the code only, not checked against the database.
