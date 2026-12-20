# BUG-0201: The ticket footer was printed but could not be written

- Area: Hospitality; venue settings, tickets
- Status: Fixed
- Reported: 2026-12-01 (audit of what a bar hits on its first day)

## Seen

Every ticket prints the venue's footer under the totals (`footer()` in
`src/model/order-tickets.ts`: up to six lines, centered), the place a bar puts
"Gracias por su visita", its opening hours or "IVA incluido". No screen let the
owner write it, so it was always empty.

## Cause

`VenueSettingsDialog` sent `footer: v.footer` unchanged on every save and drew
no field for it. The server accepted up to 240 characters, while the printer
silently printed only the first six non-blank lines.

## Changed

- `src/screens/venue-settings.tsx`: a "Ticket footer" text box under "Name and
  ticket", with a hint that it prints at the bottom of every ticket in up to six
  lines and a character count; past six lines or 240 characters it says so and
  Save is held.
- `src/model/schemas.ts`: `normalFooter` stores the footer the way it prints
  (each line trimmed, blank lines dropped, Windows line ends read) and
  `footerFits` refuses more than six lines or 240 characters, instead of the
  ticket cutting it silently. The screen and the server use the same two
  functions.

## Verified

- `test/hospitality/screens/venue-settings-page.test.tsx`: the field starts from
  the stored footer, Save sends it normalized, and seven lines show the limit and
  hold Save.
- `test/hospitality/model/venue-name-footer.test.ts`: normalization and the six
  line and 240 character limits on the server schema.

## Not verified

- A footer printed on a real printer: no printer here. Printing it was already
  covered by `test/hospitality/model/order-tickets.test.ts`.
- A footer stored before this with more than six lines (only possible through a
  direct database write) now has to be shortened before the settings can be
  saved again; the field says so.

## If it comes back

Compare the stored `footer` with what the ticket shows: the ticket prints its
non-blank lines, up to six.
