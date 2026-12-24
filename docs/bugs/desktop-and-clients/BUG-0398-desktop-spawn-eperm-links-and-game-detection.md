# BUG-0398: Links and game detection stopped working when Windows refused every program the app started

- Area: Desktop
- Status: Fixed, watching
- Reported: 2026-12-15 (owner)
- Where: `clients/desktop/src/main/spawn-guard.ts`, `game-detect.ts`
  (`WindowsLister`, `run`), `default-browser.ts` (`launchDetached`,
  `shellStart`), `open-external.ts` (`linkNotice`), `index.ts`

## Seen

Desktop 0.1.200 on Windows 11. From 21:43 UTC on 2026-12-14 the app's
`links.log` shows every start of the browser failing with `spawn EPERM`, and
`shell.openExternal` failing with "Access is denied. (0x5)". The game watcher
starts PowerShell (and `tasklist` as its fallback) the same way, so it saw no
running programs, and the game volume plugin did not react to a Steam game that
was running. Starts worked again by 23:27 UTC without a restart of the app.

## Cause

`spawn EPERM` is libuv's name for `CreateProcessW` failing with
`ERROR_ACCESS_DENIED`; the 0x5 from `ShellExecuteEx` is the same refusal. What
refused them was not proved. No update ran then (`perf.log` has no
`app-update` after 15:07 UTC), so it is not the version folder Squirrel
replaces, and Windows Defender's log has nothing at that minute. As in BUG-0071,
a security product acting on the app's process tree is the likeliest. The app
had no second try and said nothing: game detection failed silently on every
look.

## Fix

- Children are started from the user's home folder instead of the app's own
  version folder, which an update replaces and later deletes.
- A refused start (`EPERM`, `EACCES`, "Access is denied") of the browser, of
  the game watcher's PowerShell or of `tasklist` is tried once more with only
  the environment a Windows program needs (`freshEnvironment`), with the system
  folders first on its `Path`.
- When the second try is refused too:
  - a link shows the in-window notice with Copy link, now saying that Windows
    did not let Polaris start the browser, often because of an antivirus;
  - game detection shows a system notice once, "Game detection is paused", and
    a click on it opens the antivirus guide. It is said again only after a look
    worked in between. The watcher keeps trying on its own schedule and picks
    up again by itself once starts are allowed.
- A shell that could not start now fails that look at once instead of after
  the list timeout.

## Tests

`clients/desktop/test/main/spawn-guard.test.ts` (what counts as a refusal, the
fresh environment, the folder, said once per stretch), `launch-retry.test.ts`
(a refused browser start is tried once more and opens; a second refusal
rejects; a browser that started and turned the link down is not retried),
`game-detect.test.ts` (a refused shell is started again fresh and answers;
refused twice, "games" is reported once), `link-notice.test.ts` (the refusal
wording still carries the link to copy), `antivirus-help.test.ts` (the paused
notice and its guide).

## Not verified

The refusal itself was not reproduced, and none of this was run in the desktop
app on Windows. Whether a fresh environment gets past the refusal depends on
what refused it; if it was a security product, the notices are what changes for
the person.

## If it happens again

`links.log` shows two attempts per refused start now. If both are refused,
check the installed security products' logs for the app's executable at that
minute.
