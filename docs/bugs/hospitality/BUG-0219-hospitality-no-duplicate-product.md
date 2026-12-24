# BUG-0219: A product could not be duplicated

- Area: Hospitality; menu editor
- Status: Fixed
- Reported: 2026-12-01 (audit of what a bar hits on its first day)

## Seen

Adding "Caña" and "Caña grande", or a wine by the glass and by the bottle,
meant typing every field again: price, tax, allergens, options, picture.

## Cause

The product editor had Save and Delete only; nothing copied a product.

## Changed

- `src/lib/catalog.ts`: `duplicateProduct` copies the saved product (category,
  price, tax, allergens, options, picture, station, hours, translations, set
  menu, open price) under the name given, with no scanner code (a scan must
  find one product), placed right after the original in its category.
- `src/actions/catalog.ts`: `duplicateProductAction`, zod-validated, behind
  `hospitality.manage`.
- `src/screens/menu-screen.tsx`: "Duplicate" next to Delete in the product
  editor. The name is `product.copyName` ("{name} (copy)" / "{name} (copia)"),
  shortened from the original's end when it would pass 120 characters. The
  editor then opens on the copy. With unsaved changes Duplicate waits for Save.

## Verified

- `apps/web/test/hospitality/lib/menu-order.test.ts`: the copy carries the
  fields, has no code, lands between the original and the next product (or
  after the last), and a missing product is refused.

## Not verified

- Venue price overrides and stock recipes are not copied; the copy starts at
  the menu price. Not exercised against a live database (no Docker here).

## If it comes back

A copy at the end of the category instead of next to the original: check the
original's `position` and the next product's.
