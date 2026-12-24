# How the launcher knows a program is a game

One list of installed game folders feeds both the launcher (a row is a Game or
an Application) and the game watcher (what the Hercules plugin's Games knob and
Game Mode follow). A program is a game when it, the file it starts or the folder
it lists lies inside one of those folders, whichever source listed it (Start menu
shortcut, uninstall entry, store). Nothing is classified by a list of names.

Sources, read-only, bounded in size and count, once per listing off the UI
thread, kept in the listing cache (`launcher-index.json`, `INDEX_VERSION`):

| Store | Where it keeps installed games | Code |
|---|---|---|
| Steam | Steam found by `HKCU\Software\Valve\Steam` `SteamPath`, `HKLM\SOFTWARE\(WOW6432Node\)Valve\Steam` `InstallPath`, or `Program Files (x86)\Steam`; libraries from `config\libraryfolders.vdf` and `steamapps\libraryfolders.vdf` (both layouts), plus `<drive>:\SteamLibrary`, `<drive>:\Steam` and similar folders holding `steamapps`; `steamapps\appmanifest_*.acf` | `steamGames`, `steamLibraryPaths` |
| Epic | `*.item` in the folder `HKCU\Software\Epic Games\EOS` `ModSdkMetadataDir` names and in `%ProgramData%\Epic\EpicGamesLauncher\Data\Manifests`; a moved game's folder from `%ProgramData%\Epic\UnrealEngineLauncher\LauncherInstalled.dat` | `epicGames`, `epicManifestDirs` |
| GOG | uninstall entries `<id>_is1` + `goggame-<id>.info` | `gogGames` |
| Ubisoft Connect | `HKLM\SOFTWARE\(WOW6432Node\)Ubisoft\Launcher\Installs\<id>` `InstallDir` | `ubisoftGames` |
| Rockstar | `HKLM\SOFTWARE\WOW6432Node\Rockstar Games\<title>` `InstallFolder` (+ `InstallFolderSteam`/`Epic`) | `rockstarFolders` |
| EA app / Origin | `HKLM\SOFTWARE\WOW6432Node\EA Games\<title>` `Install Dir`; `%ProgramData%\Origin\LocalContent\*\*.mfst` `dipinstallpath` | `eaFolders`, `originFolders` |
| Battle.net | uninstall entries published by Blizzard Entertainment, `InstallLocation` | `battleNetFolders` |
| Xbox / Microsoft Store | `<drive>:\XboxGames\<title>\Content\MicrosoftGame.config`; a package folder holding `MicrosoftGame.config` | `xboxFolders`, `packagedApps` |
| Windows | `HKCU\System\GameConfigStore\Children\*` `MatchedExeFullPath` (Game Bar's match) | `gameConfigFolders` |

## Verification status per source

Checked read-only on the owner's gaming PC (names and value names only; fixtures
in the repo are synthetic), 2026-11-28. No web lookup was possible in this
session, so nothing below is "sourced doc" yet.

| Source | Status |
|---|---|
| Steam `libraryfolders.vdf` | file present on the PC; format as Playnite reads it; not parsed against the real file in this pass |
| Epic `Manifests\*.item` | verified: folder exists with `.item` files (and a `Pending` folder) |
| Rockstar `WOW6432Node\Rockstar Games\<title>` | verified: `InstallFolder` and `Version` values; the title key is a short id (`GTAV Enhanced`), its folder is `Program Files\Rockstar Games\<name>`; `Launcher` and `Rockstar Games Social Club` keys sit beside it (both skipped) |
| EA app | corrected: no `EA Games` registry key exists on this PC. Installed titles are folders in `%ProgramData%\EA Desktop\InstallData` and the game is in `<library>\EA Games\<title>`, found by `eaAppFolders`. The registry `EA Games` and Origin `.mfst` readers are kept for older installs and are unverified |
| Battle.net uninstall entries (Blizzard) | unverified: none installed on this PC (`ProgramData\Battle.net` is empty) |
| Xbox `XboxGames\<title>\Content\MicrosoftGame.config` | partly verified: `C:\XboxGames` exists with title folders (Minecraft); the `MicrosoftGame.config` file was not looked for |
| Windows Game Bar `GameConfigStore\Children` | not confirmed: the children here hold `Type`, `Revision`, `Flags`, `Parent`, `GameDVR_GameGUID`, `TitleId` and no `MatchedExeFullPath`, so that reader finds nothing on this PC; it stays as an extra hint only |
| GOG, Ubisoft | unverified: not installed here |

