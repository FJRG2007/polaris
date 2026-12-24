# BUG-0265: Roblox was shown as being played while it only sat in the tray

- Area: Desktop; Activity
- Status: Fixed, watching
- Reported: 2026-12-03 (owner)

## Seen

The desktop app said "Playing Roblox" while Roblox was closed as far as the
person could tell: no game open, only Roblox's icon in the notification area
(the arrow beside the clock on the Windows taskbar).

## Cause

The game watcher (`clients/desktop/src/main/game-detect.ts`) counted a game as
played as soon as its program was in the process list. `RobloxPlayerBeta.exe`,
the program the built-in list knows Roblox by, is also the Roblox app, which
stays running in the tray, and it is known to keep running after its window
closes (Roblox Developer Forum reports, linked in
`docs/launcher-game-detection.md`). Nothing checked whether the program showed
a window, so any game left running in the background - not only Roblox - was
reported as played.

## Changed

- Desktop (0.1.170): the Windows process reader (`READER_SOURCE`) now marks
  each process `w` or `n` for whether it, or a program it started, shows a
  window on the desktop: visible, unowned, not a tool window, not cloaked by
  its own app, with an area. Parents are found with one
  `CreateToolhelp32Snapshot` and checked against creation times. Same look,
  same 15 s poll; measured at ~46 ms for ~570 processes on the owner's PC.
- `playable` drops a program marked `n`, and every launcher, tray app or crash
  handler in `NOT_PLAYING` (Roblox's launcher and crash handler, Bloxstrap, the
  Steam, Epic, GOG, Battle.net and Ubisoft clients), before any match - the
  built-in list, somebody's own additions and store folders alike.
- Unchanged where windows cannot be read: macOS, Linux and a PowerShell that
  could only give names report no `w`/`n`, and a program counts as before. A
  Store app (`WindowsApps`) also counts as before, since its window belongs to
  `ApplicationFrameHost`.
- The game in front (`followFront`) and Game Mode are unchanged.

## Verified

- Desktop vitest `test/main/game-detect.test.ts` (Roblox in the tray, Roblox
  with its window, the same rule for custom and store games, launchers, the
  fallback with no window data, the watcher going null and back) and the full
  desktop suite; desktop `tsc --noEmit`.
- The compiled reader run in PowerShell on the owner's PC: tray-only apps
  (SteelSeries GG, PowerToys, Bitwarden) came back `n`, open windows (Discord,
  Code, a browser) `w`.
- Not exercised with Roblox itself running on a machine here.

## If it happens again

Collect the desktop version, the game's program name, and whether its window
was on screen, minimized or only in the tray. A launcher or helper that is
still matched goes into `NOT_PLAYING`.
