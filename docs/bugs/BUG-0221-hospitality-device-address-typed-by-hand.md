# BUG-0221: A new handheld had to have the venue's address typed into it

- Area: Hospitality; devices
- Status: Fixed
- Reported: 2026-12-01 (owner)

## Seen

Setting up a new waiter handheld, till or kitchen screen means opening the
link page (`/hospitality-link`) on it. The Devices tab listed the internet
address and the local-network ones only as text with a copy button, and a copy
on the manager's screen does not reach the new device: somebody had to type a
long address into the device's browser by hand.

## Cause

`screens/lan-address.tsx` drew each address as text only. The link page itself
shows a QR for the manager's phone, but nothing went the other way.

## Changed

- `screens/lan-address.tsx`: each address row has a QR button beside the copy
  button. It opens a dialog with a QR of `<address>/hospitality-link`, the
  address with its copy button, and, for an address only the venue certificate
  vouches for (a private IP or `.local` name), the certificate hint and its
  download. The internet address always gets one; a local address that answers
  as another server, or not at all, gets none. The row keeps its "Trust the
  certificate to check" label. The QR is the host's `QRCodeSVG`, the one the
  link page, card and receipt QRs use; no new dependency.
- `messages/*/hospitality.json` (en-US, es-ES): `lan.qr`, `lan.qrHint`.

## Verified

- `test/hospitality/screens/lan-address-qr.test.tsx`: the internet address's
  QR carries its link page and no certificate step; a venue-certificate address
  keeps the certificate label in its row and the hint and download beside its
  QR; an address another server answers on has no QR.

## Not verified

- Scanning the QR with a real device's camera: no device was used on the
  development machine.

## If it comes back

A Devices tab with no QR beside an address: the test above fails.