Steam, Epic, GOG and Ubisoft follow the Playnite library plugins
(github.com/JosefNemec/PlayniteExtensions).

Stores without a vetted launch link (Rockstar, EA, Battle.net, Game Bar) are read
for folders only: the Start menu shortcut or uninstall entry that already opens
the game becomes a Game through its folder. The user's "Treat as Application"
still wins.

## Sources checked on the web (2026-11-28)

| Source | Status | Reference |
|---|---|---|
| Steam `libraryfolders.vdf`, `appmanifest_*.acf` (`AppState`: `appid`, `name`, `installdir`, `StateFlags`; `installdir` is a folder name under `<library>\steamapps\common`) | sourced doc | docs.rs `steamlocate`, `game-scanner` (`steam/acf.rs`), `game-detector` |
| Origin `%ProgramData%\Origin\LocalContent\<title>\*.mfst`, URL-encoded `dipinstallpath` | sourced doc (community write-up); not on this PC | modding.wiki "game detection" (Vortex developer docs) |
| Xbox `MicrosoftGame.config` sits in the root of a GDK game's content | sourced doc | learn.microsoft.com GDK "MicrosoftGame.config overview" and packaging guide; the `XboxGames\<title>\Content` layout is only seen on this PC, not documented there |
| GOG | sourced doc: GOG's installers and Galaxy write `HKLM\SOFTWARE\WOW6432Node\GOG.com\Games\<id>` (`gameID`, `gameName`, path). The reader uses the `_is1` uninstall entries and `goggame-<id>.info` instead; the `GOG.com\Games` key is a possible second source, not yet read | GameFinder wiki "GOG Galaxy"; gog.com forum "querying install path" |
| EA app | the EA app's own data is encrypted (GameFinder's EA Desktop handler decrypts it), which is why `InstallData` folders plus the `EA Games\<title>` folder are used; verified here, no doc found | github.com/erri120/GameFinder |
| Battle.net, Ubisoft Connect, Rockstar registry keys, Game Bar `GameConfigStore` | no documentation found by search; Rockstar verified on a real install, the rest unverified | - |

## Reading leniently, and the diagnostics view

A store file is read for the fields the launcher needs, each on its own: an
Epic manifest with an empty `DisplayName`, an empty or `null` field, a field
of another type or a byte order mark still lists its game (the folder's name
stands in for a missing name). Only ids that would not make a safe launch
link, a missing folder, or a store's own reason to hide an entry leave a game
out. A `libraryfolders.vdf` the parser refuses still gives up its `path`
values, so one unreadable list never costs the libraries on other drives.

Every listing records, per store (Steam, Epic, GOG, Ubisoft), where the reader
looked and whether each place was there, how many games it listed, and how
many entries it left out by reason (`StoreReport` in `launcher-stores.ts`),
kept with the listing in `launcher-index.json` (`INDEX_VERSION` 5, so a
listing written before is read again). Settings > This app > Search shows it
read-only (`launcherStores` in the app settings snapshot), paths and counts
only, so somebody whose game is missing can send a screenshot.

## Sources checked on the web (2026-11-30)

| Source | What it settled | Reference |
|---|---|---|
| `libraryfolders.vdf` layouts | current layout (numbered blocks with `path`, `label`, `contentid`, `totalsize`, `apps`) and the pre-2021 one (numbered key -> path, beside `TimeNextStatsReport`, `ContentStatsID`) | github.com/WilliamVenner/steamlocate-rs `src/library.rs`; github.com/erri120/GameFinder `LibraryFoldersManifestParser.cs` |
| Where Steam keeps its library list | GameFinder reads `config\libraryfolders.vdf`, steamlocate `steamapps\libraryfolders.vdf`; both are read | GameFinder `SteamLocationFinder.cs` (`GetLibraryFoldersFilePath`); steamlocate `src/lib.rs` |
| Where Steam is installed | `HKCU\Software\Valve\Steam` `SteamPath` (GameFinder, Playnite), else the default `Program Files (x86)\Steam` | GameFinder `SteamLocationFinder.cs`; `HKLM\SOFTWARE\WOW6432Node\Valve\Steam` `InstallPath` verified on the owner's PC |
| Epic manifests folder | `HKCU\Software\Epic Games\EOS` `ModSdkMetadataDir`, else `ProgramData\Epic\EpicGamesLauncher\Data\Manifests` | GameFinder `EGSHandler.cs` (`TryGetManifestDirFromRegistry`); the value verified on the owner's PC, written with forward slashes |
| Epic `.item` fields | Legendary's `EGLManifest` template writes `DisplayName`, `CatalogItemId`, `MainGameAppName` and others as empty strings | github.com/derrod/legendary `legendary/models/egl.py` |
| A moved Epic game | a manifest's `InstallLocation` can be stale; `LauncherInstalled.dat` `InstallationList[].InstallLocation` is used then | github.com/JosefNemec/PlayniteExtensions `EpicLibrary.cs` (`GetInstalledGames`) |

