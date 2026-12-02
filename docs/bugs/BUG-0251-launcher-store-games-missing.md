# BUG-0251: The desktop launcher missed many Steam games and Epic games such as Fortnite

- Area: Desktop
- Status: Fixed, watching
- Reported: 2026-11-30 (a user of Polaris Desktop on Windows, updating from an older desktop; on the owner's PC Fortnite was found)

## Seen

Typing a game's name in the launcher found nothing for many installed Steam
games and for Epic games, Fortnite among them. Nothing on screen said where
the launcher had looked or why a game was left out.

## Cause

- Desktops before 0.1.117 dropped every Steam game not flagged fully
  installed and every Epic game flagged incomplete - which is every game
  while its store updates it. Fixed then (`STEAM_FULLY_INSTALLED` and
  `bIsIncompleteInstall` handling); an install that had not updated yet
  still showed it.
- An Epic `.item` manifest was checked whole: an empty `DisplayName`, as
  Epic and Legendary/Heroic write them, a `null` field or a field of another
  type rejected the whole manifest, and its game with it.
- Epic manifests were read only under `%ProgramData%`, not in the folder
  Epic's own `HKCU\Software\Epic Games\EOS` `ModSdkMetadataDir` names, and a
  game moved to another drive (manifest `InstallLocation` stale) was dropped
  instead of taking the folder `LauncherInstalled.dat` has for it.
- Steam was found only through `HKCU ... SteamPath` or `Program Files (x86)`,
  and its libraries only through `steamapps\libraryfolders.vdf`: Steam
  installed elsewhere without that per-user value, a library listed only in
  `config\libraryfolders.vdf`, or a list the parser refused lost every library
  but the first.

`parseVdf` itself reads both real `libraryfolders.vdf` layouts and a byte
order mark correctly; the listing cache could not keep hiding games (it is
read again once older than 10 minutes), but `INDEX_VERSION` is raised so the
first open after this update reads the stores again.

## Changed

- `clients/desktop/src/main/launcher-stores.ts`: Epic manifests read field by
  field, from the EOS folder and ProgramData, with the `LauncherInstalled.dat`
  folder for a moved game; Steam found through `SteamPath`, `InstallPath`
  (both registry views) and the default folder, libraries from both
  `libraryfolders.vdf` copies (`steamLibraryPaths`, which still recovers paths
  from a broken file) and from common library folders on every drive; every
  store reader records a `StoreReport`.
- `clients/desktop/src/main/launcher-apps.ts`: the reports kept with the
  listing, `INDEX_VERSION` 5.
- `dashboard/apps/web/src/app/(app)/account/app/[category]/launcher-stores.tsx`:
  Settings > This app > Search shows, per store, where the launcher looked,
  how many games it found and why it left any out.

## Verify

`clients/desktop/test/main/launcher-stores.test.ts` ("store files as the
stores write them"), `dashboard/apps/web/test/account/launcher-stores.test.tsx`.
On a PC missing a game: Settings > This app > Search > Game stores.
