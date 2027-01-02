# BUG-0561: Arcade match chats show up in direct messages and stay there

- Area: Chat, Arcade
- Status: fixed
- Reported: 2027-01-01
- Where: the direct-message list

## Seen

Groups named "Arcade <code>" appeared in the direct-message list, and stayed after the match ended.

## Cause

A match's conversation was an ordinary private group, and closing it only archived it. Matches
live in memory, so a restart left rooms nothing closed.

## Changed

Match rooms carry `ChatChannel.matchRoom`: left off conversation lists, unread counts and message
notices. Closing a match deletes the room and its files. An hourly job deletes rooms with no
message for 24 hours, including the archived ones the migration marks.

## Verified

Unit tests in CI only; not exercised with a real match or against a real database.

## If it happens again

The channel's name, when the match ended, and whether the server restarted in between.
