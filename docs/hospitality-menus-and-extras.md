# Hospitality: menus, packs and extras

What bars and restaurants sell beyond a plain dish - buffet libre, set menus of
every kind, combos, portions - and the extras on a dish ("burger 5 EUR, extra
meat or egg +1 EUR"). Covered/missing against the POS systems venues compare us
with, and where each piece lives in the code.

## Prior art

Sourced from the vendors' public documentation (December 2026):

- **Toast** - modifier groups with options; the same option chosen several
  times ("multiple modifier selection", up to 24 per option); free modifiers
  listed first; nested modifiers (a modifier with its own group, any depth);
  pre-modifiers ("NO", "EXTRA") as text prefixes; groups shared across items;
  prix fixe and "you pick two" built from groups.
  [Modifier groups](https://support.toasttab.com/article/Creating-Modifier-Groups-and-Modifiers-1492803987509),
  [multiple selection](https://support.toasttab.com/en/article/Duplicate-Modifiers-in-Online-Ordering),
  [nested modifiers](https://support.toasttab.com/en/article/Building-Nested-Modifiers),
  [instructions and pre-modifiers (API)](https://doc.toasttab.com/doc/devguide/apiSpecifyingModifiersAndInstructions.html),
  [prix fixe](https://support.toasttab.com/es-US/article/Setting-Up-a-Prix-Fixe-Menu).
- **Square for Restaurants** - modifier sets applied to many items at once;
  "Allow multiple quantities of a single modifier"; combos.
  [Modifiers](https://squareup.com/help/us/en/article/6426-modifiers-and-categories-with-square-for-restaurants),
  [allow_quantities (API)](https://developer.squareup.com/docs/catalog-api/enable-modifiers-on-items),
  [combos](https://squareup.com/help/us/es/article/8558-create-and-sell-combos).
- **Lightspeed, Revo XEF, Last.app** - no public documentation of buffet,
  rounds or modifier details was found; not used as a reference for any row
  below. Revo's public page only describes it as a hospitality POS.

## Matrix

| Need | Before | Now | Where |
| --- | --- | --- | --- |
| Extras with a price ("egg +1") | covered | covered | `model/modifiers.ts` |
| Sizes, raciones / media racion / tapa | sizes only | covered: Portions preset (Tapa, Half, Full) | `screens/modifier-editor.tsx` |
| Same extra more than once (double meat x2) | missing | covered: group `repeat`, -/+ on the till, `2x` on tickets | `model/modifiers.ts` `stepModifier` |
| "Sin X" removals on the kitchen ticket | missing | covered: option `remove`, always free, printed "No onion" / "Sin cebolla", left off the guest's bill | `stationLabels`, `model/order-tickets.ts` |
| First N free, then charged | missing | covered: group `free`, in the order tapped | `chooseModifiers` |
| Shared groups reused across products | missing | covered: `HospitalityModifierSet`, Settings > Menus and extras, chips in the product dialog | `lib/modifier-sets.ts`, `screens/extras-panel.tsx` |
| Option made at another station | missing | covered: option `station`; a free line of its own at that station, tied to the dish (fires, seats, voids with it); deterministic id so a replay adds it once | `lib/orders.ts` `optionRows`, `childId` |
| Nested options (cooking point inside "Beef") | missing | covered: group `when` = option id; opens only after it, loops never open, taking the option off takes the group off | `openGroups` |
| Option sold out (86) | missing | covered: per venue (`HospitalityVenue.soldOutOptions`), Settings > Menus and extras switch, grayed on the till, refused by name on the server | `setOptionSoldOut` |
| Option stock / recipe deduction | partial (by name, once) | covered: by option id, times its count; shared-group options listed and saved on the recipe screen | `model/stock.ts` `consumption`, `lib/stock.ts` `allOptionsOf` |
| Allergens per option | missing | covered: option `allergens`, editor picker | `optionAllergens` |
| Option price per area / venue | missing | covered: venues and areas in the product dialog (area wins over venue); a check moved to another area reprices its options too, keeping free picks free | `optionPrice`, `repriceChosen`, `previewReprice` |
| Buffet libre per person | missing | covered: product `buffet`, base price + tiers (kids, senior) as a required price choice | `model/buffet.ts` |
| Buffet time limit | missing | covered: minutes from the first line, countdown on the check, rounds refused after | `minutesLeft` |
| Drinks included or not | missing | covered: flag shown on the check; drinks in rounds by including their category | buffet `drinksIncluded`, `categoryIds` |
| All-you-can-eat rounds, per-round limit | missing | covered: dishes per person per round, max rounds, minutes between rounds, checked under the check's lock | `checkRound`, `addBuffetRound` |
| Leftovers (waste) charge | missing | covered: charge per piece, one line, served | `addBuffetWaste` |
| Set menu / menu del dia | covered | covered | `model/set-menus.ts` |
| Daily menu days/hours, auto on/off | covered (product schedule) | covered | `model/availability.ts` |
| Rotating dishes per day | missing | covered: dish `days` in a course; picker and server offer only today's | `offeredOn` |
| Weekday vs weekend price | missing | covered: product `dayPrices` (days, from/to, price); first rule that holds replaces the menu price; venue/area overrides still win | `model/menu-days.ts` |
| Packs / combos (burger + side + drink, swap with supplement) | covered as a set menu | covered, kind "Combo" | `SET_KINDS` |
| "Hazlo menu" upsell at the till | missing | covered: product `upsellId`; "Make it a meal +X" on the draft line opens the combo with the product already chosen | `upsellFor` |
| Tasting menu with pairing | partial (no add-ons) | covered: kind "Tasting"; the set menu's own groups (pairing) priced on it | `lib/orders.ts` `setRows` |
| Group / event menus | missing | covered: kind "Group", `minQuantity` refused below it | `setMenu.refused.minimum` |
| Kids menu | as any set menu | covered, kind "Kids menu" | `SET_KINDS` |

## Rules kept

- Money is integer cents and every price comes from the server
  (`chooseModifiers`, `chooseSet`, `checkRound` with the stored catalog); the
  device only sends option ids, picks and quantities.
- Additive migration `20290202001100_hospitality_menus_extras` (reverse in
  its header). Every new field is optional in the JSON schemas, so groups,
  set menus and lines saved before read exactly as they did.
- Offline: drafts, the option picker and "Make it a meal" work on the cached
  menu and go through the existing offline queue. A buffet round and a
  leftovers charge need the server (the limits are checked there); refused or
  unreachable, the dialog keeps what was chosen, and the line ids make a retry
  add it once.

## Guest ordering (QR)

- Buffets and products with shared groups are offered to the guest: the
  phone gets the till's groups (the buffet's price per person, own and
  shared groups) with options priced where the table is, sold-out options
  left out, and only the groups open for what is chosen. The server checks
  the round with the same groups, prices and sold-out list.
- The guest menu (QR and the public menu link) shows the price by day and
  hour the round will be charged; a venue's own price still wins.
- Buffet rounds stay with the waiter (their limits are checked on the
  server under the check's lock); a guest cannot repeat an option (x2) from
  the phone, only toggle it.

## Offline

- Buffet rounds with no connection go to the device's offline queue under the
  ids the dialog made, so the replay adds the round once (2026-12-04; tested in
  `buffet-round-offline`). A server that answers and refuses (too soon, over
  the limit) keeps the choice in the dialog to fix.
