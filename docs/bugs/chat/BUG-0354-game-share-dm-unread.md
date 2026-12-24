# BUG-0354: A shared game server arrived without any alert

- Area: Chat, Game servers
- Status: Fixed, watching
- Reported: 2026-12-08, by the owner
- Where: `dashboard/apps/web/src/lib/chat/game-server-card-post.ts`, `dashboard/apps/web/src/lib/chat/game-server-card.ts`, `dashboard/apps/web/src/app/(app)/chat/message-list.tsx`

## What happened

Letting somebody onto a game server put its card in the direct conversation
with them, but they were never told: no unread count, the conversation did not
move up the list, and there was no toast or sound like any other direct message.

## Cause

`announceGameServerAccess` (called from `install-sharing.ts` when access is
granted) wrote the card as a `kind: "system"` row. System rows are lines
Polaris writes about a conversation, so they are never counted unread and never
alert. It also raised a separate bell notification, so the one alert the person
did get was not the one a direct message gives.

## What was changed

- The card is now an ordinary message from the person who shared the server,
  sent through `messages.send`, so it counts as unread and alerts exactly like
  any direct message, and the same block and "who can message me" checks apply.
- Its body is a link whose words are in the reader's language ("You can play on
  lbr now"), so the conversation list, toasts and previews read a sentence; the
  chat draws the server card in the sender's row from it
  (`gameServerAccessMark`, `GameServerAccessCard`). It cannot be edited, like
  the player invite.
- The bell notification is gone. Sharing with yourself sends nothing, and a
  refused or failed send is logged and never fails the grant.
- Older cards written as system rows are still drawn as before.

## Verified

- `test/chat/game-server-access-announce.test.ts`: the message comes from the
  sharer in the direct conversation, in English and Spanish, with no bell
  notification; nothing is sent for yourself or for an app that is not a game
  server; a refused send does not fail.
- `test/chat/games/game-server-card.test.ts`: the new body round-trips the
  server id, reads as its words as plain text, the older bare mark still reads,
  and a bad id is refused.
- `install-sharing`, `forwarding` and `game-player-invite` tests still pass;
  `tsc --noEmit` reports nothing in the changed files.

## Not verified

- Not exercised in a browser: the card in the sender's row and the live toast
  and sound were not seen.

## If it happens again

Note whether the card arrived at all, whether it showed as from the person who
shared or as a line from Polaris, and whether the recipient had blocked them or
limited who can message them.
