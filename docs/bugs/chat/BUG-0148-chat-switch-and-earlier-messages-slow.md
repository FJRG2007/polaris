# BUG-0148: Switching conversations and "Loading earlier messages" were slow in Chat

- Area: Chat
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: "in Chat I click to view another chat and it took a while to respond"; the slow part is "Loading earlier messages")

## Seen

Clicking another conversation in the rail took a moment before anything
changed, and scrolling up showed "Loading earlier messages" for far longer
than a page should take.

## Cause

- Every page of a conversation - the newest one on opening it, the one above
  on scrolling up, and the catch-up after a frame - was a server action. A
  tab runs its server actions one at a time, so each of those waited behind
  whatever else the screen had sent: the typing signal, the rail's reread of
  the conversations on every frame, a reaction, a read mark. On a busy
  conversation that queue is what "Loading earlier messages" was showing.
- On the server, a page was more than a dozen round trips to the database one after
  another: the age gate, the chat lock, the delivery mark (written again for
  every older page, under a row lock), the history floor and the cursor, and
  then a dozen lookups in `decorateMessages` that only need the rows.
- A conversation opened again always started from the skeleton: the screen
  reset to nothing on every switch and then read its kept copy back from the
  local database, a frame or more later.
- The pressed row was only marked once the router had the new address, and
  nothing was read ahead when the pointer rested on a row.

The indexes the query uses were already there
(`ChatMessage(channelId, parentId, createdAt)`, `ChatAttachment(messageId)`,
`ChatReaction(messageId)`), so no migration was needed.

## Changed

- `dashboard/apps/web/src/app/api/chat/channels/[channelId]/history/route.ts`:
  the pages as a route (`?before=`, `?after=`), with the same checks and
  answers as the actions; the unlock proof travels in a header.
- `dashboard/apps/web/src/app/(app)/chat/message-reads.ts`: the client side of
  it, canceled when the reader leaves the conversation.
- `dashboard/apps/web/src/lib/chat/messages.ts`: the checks and the lookups
  that need only the rows are asked together; an older page no longer writes
  the delivery mark.
- `dashboard/apps/web/src/lib/chat/offline/chat-cache.ts`: a bounded in-memory
  copy (40 conversations) of each conversation's newest window, read
  synchronously, so a switch draws the messages on its first frame and the
  newest page is fetched behind them. Never a conversation behind the chat
  lock; sealed rows are kept as the server sends them (no plaintext), and
  what they open to stays in the sealed chat's own in-memory copy.
- `dashboard/apps/web/src/app/(app)/chat/rail-intent.ts`, `chat-sidebar.tsx`:
  the pressed row is marked at once, and a row the pointer rests on (or that
  is focused or touched) has its newest page read ahead into that memory.

## Verify

`test/chat/conversation-switch-instant.test.tsx`,
`test/chat/chat-history-route.test.ts`, `test/chat/rail-intent.test.tsx` and
the delivery case in `test/chat/paging.test.ts`.
