# BUG-0414: The first Wi-Fi network is refused by the controller

- Area: Router; UniFi; Host daemon
- Status: Fixed, watching
- Reported: 2026-12-17 (owner)
- Where: `dashboard/apps/web/src/lib/router/equipment/network-service.ts`
  (`wlanDefaults`, `applyToController`), `dashboard/apps/web/src/lib/router/equipment/unifi.ts`
  (`apGroups`, `userGroups`), `dashboard/apps/web/src/app/(app)/router/equipment/network-dialog.tsx`,
  `crates/polaris-hostd/src/packages.rs` (`Tool::Iproute`)

## Seen

Applying the first network with Wi-Fi reached the router, then said "the Wi-Fi
could not be updated on: UniFi". The screen also asked for the port to this
server although the server was plugged in behind the access point's port. The
Wi-Fi name stayed "Home automation" after the network was renamed.

## Cause

- The controller refuses a Wi-Fi network that names no group of access points
  (`api.err.ApGroupMissing`). Polaris copied the group from the controller's
  first Wi-Fi network, and on a controller with none of its own that is the
  hidden one it keeps for adopting devices, which names no group.
- The host daemon decided whether its network tool was installed by looking for
  `/usr/sbin/ip`. Alpine installs it on `/sbin/ip`, so every install counted as
  failed, the daemon never reported the server's MAC, and the port could not be
  found.
- The Wi-Fi name was filled from the network's name once, when the form opened.
- Saving the dialog only left a draft in the browser; a second Apply button
  below the list sent it. The draft was dropped whenever the plan under it
  changed, so the network vanished without being applied.

## Changed

- A new Wi-Fi network follows the groups of one that names them; on a controller
  without one it goes on the default group, every access point, with the
  default user group.
- The daemon recognises the tool by a file only the package installs.
- The Wi-Fi name is the network's name unless one is typed; the name shows as
  its placeholder.
- The dialog's button applies the network; only turning on VLAN filtering for
  the first time still asks first.
- A record id may also be a UUID, as the newest controllers give.

## Verified

- Vitest: `apps/web/test/router/equipment/networks-apply.test.ts` (fails without
  the change), `plan-draft.test.tsx` (save applies).
- `cargo test packages::` in `crates/polaris-hostd`.
- Not exercised against a real controller or MikroTik.

## Kept from happening again

- A controller's own hidden records (`attr_hidden_id`) are never used as the
  model for a new one; tests start from a controller with only its hidden Wi-Fi.
- A probe for a tool installed on first use must be a file only that package
  ships, never a path the base image already has under another name.
- A form's button does what it says: no change waits in the browser for a
  second button somewhere else on the page.
