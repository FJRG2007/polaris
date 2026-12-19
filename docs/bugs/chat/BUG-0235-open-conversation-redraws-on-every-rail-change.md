# BUG-0235: Every change to the conversation list redrew every name in the open conversation

- Area: Chat, performance (Android app)
- Status: Fixed, watching
- Reported: 2026-12-01 (owner: the Android app is slow in general, chat especially)
- Location: dashboard/apps/web/src/app/(app)/chat/message-list.tsx,
  dashboard/apps/web/src/app/(app)/chat/member-menu.tsx,
  dashboard/apps/web/src/app/(app)/chat/remove-friend.tsx,
  dashboard/apps/web/src/app/(app)/chat/chat-context.tsx

## Seen

The Android app (a shell around the instance's web page) is slow, and Chat most
of all, on a mid-range phone.

## Cause (measured)

The lines of a conversation are memoized, but parts inside each line read the
whole chat state through `useChat()`: the name and the face (`Writer`), the menu
under them (`MemberMenu` and its `useRemoveFriend`), and the cards under a message
(`ReferenceCards`). A context consumer redraws whenever the context value
changes, memo or not, and the value changes on nearly every stream frame: a
message in any conversation moves the rail, a read changes a count. So each of
those frames redrew four to five components per line of the open conversation,
up to `MAX_WINDOW` (200) lines, while nothing they draw had changed.

Separately, every full read of the chat lists (`refresh()`: after each change
somebody makes, on every return to the app, on going back online) handed the
provider new spaces, headings, blocked and friends - equal, but new - which
redrew every reader of the chat state, the hidden rail included.

## Changed

- `MessageList` reads the chat state once and hands each line what it needs: the
  conversation as a name's menu reads it (`stableRooms`, which keeps each room's
  object while its kind, space, owner and moderation hold) and the people the
  menu reads (`MemberMenuPeople`, memoized). `Writer` and `ReferenceCards` no
  longer read the chat state.
- `MemberMenu` takes an optional `people`; without it, it reads the chat state as
  before, so the members panel, the profile card and the rail are unchanged. Its
  `channel` prop is now the `MemberRoom` it always used.
- `useRemoveFriend` takes `refresh` from its caller instead of reading the chat
  state.
- `ChatProvider` keeps the previous spaces, headings, blocked and friends when a
  read returns the same ones (`kept-identity.ts`).

## Measured

`dashboard/apps/web/test/chat/message-list-rail-change.test.tsx`: a 200-line
conversation (half of it somebody else's lines), ten changes to the rail from
another conversation, in jsdom on the development machine (no CPU throttling):

| | chat-state reads | lines redrawn | time for 10 changes |
|-|-|-|-|
| Before | 9010 | 0 | 815-817 ms |
| After | 10 | 0 | 53-72 ms |

Roughly 80 ms of redraw per incoming frame before, about 6 ms after, on a desktop
CPU; a mid-range phone is several times slower.

## Tests

- `test/chat/message-list-rail-change.test.tsx`: the list reads the chat state
  once per change and no line of it does.
- `test/chat/message-list-render-count.test.tsx`: its mock now returns one value
  for every render, as the provider's memoized value does.
- `test/chat/kept-identity.test.ts`: equal lists and sets keep their identity,
  changed ones do not.

## Not verified

On a real phone. No CPU-throttled browser trace was taken: the production build
does not fit in this machine's memory (it needs 10 GB, as in CI) and there is no
database to sign in against.
