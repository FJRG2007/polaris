# BUG-0399: Quick AI's answer never arrives in a Chromium browser, and nothing says why

- Area: Desktop
- Status: Fixed, watching
- Reported: 2026-12-15 (owner)
- Where: `clients/desktop/src/main/launcher-paste.ts` (`PASTE_SOURCE`),
  `game-detect.ts` (`WindowsLister.paste`, `front`), `launcher.ts`
  (`noteOpenedOver`, `pasteAnswer`), `plugins/type-text.ts`

## Seen

Desktop 0.1.201 on Windows 11. Quick AI in the launcher (Alt+Space, type,
Tab, then Enter on the answer to paste it) "does not work at all" over Comet, a
Chromium browser. Nothing appeared in the page and no message was shown.
`perf.log`, `links.log` and `startup.log` hold no line about the launcher: the
paste wrote nothing anywhere.

## Cause

- **Focus was left to Windows.** The paste hid the launcher and pressed Ctrl+V
  180 ms later. Nothing chose the window to go back to and nothing checked it
  was in front. On a real Windows desktop (the CI job below) that old sequence
  never reached Chrome or Edge: after the hide, Windows still named the hidden
  launcher as the window in front, so the keys went to it. `keybd_event`
  reported "sent" either way.
- **The failure was said inside the hidden launcher.** The page's "Could not
  paste here" toast was drawn in a window that had just been put away, so the
  person saw nothing at all.
- **The clipboard write was not awaited.** In Electron 44
  `clipboard.writeText` returns a promise; the keys could be pressed before the
  answer was on the clipboard. The device buttons' `text` step
  (`type-text.ts`) had the same race.
- **The person's own keys could still be down.** The Enter that asked for the
  paste could still be held when the browser came back, and a repeated Enter
  submits the field; Ctrl+V over Alt or Win is another shortcut.

The owner's settings also have game mode on, which lets go of Alt+Space
whenever any full-screen window is in front (a browser in F11 or a full-screen
video included). That is the setting's agreed behavior and was not changed.

## Fix

- As the launcher key is pressed, the window in front is looked at before the
  launcher shows (at most 150 ms; the call is compiled when the launcher warms
  up), so the paste knows where it came from. Nothing is pressed before the
  show: a key sent then takes away the foreground right the hotkey gives, and
  an Alt mask sent there in CI let the launcher come up behind the browser now and then.
- One compiled call does the hand-back: the window the launcher opened over,
  or else the first ordinary window under the launcher; waits up to two seconds
  for Enter, Shift, Ctrl, Alt and Win to come up; brings the window back with
  its input attached to the window in front (Windows' foreground lock refuses
  it otherwise); checks it is in front; and sends Ctrl+V as one `SendInput`
  batch with scan codes. The launcher stays up until then.
- The clipboard write is awaited, in the launcher and in `type-text.ts`.
- Any result but "sent" is a system notice that says what happened and that the
  answer is on the clipboard, and every paste writes
  `launcher-paste result=<result> ms=<ms>` to `perf.log`.

## Tests

- `clients/desktop/test/main/launcher-paste.test.ts`: results read from the
  shell, a message for every failure, the compiled source (one quoted line,
  64-bit `INPUT` size, keys only after the window is back and keys are up),
  handle arguments, the look before the show (and the show when it is slow or
  fails).
- `clients/desktop/test/main/game-detect.test.ts`: `paste` and `front` through
  a fake shell, compiled once per shell, a dead shell is `failed`.
- `clients/desktop/test/main/launcher-warm.test.ts`: the launcher's own tests
  with the look before the show.
- `clients/desktop/test/electron/quick-paste/main.ts`, the `quick-paste` job of
  `.github/workflows/desktop.yml` on `windows-latest`: real Chrome and Edge on a
  page with a focused text box; Alt+Space pressed key by key and held with
  `globalShortcut` as the app holds it; a window built like the launcher's
  comes up through `openLauncherOver`; the answer goes back through
  `WindowsLister.paste`. Passes for both browsers: the window found with and
  without the look, Enter still held (no extra line), Alt let go at once. The
  old hide-then-Ctrl+V is run too and lands in neither.

## Not verified

- Comet itself: it is not installed on the CI runner. Chrome and Edge share
  Chromium's window and input code with it; Comet's own build was not run, nor
  were Brave, Vivaldi, Opera or Arc.
- The launcher module as a whole (the instance's search page, Quick AI's
  stream) was not driven in CI; the harness calls the same functions it calls.
- A program running as administrator: Windows drops keys sent to it without
  saying so, so the paste can report "sent" there.

## If it comes back

`perf.log` lines `launcher-paste result=...`: `focus` means Windows refused the
switch, `held` keys were still down, `none` there was no window behind,
`unavailable` PowerShell could not compile the call.
