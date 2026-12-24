# BUG-0266: A game was drawn with a thumbnail of it, not its own icon

- Area: Activity
- Status: Fixed, watching
- Reported: 2026-12-03 (owner)

## Seen

Beside "Playing <game>" - the now-playing card, a profile's Recent activity -
the picture was a crop of the game's store art (Roblox: its key art, a crowd of
avatars in a city) rather than the game's own icon, the way Discord draws an
activity.

## Cause

`game-art-sources.ts` took the first picture each store published in an order
that put box art first: Steam's library capsule (600x900), then its header (a
460x215 banner); the Microsoft Store's `BoxArt` before its `Logo`. The server
then cropped it to a square with `fit: cover`, so a wide or tall picture became
a thumbnail of part of it. The square icon each store also publishes - Steam's
client icon, the Microsoft Store's `Logo` - was never asked for. Every kept
`GameArt` row held such a crop, and was kept for 30 days.

## Fix

Pictures are ranked icon, then logo, then box art, never a header, banner or
screenshot (`ART_KINDS`, `rankCandidates`):

- Steam: the client icon (`common.clienticon`, the `.ico` of its desktop
  shortcut, up to 256px), named by the app's PICS info from `api.steamcmd.net`;
  then Steam's own `community_icon` (32px); then the library logo; then the
  library capsule. The header is never taken. The `.ico` is read by
  `lib/presence-activity/ico.ts` (PNG or 32-bit bitmap entries).
- Microsoft Store: the square `Logo`, then the largest square `Tile`, then
  `BoxArt`, then `Poster`.
- GOG: unchanged, already its 128px icon.

An icon or logo is fitted whole on a clear square instead of cropped.

Retroactive: a kept picture fetched before `ART_SINCE` is fetched again the
next time it is shown, and the picture's address carries `?v=ART_VERSION` so a
browser does not draw the copy it cached. A store that does not answer, or the
server-wide limit of 30 store fetches a minute, keeps the old picture until a
later try, so nothing goes blank during the refresh. No schema change; playtime
rows are untouched.

## Regression test

`dashboard/apps/web/test/presence/game-art.test.ts`
