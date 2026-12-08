# BUG-0344: Software from the Steam library shows as "Playing", like a game

- Area: Presence
- Status: Fixed, watching
- Reported: 2026-12-08, by the owner
- Where: `dashboard/apps/web/src/lib/presence-activity/game-art-sources.ts`, `dashboard/apps/web/src/lib/presence-activity/game-art.ts`, `dashboard/apps/web/src/lib/presence-activity/service.ts`, `dashboard/apps/web/src/components/activity-card.tsx`, `dashboard/packages/core/src/schemas/activity.ts`

## What happened

Wallpaper Engine, picked up from Steam, showed as "Playing Wallpaper Engine" on
the profile, in chat and on the account's activity settings, although it is not
a game.

## Cause

Every app the desktop reported as `steam:<appid>` was a game: the activity card
(`activity-card.tsx`, `activityLine` and the heading at lines 96-113 on main)
and `activityShortLine` in `@polaris/core` always said "Playing", and nothing
read the type Steam itself gives the app. Steam's PICS info names that type in
`common.type`: Wallpaper Engine, SteamVR and OBS Studio are `Application` or
`Tool`, not `Game`.

## What was changed

- The Steam info request the picture cache already makes (one per appid, kept
  in `GameArt`) now also reads `common.type`. `Application` and `Tool` are kept
  as `kind = "app"`, any other named type as `game`. An answer with no type
  keeps the earlier classification rather than overwriting it.
- `GameArt` gains a nullable `kind` column (additive migration
  `20290212000200_game_art_kind`). Rows kept before it are asked again a day
  later instead of after the usual long refresh, so existing installs get
  classified without a manual step.
- Reading presence resolves the kind for every row in one `GameArt` query and
  never calls Steam. An unknown type reads as a game.
- A short override list (`STEAM_SOFTWARE`) names well-known Steam software so it
  reads correctly before Steam has answered.
- The card, the short line and the account's activity list say "Using X" with
  an app icon for software, in en-US and es-ES.

The wording follows Discord, whose verb depends on the activity's type rather
than always being "Playing" (Activity Types:
https://docs.discord.com/developers/events/gateway-events#activity-object-activity-types).

## Verified

- `vitest run test/presence --maxWorkers=1`: 13 of 14 files, 193 tests pass,
  including the new `steam-app-kind.test.ts` (PICS type mapping, the override
  list, the art route parser) and the "Using" lines in
  `activity-card-game.test.tsx` and `activity-rules.test.ts`.

## Not verified

- `activity-stream.test.ts` did not load on the development machine (a missing
  local dependency, unrelated to this change); CI runs it.
- The migration against a real database, and real PICS answers for the listed
  apps.

## If it happens again

Read the app's `GameArt` row (`ref = 'steam:<appid>'`): `kind` null means Steam's
answer had no type yet; `game` means PICS lists it as a game, and the appid
belongs in `STEAM_SOFTWARE`.
