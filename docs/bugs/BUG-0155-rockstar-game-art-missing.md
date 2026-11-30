# BUG-0155: GTA V Enhanced from the Rockstar Games Launcher was shown as "GTAV Enhanced" with no art

- Area: Desktop / presence
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: "GTAV Enhanced doesn't load its logo/thumbnail")

## Seen

Playing Grand Theft Auto V Enhanced, installed with the Rockstar Games
Launcher, the game showed up as "GTAV Enhanced" with the game glyph instead of
its art. The legacy edition (`GTA5.exe`) was drawn.

## Cause

Traced on the reporting machine (desktop 0.1.152):

- Rockstar keeps its installs under
  `HKLM\SOFTWARE\WOW6432Node\Rockstar Games\<key>`, and the key is Rockstar's
  short code, not the title: `GTAV Enhanced`, with `InstallFolder`
  `C:\Program Files\Rockstar Games\Grand Theft Auto V Enhanced`.
- `rockstarFolders` named the game after the key, so a running
  `GTA5_Enhanced.exe` was reported as "GTAV Enhanced", store
  `rockstar:gtav-enhanced`.
- The server has no catalog for Rockstar (`resolvable` only asks Steam, GOG
  and the Microsoft Store), so it looks the game up by name, and that lookup
  takes only an exact title match. Steam sells it as "Grand Theft Auto V
  Enhanced" (app 3240220, read from
  `store.steampowered.com/api/storesearch/?term=Grand Theft Auto V Enhanced`),
  so "gtav enhanced" matched nothing and no picture was kept.
- `GTA5_Enhanced.exe` had no curated id either; only `gta5.exe` (271590,
  the legacy edition) did, which is why that one was drawn.

Not the cause: the launcher row's icon. The listing names
`GTA5_Enhanced.exe` as the row's icon, the file has an icon resource, and
Electron 44.3.0's `app.getFileIcon` returns a 32x32 PNG for it (checked
headless on the reporting machine).

## Fix

- `rockstarFolders` (`clients/desktop/src/main/launcher-stores.ts`) names a
  Rockstar game after its install folder, which is the title as the stores
  sell it, and keeps the key only as the store id and as the name when the
  folder is a build or library folder. Every Rockstar title keyed by a short
  code is covered, not only GTA. The Game Bar entry for the same folder now
  gives the same name (`gameNameFromExe`, PR #1218).
- `gta5_enhanced.exe` -> `steam:3240220` in `CURATED_ART`
  (`dashboard/apps/web/src/lib/presence-activity/game-art-sources.ts`), so a
  desktop app older than this fix, which still reports "GTAV Enhanced", is
  drawn too.
- The fallback stays visible: no art leaves the game's glyph, and a picture
  that fails to load is replaced by it (`activity-card.tsx`).

Tests: `test/main/game-library.test.ts` (a short-code key named after its
folder, a library folder falling back to the key) and
`dashboard/apps/web/test/presence/game-art.test.ts` (the curated id wins over
the Rockstar store id).
