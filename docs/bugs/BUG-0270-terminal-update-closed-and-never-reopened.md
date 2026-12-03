# BUG-0270: Polaris Terminal closed for an update and the new version never opened

- Area: Terminal
- Status: Fixed, watching
- Reported: 2026-12-02 (owner, Windows, per-machine install in `C:\Program Files\PolarisTerminal`)

## Seen

Polaris Terminal 0.2026.11.30.11.53 offered 0.2026.12.02.19.10. After it was
accepted the app closed and nothing opened again: the uninstall key still said
0.2026.11.30.11.53 and no terminal process was running.

## Evidence

The terminal's own log (`%LOCALAPPDATA%\polaris\PolarisTerminal\data\logs`,
times in UTC), for each attempt:

```
23:36:13Z Checking for update on channel polaris-terminal.
23:36:14Z Downloading https://github.com/FJRG2007/polaris/releases/download/v0.2026.12.02.19.10.oss_00/PolarisTerminalSetup.exe to %TEMP%\.tmpv0.2026.12.02.19.10.oss_00-PolarisTerminalSetup.exe...
23:36:14Z Error downloading update HTTP status client error (404 Not Found) ...
23:36:19Z dispatching action for "root_view:close_window"
23:36:19Z No windows left, terminating app
```

- The same 404 at 23:36:36Z after the app was opened again. The release had been
  published at 23:35:55Z, which is why the check at 23:33Z offered nothing.
- No `pterm_update.log` exists, and every start logs `No autoupdate logs found`:
  Setup never ran, so nothing was installed and nothing could relaunch.
- The app was closed with the window's close button (`root_view:close_window`),
  not by the updater: an update relaunch logs `Terminating app for relaunch`.
- Windows Application log: no entry from Setup or the terminal. Restart Manager
  (which Inno Setup uses to close running apps) opened a session from 23:35:20Z
  to 23:35:52Z, and the terminal started at 23:35:52Z still reporting
  0.2026.11.30.11.53, so whatever ran then did not install 19.10, whose release
  only went public at 23:35:55Z. A second session, 23:51:58Z to 23:52:14Z, is
  the manual install below.
- At 23:52Z the uninstall key (HKLM) became 0.2026.12.02.19.10, from a manual
  install, and the terminal started three seconds later.

## Cause

One fault that happened, one that was waiting behind it, and one hardening.

1. **What happened.** 0.2026.11.30.11.53 builds the download address from the
   version without the `terminal-` tag prefix, so the installer is a 404 and
   never reaches the disk. That is BUG-0248, already fixed on main, but only
   after 0.2026.12.02.19.10 was tagged: 19.10 still has it, and the first
   release with the fix is 0.2026.12.02.23.30. An install on 19.10 or earlier
   needs one manual install of a later release.
2. **Waiting behind it: a per-machine install could never update.** The
   installer is `PrivilegesRequired=lowest`, and the updater ran it with
   `/DIR=C:\Program Files\...` and no install mode. Nothing made sure Setup asked
   for elevation, and if Setup was refused it - a declined UAC prompt, an
   installer that could not start - the app had already closed and nothing
   started it again.
3. **Hardening, not shown to have failed: the relaunch asked for a hidden
   window.** The `[Run]` entry that reopens the app had `runhidden`, which
   starts the program with `SW_HIDE`. Inno documents it for programs with no
   window of their own, and a GUI program that honours the show command it was
   started with opens with no window. It was not shown to do that here: the
   terminal started three seconds after the manual install at 23:52Z, most
   likely from that entry, and its window was used.

## Fix

- The installer owns the install mode, so every caller ends with one install.
  `UsePreviousPrivileges=yes` (Inno's default, now spelled out) makes Setup find
  this AppId's uninstall key and reuse its mode, asking for elevation for a
  per-machine install even when silent; with no previous install it is
  per-user. `InitializeSetup` refuses a forced `/CURRENTUSER` when a per-machine
  install exists, instead of adding a second per-user copy beside it. A caller
  such as the desktop app's installer runner passes neither `/ALLUSERS` nor
  `/CURRENTUSER`, and should expect a UAC prompt when the install is
  per-machine.
- `windows::installer_args` passes `/ALLUSERS` when this channel's uninstall key
  under HKLM names the install directory, and `/CURRENTUSER` when the HKCU one
  does. With `PrivilegesRequiredOverridesAllowed=dialog` both are accepted, and
  `/ALLUSERS` makes Setup ask for elevation. When neither names it, Setup decides
  by itself (`UsePreviousPrivileges`).
- The updater no longer gives up on the installer as soon as it is spawned. It
  passes `/startedmarker=<file>`; Setup writes the file once it reaches the
  install step, after the UAC prompt. If the installer exits without writing it,
  or two minutes pass, the installed version is started again (with the
  finish-update flag, so it does not hand its launch to the exiting process).
- If a background update reaches the install step and then fails,
  `DeinitializeSetup` starts the installed executable as the original user.
- The `[Run]` entry drops `runhidden`. `postinstall` already runs it as the
  original, unelevated user when Setup was elevated.

Prior art: VS Code (`build/win32/code.iss`) and Zed
(`crates/zed/resources/windows/zed.iss`) relaunch with `Flags: nowait
postinstall` and never `runhidden`. Inno Setup documents `/ALLUSERS` and
`/CURRENTUSER` (setup command line), `UsePreviousPrivileges`, and `postinstall`
defaulting to `runasoriginaluser`.

## Regression test

`clients/terminal/app/src/autoupdate/windows_tests.rs`: per-machine installs get
`/ALLUSERS`, per-user installs `/CURRENTUSER`, an unknown scope neither, the scope
comes from the hive that registered the directory (case and trailing backslash
ignored), and the app id matches the installer's uninstall key.

## Not verified

The installer was not compiled (no Inno Setup on the development machine) and
not run. The UAC prompt, the started marker, reopening after a declined prompt,
and the relaunch window were not exercised. The first real check is the first
update from a release that has this fix to the one after it, on a per-machine
install.

## If it happens again

Collect `%LOCALAPPDATA%\polaris\PolarisTerminal\data\logs\pterm_update.log` (or
`.log.reported`), the terminal's `polaris-terminal.log*` around the attempt (the
`Starting the installer for install scope` line shows the arguments), and
whether a UAC prompt appeared.
