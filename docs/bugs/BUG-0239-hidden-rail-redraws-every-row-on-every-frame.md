# BUG-0239: The conversation list redrew every row on every frame, hidden or not

- Area: Chat, performance (Android app)
- Status: Fixed, watching
- Reported: 2026-12-01 (owner: the Android app is slow in general, chat especially)
- Location: dashboard/apps/web/src/app/(app)/chat/chat-sidebar.tsx,
  dashboard/apps/web/src/lib/chat/conversation-list.ts

## Seen

The Android app is slow, Chat most of all. On a phone the conversation list stays
mounted behind the open conversation (the shell hides it with a class).

## Cause (measured)

Three things, each enough on its own to redraw the whole list on every stream
frame that touched it:

- Every read of the conversations (`ConversationList.receive`) answered new
  objects for every row, so nothing could tell an unchanged row from a changed
  one.
- No row was memoized.
- Each row read the chat state itself (`Row`, `DetailedLine`, `DirectFace`,
  `RowMenu`), so even a memoized row would redraw on any change to it.

## Changed

- `keptRows` keeps every row whose content did not change as the object already
  drawn.
- The direct-message rows are a memoized `DirectRow`, handed what they read from
  the chat state (`RowChat`, from `useRowChat`) instead of reading it; the
  channel rows of a space take the same `RowChat` from their list.

## Measured

`dashboard/apps/web/test/chat/chat-sidebar-render-count.test.tsx`: 60
conversations, ten frames where one conversation changes, counted as row draws
(three presence reads per row):

| | presence reads for 10 frames | rows drawn |
|-|-|-|
| Before | 1800 | every row, every frame |
| After | 30 | only the changed row |

## Tests

- `test/chat/chat-sidebar-render-count.test.tsx`
- `test/chat/conversation-list-kept-rows.test.ts`

## Not verified

On a real phone. The channel rows of a space are lighter now but not memoized
(their drag handlers are made per render).
