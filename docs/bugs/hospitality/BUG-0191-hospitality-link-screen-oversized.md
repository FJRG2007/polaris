# BUG-0191: The device-link screen was oversized, the code overflowed its box, and copy buttons said "Copy"

- Area: Hospitality; linked devices
- Status: Fixed
- Reported: 2026-12-01 (owner)

## Seen

The screen a new device shows at `/hospitality-link` ("Link this device ...
TY7M-X87C ... Or scan it with a manager's phone ... The code changes every 10
minutes") was much bigger than it needed to be: a 2xl heading, the code at
`text-4xl`/`text-5xl` with `0.3em` letter spacing that did not fit its box on a
phone, a 176 px QR, and a card that looked unlike the rest of Polaris. There was
no way to copy the code. Elsewhere in Hospitality, the Devices tab's Addresses
list (Internet / Local network) had a "Copy" button with the word on every row,
and so did the public menu link, the receipt QR dialog and the purchase order.

## Cause

The link screen was drawn with custom one-off sizes instead of the design
system's card and type scale, and each copy action was a hand-rolled outline
button with a label, instead of Polaris' shared icon-only copy button
(`@polaris/ui` `CopyButton`, the one Deploy variables, API keys and share links
use).

## Changed

- `apps/hospitality/src/screens/device-screens.tsx`: the link screen is a
  standard `Card` (`CardHeader`/`CardBody`) at `max-w-md`, the sign-in page's
  heading size, the code in a bordered row at `font-mono text-xl` with the copy
  button beside it, and the QR at 148 px (the size of Polaris' QR sign-in) beside
  the code from `sm` up and below it on a phone. The 10-minute rotation and the
  reload on link are unchanged.
- `apps/hospitality/src/screens/copy-value.tsx`: the shared copy button at a
  hospitality button's size (and a finger's in touch mode).
- `lan-address.tsx`, `menu-link-panel.tsx`, `receipt-qr.tsx`,
  `stock-purchasing.tsx`: their "Copy" buttons are that icon-only button; the
  `copy`/`copied` messages they used are removed from both languages.

## Verified

- `test/hospitality/screens/device-link-qr.test.tsx`: the code is copied by an
  icon-only button and drawn at `text-xl`.
- `test/hospitality/screens/copy-actions.test.ts`: no Hospitality screen writes
  to the clipboard by hand or carries a "Copy" label, and every copy site uses
  the shared button.

## Not verified

- Rendering against a live server: Docker is not available on the development
  machine.

## Standard-view sweep (listed, not changed here)

Sizes in the Standard view that are larger than the rest of Polaris, outside the
Basic view and outside the screens meant to be read across a room (customer
display, calling screen, kiosk, kitchen and pass tickets, PIN pad):

- Switch rows at `min-h-14` (56 px) whatever the view: `venue-settings.tsx`
  (184, 201), `payment-settings.tsx` (140, 155), `menu-link-panel.tsx` (86),
  `self-order-settings.tsx` (104, 113), `check-customer.tsx` (289); price rows in
  `pricing-panel.tsx` (249, 250, 477).
- `till-screen.tsx` 513: the amount due at `text-4xl`.
- `reports-screen.tsx` 389: the headline figure at `text-3xl`.
- `service-screen.tsx` 1430: the pickup number at `text-6xl` inside the service
  screen.
