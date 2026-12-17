# BUG-0200: The venue's name could not be changed, and "Mi local" printed on every ticket

- Area: Hospitality; venue settings, tickets
- Status: Fixed
- Reported: 2026-12-01 (audit of what a bar hits on its first day)

## Seen

The first-run setup creates the venue as "Mi local" (es-ES) or its English
counterpart. That name heads every ticket, bill and invoice, the guest menu and
the self-order page, and no screen let the owner change it.

## Cause

`VenueSettingsDialog` (`src/screens/venue-settings.tsx`) sent `name: v.name`, the
name it was opened with, on every save, and drew no field for it. The server
schema (`venueInput.name`, trimmed, 1 to 80 characters) already accepted a new
one.

## Changed

- `src/screens/venue-settings.tsx`: a required "Venue name" field at the top of
  the settings, under "Name and ticket", with a line saying it prints on every
  ticket. Save is held while it is empty; the name is sent trimmed and validated
  again by `venueInput`.
- The same settings are now also a page in the rail (BUG-0202).

## Verified

- `test/hospitality/screens/venue-settings-page.test.tsx`: the field starts from
  the venue's name, Save sends it trimmed, and an empty name holds Save.
- `test/hospitality/model/venue-name-footer.test.ts`: the schema trims the name
  and refuses an empty one or one over 80 characters.

## Not verified

- A printed ticket on a real printer with the new name: no printer here. The
  ticket builders already read the venue's stored name (`order-tickets.ts`).

## If it comes back

Check what `saveVenueAction` received: the screen sends `name` from the field.
