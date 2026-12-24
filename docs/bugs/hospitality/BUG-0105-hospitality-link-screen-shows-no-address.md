# BUG-0105: The Devices tab of Hospitality shows no address to open on a device

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

On the Devices tab of Hospitality (2026-11-29) nothing said which address to
open on the handheld, terminal or kitchen screen. There was the code field and
the empty list, and no address at all.

## Cause

`LanAddressPanel` (`dashboard/apps/hospitality/src/screens/lan-address.tsx`)
listed only the server's LAN origins from `/api/instance`, and returned nothing
when there were none. The internet address - the Polaris domain - was never
shown, so on an instance whose LAN address is not published (or a venue
linking over the internet) the panel disappeared whole.

## Changed

- The panel always shows the internet address first, the Polaris domain from
  `/api/instance` (`internetOrigin()` in `model/lan-address.ts`), then each LAN
  address with its live check.
- A LAN address is proven to be this same Polaris with the instance's signed
  challenge (`verifyAlternate` from `@polaris/core/instance-fallback`, the
  check the extension, desktop and Stream Deck use), not just reached.
- A device opened on the internet address moves to a proven LAN address on its
  own, right after it opens and with nothing waiting in its offline queue:
  before linking by a plain redirect, after linking with a one-use carry in the
  URL fragment (`startCarry`/`redeemCarry` in `lib/devices.ts`), so it is never
  linked twice. The old "Use local address" button is gone.
- The `lan-<ip>.<domain>` name counts as a LAN address, tried last (it needs
  public DNS).

## Verified

- `test/hospitality/screens/devices-screen.test.tsx`: renders the tab with an
  instance that lists only its public domain and finds
  `https://polaris.example.com/hospitality-link`, light and dark.
- `test/hospitality/model/lan-address.test.ts`: `internetOrigin()` and the
  order of LAN addresses.

## Not verified

The automatic move on a real device on the venue network, and the carry
redeemed on a real LAN origin, need a device and a running server.

## If it comes back

What `/api/instance` answers on that instance (its `addresses`), and the
address the device was opened on.
