# BUG-0405: A device renamed in its maker's app kept its old name in Places

- Area: Places, Devices
- Status: Fixed, watching
- Reported: 2026-12-16 (owner)
- Where: `dashboard/apps/places/src/lib/devices.ts`, `dashboard/apps/places/src/lib/device-names.ts`

## Seen

New devices added in the Tuya app appeared in Places. After they were renamed in
Tuya, Places kept showing the names they were first imported with.

## Cause

Every connection (Tuya, LG ThinQ, Nuki, Hue, Shelly, Tapo, SwitchBot, Matter,
Home Assistant, ...) is read by the one sync in `syncAccount`, which upserted
the row without ever touching `name` on update: the name was only written on
create. That was deliberate, so a rename made in Places is not put back every
minute, but it also meant a rename at the source could never arrive. The row
did not record which name was the maker's and which one somebody typed here, so
the two could not be told apart.

## Fix

`PlaceDevice.sourceName` (additive, nullable) keeps the maker's name as of the
last sync. `followSourceName` (`device-names.ts`) decides on each sync:

- shown name equals the stored source name: never renamed here, takes the new
  source name;
- shown name differs: set here, kept; only the stored source name moves on;
- blank source name: nothing changes.

Renaming in Places pins the previous name as the source name first
(`renamedHere`), so a rename made before the first sync after the update is not
mistaken for the maker's.

Existing rows have no source name. Their first sync adopts the maker's current
name, on the reading that an unrecorded name is the one first imported. A row
renamed in Places before this fix cannot be told apart from one renamed at the
source and takes the maker's name once; after that the rule above holds.

## Guard

`test/home/device-handover.test.ts` ("a name changed at the source"): follows
the source, keeps a name set here, keeps a rename on a legacy row, adopts once
on a legacy row, never blanks.
