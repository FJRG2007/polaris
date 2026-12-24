# BUG-0382: Polaris desktop showed the white "Not responding" frame during updates and at other times

- Area: Desktop
- Status: Fixed, watching (no deterministic repro)
- Reported: 2026-12-12
- Where: `clients/desktop/src/main/shortcut-icon.ts`,
  `clients/desktop/src/main/next-turn.ts`,
  `clients/desktop/src/main/launcher-apps.ts`,
  `clients/desktop/src/main/plugins/packages.ts`,
  `clients/desktop/src/main/toolchain.ts`,
  `clients/desktop/src/main/unzip.ts`,
  `clients/desktop/src/main/launcher.ts`,
  `clients/desktop/src/main/settings.ts`,
  `clients/desktop/src/main/ipc-watch.ts`,
  `clients/desktop/src/main/index.ts`

## What happened

The window turned white with "(Not responding)" in its title while the app
updated itself, and again at other times. That frame is Windows saying the
window's thread - Electron's main process - stopped answering for five
seconds or more. Follows BUG-0379, which found the same main-process stalls
in `perf.log` (`main-stuck` lines, 5-24 s) while editing.

## Measured

`perf.log` on the machine that saw it keeps logging `main-stuck`/`main-back`
pairs (22 by 2026-12-12, most 6-11 s). It does not say which code held the
thread, and no stall was reproduced on demand; Docker and a signed-in
dashboard are not available on the development machine. The paths below were
found by reading every synchronous call the main process makes and keeping the
ones whose cost grows with something unbounded.

## Causes found and fixed

1. **Start menu shortcuts read and rewritten in one go, on every start.**
   `syncShortcutIcons` (`shortcut-icon.ts`) read every `.lnk` in the Start
   menu, the Desktop and the taskbar pins with `shell.readShortcutLink`, a
   synchronous shell call, and rewrote the app's own. It runs on the first
   icon of every start - in December, with the season's icon, and right after
   an update, when Squirrel has just written the shortcuts again - so the
   first window after an update waited on hundreds of them. It now walks the
   folders asynchronously and handles one shortcut per turn of the event loop
   (`next-turn.ts` `eachInTurn`), and a newer pass stops an older one. The
   launcher's own listing (`launcher-apps.ts` `walk`) yields a turn before each
   shortcut it reads, too.
2. **Plugin packages hashed and unzipped on the main process.** Background
   plugin updates (several a day) hashed the whole package with `createHash`
   and inflated it with `unzipSync` - up to 400 MB unpacked - in one turn.
   The digest now runs through WebCrypto (libuv's thread pool) and the archive
   is inflated 16 KB of compressed data per turn of the event loop
   (`unzip.ts`) - not fflate's async `unzip`, which still inflates every entry
   under 512 KB inline and starts one worker per larger entry. Toolchain archives
   (`toolchain.ts` `extractZip`) go through the same.
3. **The clipboard history written after every copy.** Up to 1,000 clips of
   20,000 characters each were serialized, encrypted and written with
   `writeFileSync` after each copy. A burst of copies is now one save, two
   seconds after the last, and the file is written asynchronously; a write
   still in flight never lands after the history was turned off, and at quit
   the pending save is written at once.
4. **Settings parsed on every read.** Every getter in `settings.ts` read and
   parsed `settings.json` synchronously. It is now parsed again only when its
   modification time or size changed.

## Watchdog

`ipc-watch.ts`: every IPC handler registered on `ipcMain` is timed from
`start()` on, and one that holds the main process for 1 s or more writes an
`ipc-slow channel=<channel> ms=<ms>` line to `perf.log` (and a console
warning). Only the synchronous part is timed - the part that freezes the
window. With `main-stuck` (`hang-watch.ts`) saying the main process was held,
this says which handler held it.

## Not changed, checked

- The Squirrel update itself (`updates.ts`): `checkForUpdates`, the download
  and the restart run in `Update.exe`; the installer download
  (`setup-install.ts`, `appimage.ts`) streams and hashes chunk by chunk.
- Small files read synchronously on rare paths (API key, IP access, instance,
  game kinds, Discord credentials, launcher usage) were left as they are.

## Regression tests

- `clients/desktop/test/main/shortcut-icon.test.ts` (`eachInTurn`): one item
  per turn, other queued work runs between items, a newer pass stops it.
- `clients/desktop/test/main/ipc-watch.test.ts`: a slow handler is reported
  with its answer intact, a quick one and the awaited part of an async one are
  not, a throwing one is reported and rethrown, a listener is still removed by
  the function it was added with.
- The plugin package and toolchain tests (`test/main/plugins/packages.test.ts`,
  `updates.test.ts`, `test/main/toolchain.test.ts`) now run real archives
  through the sliced unzip; `test/main/unzip.test.ts` checks it matches
  `unzipSync`, inflates no more than a slice per turn, and still refuses
  garbage and truncated archives.

## If it happens again

Send `perf.log`. An `ipc-slow` line names the handler. A `main-stuck` with no
`ipc-slow` beside it was held by something other than an IPC handler: a timer,
a window event or startup; the `loop` line before it lists what was active.
