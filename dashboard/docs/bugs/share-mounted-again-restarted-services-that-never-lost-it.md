# A share mounted again restarted services that had never lost it

**Found:** October 2026. **Fixed in:** `dashboard/apps/web/src/lib/deploy-service.ts`,
`dashboard/apps/web/src/lib/deploy/nas-binding.ts`,
`dashboard/apps/web/src/lib/deploy/volume-watch.ts`,
`crates/polaris-hostd/src/deploy.rs`, `crates/polaris-hostd/src/handlers.rs`.
**Guarded by:** `dashboard/apps/web/test/deploy/nas-binding.test.ts`,
`dashboard/apps/web/test/deploy/nas-remount-restarts.test.ts`,
`dashboard/apps/web/test/deploy/volume-watch.test.ts`,
`crates/polaris-hostd/src/deploy.rs` (`a_nas_volume_on_an_unmounted_share_is_found`).

## What was seen

Every time a NAS share was mounted again on a machine, every running app bound
to it restarted and its owner was told it had just reconnected - even an app
that had never lost the mount and had been answering file reads the whole
time. An update that recreated the host daemon, or a session the kernel had
already reconnected by itself, was enough to trigger it: nothing about the
share or the app had actually failed.

## What it actually was

`restartAppsOnShare` runs whenever something re-establishes a connection's
mount - a deploy, Drive, or the boot reconcile calling `ensureMount` - and it
restarted every app bound to that `connectionId` unconditionally. That is the
right thing to do after the NAS genuinely went away: a container's bind
resolves once, at start, so a mount that died and came back under the same
path leaves every earlier container pointed at the dead one, with every file
on it answering "Host is down" until something restarts the container. But a
remount is not only raised by that. `ensureMount` also runs, and reports the
same "I just mounted it" outcome, when the host daemon itself was recreated
against a share that was never unmounted, or when the kernel had already
reconnected a dropped session on its own - and in both of those cases every
running container's existing bind is still the live one. Nothing told
`restartAppsOnShare` the difference, so it treated every remount as the first
kind.

## The fix

- `dashboard/apps/web/src/lib/deploy/nas-binding.ts` (new) adds `nasBinding`,
  which asks a running service - from inside it - where its own NAS volumes
  are bound, instead of assuming. `cat /proc/self/mountinfo` says whether each
  volume's mount path is on a network filesystem (`mountTypes`, `boundToShare`);
  `ls -d` on the paths says whether the share actually answers. It resolves to
  `"share"` (alive - leave it running), `"dead"` (answers like a mount that
  died: "Host is down", `ESTALE`, and the other spellings coreutils, busybox,
  and the kernel use for it), `"local"` (not a network filesystem at all - the
  service started before the share was mounted and is writing into a folder on
  the machine's own disk), or `"unknown"` (no `cat`/`ls` in the image, or the
  probe did not answer in time - a hard NFS mount that died hangs instead of
  failing). `mountTypes` also decodes the octal escapes the kernel writes into
  `mountinfo` for a path with a space or other special character in it.
- `restartAppsOnShare` calls `nasBinding` for each app before restarting it and
  skips the restart when the answer is `"share"`. An `"unknown"` answer is
  restarted, the same as every app was treated before this existed.
- `volume-watch.ts`'s periodic check (`answers`) is rewritten on the same
  helper, so it now also catches a service that is `"local"` or `"dead"` -
  started while the share was not mounted, or left bound to a mount that has
  since died - and stops it (`hold`) rather than leaving it writing to the
  machine's own disk or into a dead mount, which the old check (a plain `ls`
  against the mount) never looked for. It is started again, from the
  container's own state rather than from what was last said, only once every
  one of its NAS volumes is mounted and answering on that pass.
- A deploy is refused outright, rather than started onto an empty folder, when
  a NAS volume's share cannot be mounted at all: `buildAppPlan` in
  `deploy-service.ts` fails the deploy (unreachable device, a device that will
  not confirm it is the one the password belongs to, or a connection with no
  share configured) instead of silently deploying without the mount. `hostd`
  backs that check with its own, closer to the disk - `deploy_up` reads
  `/proc/self/mountinfo` and refuses (`409`) a spec whose "nas" volumes name a
  mount point the table does not list (`nas_mount_points`, `unmounted_points`
  in `deploy.rs`), so a container can never bind onto a bare directory on the
  host even if something upstream of the daemon did not catch it first.

## What stops it coming back

`nas-binding.test.ts` covers `mountTypes` (a stacked mount, and the escape
decoding) and `boundToShare`, and all four of `nasBinding`'s outcomes,
including a probe that hangs resolving to `"unknown"` rather than hanging the
caller. `nas-remount-restarts.test.ts` asserts a service still on a live mount
of the share is left running and never told anything, while one whose mount is
dead or whose volume is on the machine's own disk is restarted. The
`volume-watch.test.ts` cases for a service writing to the machine's own disk
assert it is held while away and started again, from the container's own
state, once every one of its shares answers. `deploy.rs`'s
`a_nas_volume_on_an_unmounted_share_is_found` covers `nas_mount_points` and
`unmounted_points` against a real `mountinfo` table.

## The general rule

A share being mounted again is evidence that the mount now exists, not that
every service bound to it needs restarting onto it - the two line up only
when the share had actually gone away. Whether a given service needs the new
mount depends on where its own bind already points, and only the service
itself can answer that from inside. Ask it before acting, on its behalf, on an
event that can be raised for reasons that have nothing to do with it.
