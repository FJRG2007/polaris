# BUG-0399: A recipient in the Mail composer showed only the contact's name, never the address it goes to

- Area: Mail
- Status: Fixed, watching
- Reported: 2026-12-15 (owner)
- Where: `dashboard/apps/web/src/app/(app)/mail/recipient-field.tsx`
  (`RecipientChip`)

## Seen

In the composer, a recipient picked from the suggestions became a chip in To
that read only the contact's name. Pointing at it showed nothing and clicking
it did nothing, so there was no way to see which address the message would be
sent to. Cc, Bcc, replies and forwards use the same field.

## Cause

The chip drew `core.addressName(entry)`, which is the name whenever there is
one. The address existed only as the `title` of the name's text, and the chip
itself was not interactive: the only control on it was the remove cross.

## Changed

- The chip draws the name and, beside it in the muted color, the address. The
  address is cut off before the name when space runs out. A chip with no name
  (or whose name is the address) draws the address alone.
- The full `Name <address>` is the chip's tooltip and its accessible name.
- The chip is a button. Clicking it, or Enter/Space when focused, opens a menu
  with the name and the full address, then Copy address, Edit and Remove. Edit
  puts the address back into the field as text and keeps the name if the same
  address is finished again; anything already typed in the field is kept aside
  and given back once that address is finished (or dropped if the field is
  cleared first). Backspace or Delete on a focused chip removes it.
- An address the field would not accept (one that arrived with a reply, a
  forward or a draft) is drawn in the danger color with a warning icon, and its
  tooltip and menu say it is not an email address.
- The remove cross stays where it was.

## Tests

`dashboard/apps/web/test/mail/recipient-chip-address.test.tsx`: the address is
drawn beside the name, a chip with no name is its address, the menu shows the
address with Copy, Edit and Remove and Copy writes the address, Edit turns the
chip back into text and keeps half-typed text through the edit, Backspace on a
focused chip removes it, and an invalid address is flagged.

## Not verified

Not looked at in a browser; the layout at narrow composer widths and the menu's
placement inside the docked composer were checked only in the code.

## If it happens again

Note which field (To, Cc, Bcc), whether the recipient came from a suggestion, a
typed address, a reply or a draft, and the composer's width.
