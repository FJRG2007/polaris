# BUG-0101: A known NAS is refused as "not the device Polaris knows" after an update

- Area: Storage (followed NAS), network
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

Right after the update that shipped the LAN two-instances work, the uploads
screen said "Sign-in refused: UNAS-63F86E5350 answers at 192.168.1.221, and it
is not the device Polaris knows". The host's own neighbour table showed that
address under the remembered hardware address, and the name was the remembered
one.

## Cause

Two faults on one path.

- The mDNS responder image copied `responder.mjs address.mjs` by name
  (`dashboard/mdns/Dockerfile`). The same update added `naming.mjs` and imported
  it from `responder.mjs`, so the published responder could not start. That
  container is the only one on the host network, and the neighbour table is read
  through it (`storage-whereabouts/neighbours.ts`), so the table came back empty
  and silently.
- A UNAS spells its name into its SMB GUID, which is therefore not a hard fact
  (`guidIsName`). With no hardware address either, the verdict was "unknown",
  and `confirmBeforeCredentials` (`storage-whereabouts/follow.ts`) refused every
  verdict that was not "same" as a different device.

The remembered hardware address was never lost: it is still stored on the
connection. What was missing is the address seen now. Before every sign-in the
one stored is compared with the one the host's table shows for that IP at that
moment, and that live read is what the stopped responder took away. A stored
address is never trusted on its own, because an address can be handed to
another device at any time.

## Changed

- The responder image copies every `*.mjs`; a test walks the responder's local
  imports and fails when the image would not carry one
  (`test/build/mdns-image-files.test.ts`).
- "Unknown" is refused as `unverified`, with its own sentence on the uploads
  card, the bell and the Drive listing ("could not check that it is the device
  it knows"), and the same "This is my ..." button. No password is sent either
  way.
- A hard fact that changed under the same name while the other one could not be
  read is "unknown", not "different".
- An empty neighbour table logs why, at most once a minute.

## Not verified

The responder container itself was not started here (no containers on the
development machine). The fix is checked by the image-files test and the
storage tests.
