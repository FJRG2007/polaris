# BUG-0106: A device linked on the Devices tab only shows in the list after a reload

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

After typing a device's code on the Devices tab, the device opened its work
screen but the list still said "No linked devices" until the page was
reloaded; a device unlinked from another tab stayed listed the same way.

## Cause

The device is only made when it collects its token on its next poll
(`pollLink` in `dashboard/apps/hospitality/src/lib/devices.ts`), after the
approval answered. The tab read the list once after approving - before the
device existed - and nothing told it about the poll, the rename or the
unlink: the live channel had no device topic.

## Changed

- `pollLink`, rename, role change and unlink publish a `devices` change on
  the venue's live channel (`lib/live.ts`); the stream lets it through even to
  the admin who made it, so their other tabs follow.
- The Devices tab listens with `useHospitalityLive(venue, load, ["devices"])`;
  every other screen ignores that topic (`framesFor` in `live-client.tsx`).
- The list is drawn as the table the account sessions and API keys pages use
  (bordered, `settingType`, an empty row inside the table), with the role,
  last seen and linked columns and a row menu.

## Verified

`test/hospitality/screens/devices-screen.test.tsx`: an empty table, then a
`devices` frame on the venue's channel, then the new device's row, with no
reload - light and dark.

## Not verified

The frame from a real poll over a running server.
