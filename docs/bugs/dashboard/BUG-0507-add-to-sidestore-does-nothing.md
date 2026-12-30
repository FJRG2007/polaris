# BUG-0507: "Add to SideStore" does nothing

- Area: Downloads
- Status: Fixed, watching
- Reported: 2026-12-30 (owner)
- Where: `dashboard/packages/ui/src/downloads/account/ios-files-offer.tsx`

## Seen

On a PC, Account > Downloads > Polaris for phones > iOS, pressing "Add to
SideStore" did nothing.

## Cause

The button was a plain `sidestore://source?url=` link (`altstore://` for
AltStore). Only an iPhone or iPad with the app installed handles it; every other
browser drops it without a word.

## Fix

Off iPhone and iPad the link is not drawn: a QR code of the Downloads page with
`?ios` is, which opens on the iPhone tab. The code carries the page and not the
app's scheme, so a phone without the app still lands somewhere. On an iPhone, if
the page is still on screen two seconds after the press, it says the app may not
be installed and links its install guide. "Get the IPA" stays.

## Guard

`dashboard/apps/web/test/account/downloads-ios-add-source.test.tsx`.

## Verified

jsdom tests only. Not tried on a real iPhone or iPad: whether Safari's own
"address is invalid" alert takes focus (which would hide the message), and the
camera scan, are unconfirmed.

## If it comes back

The device and browser, whether SideStore or AltStore is installed, and what the
screen showed after the press.
