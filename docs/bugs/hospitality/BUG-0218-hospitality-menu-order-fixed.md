# BUG-0218: Products and categories could not be put in an order of one's own

- Area: Hospitality; menu, order screen
- Status: Fixed
- Reported: 2026-12-01 (audit of what a bar hits on its first day)

## Seen

Categories and products showed in the order they were created. A bar that
added "Cervezas" last had it at the end of the category strip, and on the
order screen each category put its best sellers first, so tiles moved as sales
changed and staff could not tap by position.

## Cause

`HospitalityCategory.position` and `HospitalityProduct.position` existed and
were read in that order, but only creation ever wrote them (`Date.now()`).
The service grid sorted with `mostSoldFirst` whatever the position said.

## Changed

- Migration `20290125001500_hospitality_open_price_and_order`: additive
  `HospitalityCategory.handOrdered BOOLEAN NOT NULL DEFAULT false`, so every
  existing category keeps best sellers first.
- `src/lib/catalog.ts`: `orderCategories` and `orderProducts` write the
  positions in one parameterized `UPDATE ... FROM unnest(...) WITH ORDINALITY`
  (products scoped to their category); `orderProducts` also sets
  `handOrdered`. A product added meanwhile on another device keeps its place
  after them.
- `src/actions/catalog.ts`: `orderCategoriesAction`, `orderProductsAction`,
  zod-validated (unique ids), behind `hospitality.manage`.
- `src/screens/arrange-dialog.tsx`: "Arrange menu" in the menu's "...": pick
  Categories or a category's products, move rows with up and down buttons
  (touch-sized), "Best sellers first on the order screen" per category
  (turned off by moving a product), Save enabled only when something differs.
- `src/screens/service-screen.tsx`: a category with `handOrdered` keeps the
  manager's order on the order grid; the others still put best sellers first.

## Verified

- `apps/web/test/hospitality/lib/menu-order.test.ts`: one statement per list,
  values passed as parameters, the category flag written, duplicate ids
  refused.
- `apps/web/test/hospitality/screens/menu-staff-editing.test.tsx`: moving a
  product saves that category's order with `handOrdered: true`; moving a
  category and back leaves Save off.
- `apps/web/test/hospitality/migrations/open-price-order-migration.test.ts`.

## Not verified

- The SQL against PostgreSQL: Docker is not available on the development
  machine; the statement is checked for shape and parameters only.

## If it comes back

Order not kept on the order screen: check the category's `handOrdered` and
that the device's cached menu was refreshed (the live `menu` topic reloads
it).