## Playing, not only running (2026-12-03, BUG-0265)

Finding a game's program running is not enough to say somebody is playing it.
On Windows the watcher's one look (`READER_SOURCE` in
`clients/desktop/src/main/game-detect.ts`, the same PowerShell read every 15 s)
also lists which processes show a window: visible (`IsWindowVisible`), unowned
(`GetWindow(GW_OWNER)` empty), not a tool window (`WS_EX_TOOLWINDOW`), not
cloaked by its own app (`DWMWA_CLOAKED` 1 or 4; 2, another virtual desktop,
still counts) and with an area. A process whose child shows one counts too, up
to four parents, through a `CreateToolhelp32Snapshot` parent map checked
against creation times so a reused id is never taken for a parent. A program
left in the notification area has only a hidden window, so it is not played
(`playable`). Where windows could not be read (macOS, Linux, a shell that only
gave names) a program counts as before, and so does a Store app under
`WindowsApps`, whose window `ApplicationFrameHost` owns.

Launchers, tray apps and crash handlers are never a game being played
(`NOT_PLAYING`), window or not.

| Source | What it settled | Reference |
|---|---|---|
| Roblox's programs | `RobloxPlayerBeta.exe` is the player (and the Roblox app); `RobloxCrashHandler.exe` runs beside it and is closed with it; `RobloxStudioBeta.exe` is Studio | github.com/bloxstraplabs/bloxstrap `Bloxstrap/AppData/RobloxPlayerData.cs`, `RobloxStudioData.cs`, `Bootstrapper.cs` (`KillRobloxInstances`) |
| Roblox lingering without a window | the player process keeps running after its window closes, for minutes or for good | devforum.roblox.com "Roblox client process carries on in background when closed after crash", "Roblox staying open after application is closed" |
| Roblox launcher | `RobloxPlayerLauncher.exe -app` starts the Roblox app | devforum.roblox.com "Roblox launching as background process only" |
| Store clients | `steam.exe`, `EpicGamesLauncher.exe`, `GalaxyClient.exe`, `Battle.net.exe`, `UbisoftConnect.exe` | github.com/JosefNemec/PlayniteExtensions `source/Libraries/*Library` (`Steam.cs`, `EpicLauncher.cs`, `Gog.cs`, `BattleNet.cs`, `Uplay.cs`) |
| Discord | matches the process list against known executables; no window check is documented, and users report background programs flagged as games | community reports only (support.discord.com feature requests on excluding background processes) |

## Ambient software is never "playing" (2026-12-17)

Some installed software sits in the process list beside whatever somebody
does, windowed or not, and is never what they are doing: a live wallpaper
(Wallpaper Engine), a VR runtime's background services (SteamVR). `playable`
drops these before `NOT_PLAYING` even runs on them, through `isAmbient` in
`clients/desktop/src/main/game-detect.ts`: a program whose key is on the
shared list in `dashboard/packages/core/src/game-identity.ts`
(`AMBIENT_PROGRAMS`, checked through `isAmbientGame`), or one unpacked under a
`wallpaper_engine` or `steamvr` folder. `isAmbientGame` also reads a store id
(`AMBIENT_STORE_REFS`) or a name (the private `AMBIENT_NAMES`), which the
dashboard uses once a report names the game: to drop one of several
candidates before `reportGame` picks among them, and to skip a row already
stored under an older desktop app, so one never resurfaces as current or
recent activity either.

More than one program can look like a game at once - a live wallpaper from a
Steam library running beside the game somebody is actually in. `matchGames`
(what `matchGame` now returns the first of) reports every match, the
foreground one(s) first and then the rest in the system's own process order.
The desktop app sends its best guess as the game and up to three more
(`MAX_ALSO`) beside it (`GameActivity.also`); only the dashboard knows which of
them its store lists as software rather than a game, so it picks among them
(`pickGame` in `dashboard/apps/web/src/lib/presence-activity/game-choice.ts`):
a candidate that is not hidden and is a game wins over one that is software,
software wins over nothing, and among equals the desktop app's own order
stands.
