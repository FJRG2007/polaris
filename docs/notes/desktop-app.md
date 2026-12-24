# The desktop app

Each of these cost a release to find, and none shows up in the browser, where
the same dashboard runs fine.

- **Nothing on a timer may start a process.** The game check ran `tasklist`
  every 15 s: 1.2-1.5 s of processor and ~3 s of wall time a run, for as long as
  the app was open, and the window stuttered with it. Windows now asks one
  PowerShell that stays open (`WindowsLister` in `clients/desktop/src/main/game-detect.ts`).
- **A burst of processes started in one turn stalls the whole window.**
  `execFile` creates each child synchronously, and on Windows an antivirus
  scanning every new process (or a loaded CPU) stretches that to hundreds of
  milliseconds; the launcher's listing used to start every `reg query` and
  PowerShell it needed in one `Promise.all`, holding the main process - and so
  every window, since input, resizing and IPC all go through it - for seconds.
  Run that work through `process-queue.ts`'s queue (at most N at once, two for
  the listing) so each process creation is its own turn of the event loop.
  `clients/desktop/test/main/process-queue.test.ts` is the regression test;
  `docs/bugs/desktop-and-clients/BUG-0379-desktop-freezes-while-editing.md` has the measurements.
- **A window without the graphics card drops the backdrop blur, and the card
  can go away after the window opens.** Software compositing redraws a
  full-window `backdrop-filter` (every dialog's dimmed backdrop) on the CPU
  for each frame, so typing into a dialog waits on it. The main process reads
  `app.getGPUFeatureStatus().gpu_compositing` (`shared/compositing.ts`) and
  hands the state to the preload as a window argument when the window is
  made, then sends it again on every load and whenever Chromium's answer
  changes (a late `gpu-info-update`, a GPU process that died) through
  `windows.ts`'s `followSoftwareCompositing` and the `softwareCompositing`
  IPC channel - a value read only once when the window was made would have
  kept the dialog slow for the rest of that session. The preload marks the
  page root with `data-software-compositing`; `globals.css` drops
  `backdrop-filter` under that mark and keeps the dim.
  `clients/desktop/test/shared/compositing.test.ts` and
  `clients/desktop/test/preload/compositing.test.ts` cover it.
- **Reading every shortcut, or `settings.json`, in one go holds the window
  too.** `syncShortcutIcons` (`shortcut-icon.ts`) walked the Start menu, the
  Desktop and the taskbar pins with `shell.readShortcutLink` - a synchronous
  shell call - and rewrote all of them at once, worst right after an update
  when Squirrel had just written them again. It, and the launcher's own
  listing (`launcher-apps.ts` `walk`), now do one shortcut per turn of the
  event loop through `next-turn.ts`'s `eachInTurn`/`nextTurn`, a newer pass
  stopping an older one; `settings.ts` parses `settings.json` again only when
  its modification time or size changed. `clients/desktop/test/main/shortcut-icon.test.ts`
  is the regression test; `docs/bugs/desktop-and-clients/BUG-0382-desktop-not-responding-during-updates.md`
  has the measurements.
- **A plugin package or toolchain archive is hundreds of megabytes, and
  `unzipSync` inflates it in one turn.** fflate's async `unzip` is no cure: it
  still inflates every entry under 512 KB inline in one turn and starts a
  worker of its own for each larger one, all at once - and a worker of ours
  cannot load fflate from inside `app.asar` (see `hang-watch.ts`), so the work
  has to stay on the main process. `unzip.ts`'s `unzipInTurns` inflates
  `UNZIP_SLICE` (16 KB) of compressed data per turn instead, and the digest
  runs through WebCrypto's thread pool rather than `createHash` on the main
  process. `clients/desktop/test/main/unzip.test.ts` checks it matches
  `unzipSync` and never inflates more than a slice a turn.
- **The clipboard history was written synchronously after every copy.** Up to
  1,000 clips of 20,000 characters each were serialized, encrypted and written
  with `writeFileSync` on each one. A burst of copies is now one write, two
  seconds after the last, written asynchronously (`launcher.ts`); a write
  still in flight is dropped once the history was turned off, and at quit the
  pending save is written at once.
- **Any IPC handler that holds the main process is now named.** `ipc-watch.ts`'s
  `watchIpc` times every handler registered on `ipcMain`; one that holds the
  thread for `IPC_SLOW_MS` (1 s) or more is written to `perf.log` as an
  `ipc-slow channel=<channel> ms=<ms>` line, next to the `main-stuck` lines
  `hang-watch.ts` already writes. Only the synchronous part is timed - the
  part that freezes the window - so an async handler waiting on the network
  or disk does not trip it. `clients/desktop/test/main/ipc-watch.test.ts`
  covers it.
- **No `ipcRenderer.sendSync`, and preloads stay small.** A preload runs before
  every load of the dashboard; the full zod build made it ~1 MB. Preloads and the
  schemas they import use `zod/mini`. `clients/desktop/test/build/page-weight.test.ts`
  fails on a preload over its ceiling or any `sendSync` in `src`.
- **Never listen on a network address.** Binding `0.0.0.0` or joining a
  multicast group is what raises Windows' "allow on private/public networks"
  prompt, again for every binary and install path. TV discovery asks with mDNS
  QU queries from a port the system picks (`clients/desktop/src/main/tv-mdns.ts`); the
  only listener left is the VPN helper on loopback.
- **A release is the pushed `desktop-v<version>` tag**, after the version bump
  is on main. Without the tag nobody gets the change.
- **`BrowserWindow.setBounds` can report the asked size while Windows drew the
  window by another display's scale factor** (electron/electron#10862): the
  launcher's own panel, centered by the page inside, then sat off to the right
  and down of the screen's real middle. The page reports its own `innerWidth`/
  `innerHeight` back to the main process after every show and resize
  (`src/preload/launcher.ts`); when that disagrees with the bounds the window
  was given (`viewportOff` in `src/main/launcher-placement.ts`), `launcher.ts`'s
  `reseat` puts the window small on its target point first - so Windows picks up
  that display's scale factor - then back to its full bounds, capped at two
  re-placements per show so a page that never agrees cannot loop.
  `clients/desktop/test/main/launcher-placement.test.ts` and
  `clients/desktop/test/main/launcher-warm.test.ts` cover it.
- **`desktopCapturer.getSources` runs on the main process, and two overlapping
  calls land on it at the same moment.** The share picker refreshes window
  pictures every 10 s while it is open; on a Windows machine with software
  compositing that capture took 7-12 s, so the app froze, came back, and froze
  again (element-hq/element-web#34956 is the same pattern elsewhere). Captures
  now run one after another through a queue, share an answer asked again
  within 2 s, and a round that took 2.5 s or more switches that machine to
  listing windows by name only for 5 minutes; a capture that never answers
  (nepriyatelev/tolki#135) frees the picker after 8 s instead of holding it
  shut. `clients/desktop/test/main/screen-share-freeze.test.ts` is the
  regression test; `docs/bugs/calls/BUG-0397-desktop-freezes-while-share-picker-open.md`
  has the measurements.
- **A security product can refuse every `CreateProcessW` from this app at
  once, for an hour, with no update running and no trace in Defender's own
  log.** The browser, the game watcher's PowerShell and its `tasklist`
  fallback all failed with `spawn EPERM` / `EACCES` or `shell.openExternal`'s
  "Access is denied. (0x5)", and the app said nothing - game detection just
  stopped working. A refused start is tried once more from the user's home
  folder with only the environment a Windows program needs
  (`spawn-guard.ts`'s `childCwd`/`freshEnvironment`); refused again, a link's
  notice says so with Copy link, and game detection shows a system notice
  once (cleared the next time a start works). `clients/desktop/test/main/spawn-guard.test.ts`
  and `launch-retry.test.ts` cover it;
  `docs/bugs/desktop-and-clients/BUG-0398-desktop-spawn-eperm-links-and-game-detection.md` has the
  timeline.
