# BUG-0482: LG speakers were still not in Places

- Area: Places
- Status: Fixed, not verified end to end
- Reported: 2026-12-26 (owner), after BUG-0466 and BUG-0478
- Where: `dashboard/apps/places/src/lib/speaker-adopt.ts`

## Seen

Six LG Sound Suite units were on the network and none was in Places.

## Cause

Speakers were only offered, one press each, on the Accounts tab and in the
connect dialog. No LG speaker connection had ever been made. All six answered
LG's local protocol on TCP 9741 from the dashboard's container.

## Changed

- With a working LG ThinQ connection, speakers found on the network are added
  by themselves, looked for at most every half hour after a device sync. Each is
  added once: one that is removed stays removed.
- A found speaker carries its MAC, so one already connected by MAC is not
  offered again.

## Verified

Unit tests; a read-only query of the six units on 9741. The automatic adding has
not run against them.

## Also seen

The second LG ThinQ connection, refused and empty, is offered for deletion
(BUG-0478) and is left for the owner to delete.
