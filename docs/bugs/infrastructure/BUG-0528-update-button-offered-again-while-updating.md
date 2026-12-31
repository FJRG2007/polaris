# BUG-0528: The Update button came back while the update was running

- Area: Dashboard, updates
- Status: Fixed, watching
- Reported: 2026-12-31 (owner: two times out of three the update looks canceled and has to be pressed again)

## Seen

"Update now" showed "Updating..." with an empty log ("Waiting for the
updater..."), then the button came back. Pressing again started another updater:
three in one minute on one server.

## Cause

- The run was recorded only after the host had accepted it, which is after the
  copy of the database (up to a minute). A page loaded in that window had only
  the previous run's log to read, and offered the update again.
- Nothing refused a second start, and the host command removes the previous
  updater container, so a second press killed the run in progress.

## Changed

- The run is claimed with a compare-and-swap on its settings row before the
  copy; a press or the schedule during a run attaches to it
  (`runUpdateOnce`). It lets go when the start fails, the run ends, nothing is
  written within 5 minutes, or the log goes quiet for 10.
- The logs answer carries the run while it is active, and any page shows it as
  updating, with no button. A lost answer to the press keeps it updating.
