# BUG-0220: No product could be priced at the moment of sale ("Varios")

- Area: Hospitality; menu editor, order screen
- Status: Fixed
- Reported: 2026-12-01 (audit of what a bar hits on its first day)

## Seen

Bars ring up items with no fixed price under "Varios". Every product had a
fixed price, so staff created throwaway products or used a wrong one and
discounted it.

## Cause

There was no such kind of product, and `addLines` always took the price from
the menu (rightly never from the device).

## Changed

- Migration `20290125001500_hospitality_open_price_and_order`: additive
  `HospitalityProduct.openPrice BOOLEAN NOT NULL DEFAULT false`.
- `src/model/schemas.ts`: `openPrice` optional on `productInput` (left out by
  an older screen or the API keeps it); `src/lib/catalog.ts` never sets it on a
  set menu.
- `src/model/order-schemas.ts`: a line may carry `price` (integer cents,
  0-10,000,000). `src/lib/orders.ts` uses it only for an `openPrice` product,
  refuses such a line without one (`orders.openPriceNeeded`, by name), and
  ignores it for every other product.
- `src/lib/pricing.ts`: moving a check to another area keeps the typed amount;
  only the area's surcharge can change.
- `src/lib/public-menu.ts`, `src/lib/self-order.ts`, `src/model/self-order.ts`:
  the guest menu, table QR and kiosk never show or accept it.
- `src/screens/menu-screen.tsx`: "Price set at sale" in the product editor
  (the price field gives way); the tile reads "Price at sale".
- `src/screens/order-dialogs.tsx`: `OpenPriceDialog`, a keypad that shifts
  digits in like a register (1, 2, 5, 0 = 12.50), also typed from a keyboard;
  Add is off at 0. `src/screens/service-screen.tsx` asks it on tap or scan,
  then any options, sends the amount with the line (also through the offline
  queue), lets the amount be changed by tapping it before sending, and "Same
  again" repeats the amount typed last time.

## Verified

- `apps/web/test/hospitality/lib/open-price.test.ts`: the typed amount is the
  line's price, a missing amount is refused by name, an ordinary product
  ignores a device's price, the amount is validated.
- `apps/web/test/hospitality/model/open-price.test.ts`: keypad digits, the
  draft's price, "Same again", never self-orderable, the flag kept by older
  saves.
- `apps/web/test/hospitality/screens/menu-staff-editing.test.tsx`: the keypad
  by tap and by keyboard.

## Not verified

- On a live till with a printer: Docker is not available on the development
  machine.

## If it comes back

"needs an amount" on a round: a device still on a page from before this change
sends no `price`; reloading the page fixes it.
