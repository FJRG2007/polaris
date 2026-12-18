# BUG-0425: A NAS that had not moved was refused because the neighbor table was read cut short

- Area: Storage (followed NAS), network
- Status: Fixed, watching
- Reported: 2026-12-18

## Seen

After BUG-0424 was fixed, the UNAS connection had its hardware address stored,
and the NAS kept the same address and name. Uploads still fell back to the server
with "UNAS Pro is not reachable", and the log repeated "could not tell whether
... is the one this connection remembers (nothing hard to compare)". Pressing
"This is my device" made it work again, for a while.

## Cause

The hardware address is read from the host's neighbor table, through an exec in
the mDNS responder whose output the host daemon cuts at 16 KB
(`EXEC_RUN_MAX_OUTPUT`). The read printed every line of `/proc/net/arp`,
incomplete ones included. Each sweep of a /24 (Places scanning every leg, a NAS
being searched for) leaves an incomplete entry for every silent address, so a
host with three networks held hundreds of them, and the output was cut well
before the NAS's line. The table came back without the NAS and without any
error, the hardware address could not be compared, and an unknown verdict is
refused. The same cut table fed the Router's discovery and network details.

## Changed

- `readNeighborTable` (`dashboard/apps/web/src/lib/storage-whereabouts/neighbors.ts`)
  drops incomplete entries inside the container and reads the complete ones in
  pages of 400 lines, each under the cut, until the total the read reports.
- A page that comes back without its total is treated as an unreadable table and
  logged, never used as a complete one.

## Guarded by

`dashboard/apps/web/test/storage/neighbor-table-pages.test.ts`: a device listed
after three swept /24s is found, more complete entries than one read holds are
paged through, a page always fits under the daemon's cut, and a cut page is
refused.
