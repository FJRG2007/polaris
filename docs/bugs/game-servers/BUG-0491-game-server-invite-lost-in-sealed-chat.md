# BUG-0491: A game server invite never arrives in an end-to-end encrypted direct message

- Area: Game servers, Chat
- Status: Open
- Reported: 2026-12-27, found while reading the code for the party game invites (#1955), not reproduced
- Where: `dashboard/apps/web/src/lib/chat/private-invitation.ts`, game server access announcement (`sendGamePlayerInvite`, `announceGameServerAccess`)

## What happens

Granting someone access to a game server sends them an invite card in a direct
message. When that direct message is sealed (end-to-end encrypted, the default
for every chat), no card arrives and nobody is told.

## Cause (read in code)

The invite is sent as plain text through `messages.send`, which refuses sealed
conversations. `sendGamePlayerInvite` returns null and `announceGameServerAccess`
only logs the error.

## Fix (planned)

Seal the card in the inviter's browser, the way the party game invites do in
#1955, and say on screen when an invite could not be delivered.
