# BUG-0399: Quick AI's answer never arrives in a Chromium browser, and nothing says why

- Area: Desktop
- Status: Fixed, watching
- Reported: 2026-12-15 (owner)
- Where: `clients/desktop/src/main/launcher-paste.ts` (`PASTE_SOURCE`),
  `game-detect.ts` (`WindowsLister.paste`, `front`, `maskAlt`), `launcher.ts`
  (`noteOpenedOver`, `pasteAnswer`), `plugins/type-text.ts`

## Seen

Desktop 0.1.201 on Windows 11. Quick AI in the launcher (Alt+Space, type,
Tab, then Enter on the answer to paste it) "does not work at all" over Comet, a
Chromium browser. Nothing appeared in the page and no message was shown.
`perf.log`, `links.log` and `startup.log` hold no line about the launcher: the
paste wrote nothing anywhere.

## Cause

Several faults, each enough to lose the paste, none of them visible:

- **Focus was left to Windows.** The paste hid the launcher and pressed Ctrl+V
  180 ms later. Nothing chose the window to go back to, nothing checked it was
  in front, and `keybd_event` reported "sent" whatever window got the keys.
- **The clipboard write was not awaited.** In Electron 44 `clipboard.writeText`
  returns a promise; the keys could be pressed before the answer was on the
  clipboard, pasting what was there before. The device buttons' `text` step
  (`type-text.ts`) had the same race.
- **The person's own keys were still down.** The Enter that asked for the paste
  (or Shift, Alt, the Windows key) could still be held when the browser came
  back: a repeated Enter submits the field, and Ctrl+V over Alt or Win is
  another shortcut.
- **A lone Alt moves a Chromium browser's focus to its menu button.** Alt goes
  down in the browser before Space reaches the launcher key; if Alt comes up
  there too, Chrome, Edge, Brave and Comet focus their toolbar menu, and a
  later paste lands on the button instead of the page.
- **The failure was said inside the hidden launcher.** The page's "Could not
  paste here" toast was drawn in a window that had just been put away.

Which one hit the owner's machine was not proved: nothing was logged. The
owner's settings also have game mode on, which lets go of Alt+Space whenever any
full-screen window is in front (a browser in F11 or a full-screen video
included). That is the setting's agreed behavior and was not changed.

## Fix

- One compiled call does the whole hand-back on Windows, so nothing slips in
  between its steps: it takes the window the launcher was opened over (looked
  at as the launcher comes up), or else the first ordinary window under the
  launcher; waits up to two seconds for Enter, Shift, Ctrl, Alt and Win to come
  up; brings the window back with its input attached to the window in front
  (Windows' foreground lock refuses it otherwise); checks it is in front; and
  sends Ctrl+V as one `SendInput` batch with scan codes.
- The launcher stays up until that window is in front again, then goes away.
- As the launcher key is pressed, a held Alt gets a press of the unassigned key
  0xE8 (what AutoHotkey does), so the browser never sees a lone Alt.
- The clipboard write is awaited, in the launcher and in `type-text.ts`.
- Any result but "sent" is a system notice that says what happened and that the
  answer is on the clipboard, and every paste writes
  `launcher-paste result=<result> ms=<ms>` to `perf.log`.

## Tests

- `clients/desktop/test/main/launcher-paste.test.ts`: results read from the
  shell, a message for every failure, the compiled source (one quoted line,
  64-bit `INPUT` size, keys only after the window is back and keys are up),
  handle arguments.
- `clients/desktop/test/main/game-detect.test.ts`: `paste` and `front` through
  a fake shell, compiled once per shell, a dead shell is `failed`.
- `clients/desktop/test/electron/quick-paste/main.ts`, the `quick-paste` job of
  `.github/workflows/desktop.yml` on `windows-latest`: real Chrome and Edge on a
  page with a focused text box, a window built like the launcher's over it, and
  the answer pasted back through the calls the launcher makes.

## Not verified

- Comet itself: it is not installed on the CI runner. Chrome and Edge are the
  same Chromium window and input code; Comet's own build was not run.
- The launcher module as a whole (its hotkey, the instance's search page) was
  not driven in CI; the harness calls the same functions it calls.
- A program running as administrator: Windows drops keys sent to it without
  saying so, so the paste can report "sent" there.

## If it comes back

`perf.log` lines `launcher-paste result=...`: `focus` means Windows refused the
switch, `held` keys were still down, `none` there was no window behind,
`unavailable` PowerShell could not compile the call.
