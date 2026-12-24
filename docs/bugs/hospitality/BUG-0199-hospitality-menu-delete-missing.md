# BUG-0199: Hospitality had no way to delete a product or a category

- Area: Hospitality; menu
- Status: Fixed
- Reported: 2026-12-01 (audit of what a bar hits on its first day)

## Seen

The menu screen let a manager add and edit products and categories but never
remove one. A venue that started from the sample menu (about thirty products in
a handful of categories) could not take any of it off; a product discontinued
later stayed on every device for good.

## Cause

`deleteProductAction` and `deleteCategoryAction` (`src/actions/catalog.ts`)
existed and checked `hospitality.manage`, but no screen called them. The server
side refused a category that still held products and deleted a product with no
check at all, so a dish a set menu offered could be deleted and leave that set
menu offering a dish that no longer existed.

## Changed

- `src/screens/menu-screen.tsx`: the product and the category editors carry a
  Delete button (a manager's only: a waiter never opens an editor). It closes
  the editor and asks in `ConfirmDeleteDialog`; a product is asked plainly, a
  category with products says how many go with it and asks for its name typed.
  The delete is optimistic: the product (or the category and its products)
  leaves the screen at once and comes back where it was if the server refuses,
  with the server's reason in a toast.
- A dish a set menu still offers cannot be deleted: the dialog names the set
  menu and holds the button (`setMenusOffering`, `src/model/set-menus.ts`), and
  the server refuses it as well (`menu.inSetMenu`).
- `src/lib/catalog.ts`: `deleteProduct` refuses a dish a set menu offers;
  `deleteCategory` takes `withProducts` and, when set, deletes the category and
  its products in one transaction. Without it a category with products is still
  refused, so an older screen never deletes products it did not name
  (`categoryDeleteInput`, `src/model/schemas.ts`).
- An open check is unaffected: its lines carry their own name, price and tax,
  and every later read of them by product id already tolerates a missing one.
- The sample menu: removed one category at a time with "Delete with N
  products". A single "remove the sample menu" action was not added: nothing
  marks which products came from the sample, and deleting by name could take a
  product the owner made.

## Verified

- `test/hospitality/screens/menu-delete.test.tsx` (the real screen): the editor
  closes and one confirmation opens; the product is gone before the server
  answers; a refusal puts it back and shows the reason; a dish a set menu
  offers is blocked with the set menu's name; a category with a product needs
  its name typed and sends `withProducts: true`; a waiter is offered no delete.
- `test/hospitality/lib/menu-delete.test.ts`: the server deletes a product,
  refuses a dish a set menu offers, refuses a category with products unless
  asked, deletes both in one transaction when asked, and refuses when a set menu
  elsewhere offers one of them.

## Not verified

- Against a real database: the transaction and the `setMenu IS NOT NULL` read
  run on an in-memory stand-in. Docker is not available on the development
  machine.

## If it comes back

A delete that "comes back": the toast carries the server's reason. A delete
that is not offered: check the person has `hospitality.manage`.
