---
id: BUG-0083
title: A NAS that renamed itself was refused as a stranger, and reported as unreachable
status: fixed-watching
area: storage
location: dashboard/apps/web/src/lib/storage-whereabouts/identity.ts
related:
  - dashboard/apps/web/src/lib/storage-whereabouts/follow.ts
  - dashboard/apps/web/src/lib/deploy/volume-watch.ts
  - dashboard/apps/web/src/lib/notifications/volume-events.ts
  - dashboard/apps/web/src/lib/storage-alert.ts
  - dashboard/apps/web/src/lib/storage-service.ts
  - dashboard/apps/web/src/app/(app)/admin/uploads/actions.ts
  - dashboard/apps/web/src/app/(app)/admin/uploads/network-card.tsx
  - dashboard/apps/web/test/storage/device-identity.test.ts
  - dashboard/apps/web/test/storage/storage-follows-device.test.ts
  - dashboard/apps/web/test/storage/sign-in-refused-notice.test.ts
  - dashboard/apps/web/test/deploy/volume-watch.test.ts
reported: 2026-11-29
fixed: 2026-11-29
fix_commit:
---

## What was seen

A deployed service (Orphion) announced "Polaris cannot reach UNAS Pro" for
its NAS volume, with no cause, twice: once when it happened, and again right
after a dashboard restart. At the same time Drive, profile avatars and every
other sign-in to that NAS were refused. Nothing else in Polaris said anything.

## What it actually was

The UNAS Pro at 192.168.1.221 renamed itself from `UNAS-PRO` back to its
factory name `UNAS-63F86E5350`. Same address, same hardware address
(`6c:63:f8:6e:53:50`, confirmed in the host's neighbour table), and the CIFS
mount itself stayed healthy.

The identity check was meant to rely on the hardware address. But the UNAS
fills its SMB server GUID with the ASCII of its own name ("unas-pro" ->
"unas-63f86e5350"), so the GUID changed with the name. `compareIdentity` treated
that GUID as hard evidence: one hard fact agreeing (MAC) and one disagreeing
(GUID) under a different name is "different", so the name-GUID overrode the
matching MAC. `confirmBeforeCredentials` logged "the device at 192.168.1.221 is
not the one this connection remembers (UNAS-63F86E5350); not signing in" and
threw `DeviceNotConfirmed`.

Then:

- `volume-watch.ts` caught every mount failure the same way and called it
  "unreachable" with cause null, though the device answered and the existing
  mount still read.
- What the watcher had announced was kept in memory only, so the restart
  announced it again.
- Polaris' own storage connection raised no notice at all: the only alert was
  the volume watch of a deployed app, and it said the wrong thing. Detection
  gap: a storage connection refusing to sign in was never Polaris' own news.

Impact: Drive, avatars and NAS sign-in refused from about 2026-11-28 23:31 UTC
until the identity was reset by hand at 2026-11-29 00:11 UTC.

## The fix

- `guidIsName` (identity.ts): a GUID whose bytes are printable text equal to
  the device's NetBIOS or DNS name (case-insensitive, cut at 16 bytes) is a
  name, not a hard fact - in `compareIdentity` and `canConfirm`. A matching MAC
  now decides "same".
- `confirmBeforeCredentials` marks a confirmed device that says something new
  about itself, and `rememberAfterSuccess` stores the new identity on the next
  success instead of waiting six hours.
- volume-watch: an identity refusal is not "unreachable". While the service's
  volumes still read, nothing is said; once they do not, the notice has its own
  cause (`not-confirmed`) naming what the device now calls itself (en-US/es-ES).
- volume-watch reads back the open `volume.down` notice for a service (two
  bounded reads on the `(type, actionRequired, id)` index) before announcing,
  once per service per process, so a restart does not repeat it.
- The storage connection itself now raises a notice to the administrators when
  it will not sign in (identity, password or unreachable), as a condition keyed
  `storage.signin:<id>`: one row per admin, rewritten across restarts, closed
  by the next successful sign-in, pointing at Uploads.
- Recovery with no terminal: on Uploads, the "different device" outcome offers
  "This is my <device>" (admin-only, as the action checks), which re-learns the
  device at the same address; and entering the password again in the
  connection's Drive settings at the same address forgets the identity so it is
  learned again once the password works.
- Drive says it in words: a listing refused because a different device answers
  at the storage's address no longer shows the connection's raw sentence. An
  administrator (the same check the confirm action makes) is told which device
  answers where and gets "This is my <device>", which runs the Uploads confirm
  action, signs in once and reads the folder again - or says it still will not
  sign in. Anybody else is told which administrators to ask, and nothing about
  the device.
- Uploads shows each followed storage's sign-in state (no problems / refused:
  different device / password rejected / not answering) right after a restart,
  read from the open `storage.signin:<id>` condition in one bounded read on the
  condition key index, instead of only after a search has run. Confirming the
  device there signs in at once, so the state shown is the new one.

## How it is kept from coming back

- device-identity.test.ts: the exact rename (name-GUID changed, MAC same) is
  "same"; a different MAC with a real GUID, or a different MAC copying the
  name-GUID, is still "different"; a name-GUID alone confirms nothing.
- storage-follows-device.test.ts: the rename is signed in to and its new name
  remembered at once; a different MAC is still refused; re-entering the
  password re-learns; "This is my device" re-learns from the screen.
- volume-watch.test.ts: an identity refusal with a reading mount says nothing;
  with a dead one it says `not-confirmed` with the device name; an outage open
  on the bell before a restart is not announced again, and its end still is.
- sign-in-refused-notice.test.ts: the connection's own notice, its cause, its
  language, one condition while it lasts, closed by a sign-in; the open
  condition read back per connection, newest first, empty on a failed read.
- listing-error.test.tsx: the Drive panel's confirm for an administrator (no raw
  text, the action called at the storage's address, the folder read again), the
  "still does not sign in" answer, the names to ask for anybody else, Spanish.
- network-storage-card.test.tsx: a refusal on screen with no search run, the
  confirm from it, one confirm when the last search also offers it, the
  password and not-answering states.

## Not exercised

Against a real UNAS and a running container: not here (no Docker on the
development machine). The live box was unblocked by hand at 00:11 UTC.
