# BUG-0526: The terminal downloaded an update and waited for a click

- Area: Terminal
- Status: Fixed, watching
- Reported: 2026-12-31 (owner: opening the terminal did not update it, it only showed a button)

## Seen

`terminal-v0.2026.12.24.19.02` showed "Update Polaris Terminal" and stayed on
that version however often it was closed and opened.

## Cause

- In that release the installer was run only by the button: the download was
  held in memory, and quitting set the update stage without starting anything.
- `terminal-v0.2026.12.30.22.41` added an install on the next launch
  (`autoupdate/pending.rs`), but on Windows quitting still did not install:
  `spawn_child_if_necessary` (`autoupdate/mod.rs`) ran the installer only for a
  requested relaunch.
- A cancelled quit left the stage at `Updating`, which hid the pill until the
  next check.

## Changed

- Windows: quitting installs the downloaded update with no window and without
  reopening the app (`/norelaunch=1`), retried on every quit until it takes.
- A per-machine install is left to the next launch, because it has to ask for
  elevation.
- Nothing restarts a running terminal: a restart loses shell state (variables,
  background jobs, remote logins) that restoring tabs cannot bring back.
- macOS already applied on quit, and the Linux AppImage is replaced as soon as
  it is downloaded. A Linux package install still needs the package manager.

## Still needs a click

A build at `12.24.19.02` or earlier cannot update itself: its own code only
runs the installer from the button. Press it once; later updates need nothing.
