# BUG-0196: Hospitality's product editor drew Translations as a cramped "None" row and allergens as plain words

- Area: Hospitality, menu (product and category editors), service, kitchen, guest menu
- Status: Fixed
- Reported: 2026-12-01 (owner, the day a bar started using it)

## Seen

- The product editor's "Translations" line was a folded row with the label and
  "None" pushed to its two ends and nothing else: no explanation, no way to see
  how to add a language until it was opened, and a bare "None" for the empty
  case. It read as cheap next to the rest of the form.
- Allergens were the same fourteen words everywhere: plain pills in the editor
  (chosen ones only a faint primary tint), a comma list cut off on the menu
  tiles, and words only on the guests' allergy band and the "contains" warning.
  A waiter could not find "milk" at a glance.
- The category editor's color swatches were announced by their stored key
  ("slate"), and its image field said "Picture".

## Changed

- `dashboard/apps/hospitality/src/screens/allergen-icons.tsx`: one map for the
  fourteen allergens, picture and color (`ALLERGEN_ICON`, `ALLERGEN_TONE`), and
  the three ways they are drawn: `AllergenBadge` (picture and name, or the
  picture with the name as its label and tooltip), `AllergenIcons` (a dish's
  list) and `AllergenPicker` (toggle chips; a chosen one takes its color's fill,
  a firmer edge and a check mark). Pictures are Lucide icons (ISC), already
  shipped by the dashboard. Stored keys are unchanged.
- Used in the product editor and the guests' allergy dialog (picker), on menu
  tiles (pictures), on the guest menu and self-order lists (badges), on the
  guest menu's allergy filter (picker), and beside the words on the red allergy
  band (order panel, kitchen and expo tickets) and the "contains" warning on a
  dish.
- `dashboard/apps/hospitality/src/screens/translations-field.tsx`: Translations
  is a section like the recipe's, drawn with the design system's `SettingRow`: an
  icon, the title, what the menu shows with no translation (or how many
  languages there are), and an "Add translation" button that lists the missing
  languages with their flags. Each language has labeled fields.
- `dashboard/apps/hospitality/src/screens/menu-screen.tsx`: the allergens field
  says how many are marked; category swatches are named ("Gray", "Gris").
- Messages: `translations.empty`, `translations.add` ("Add translation"),
  `product.allergensHint`, `category.colors.*`; `category.image` is "Image".
- Test: `dashboard/apps/web/test/hospitality/screens/allergen-tones.test.tsx`
  (every allergen has a picture and a hue of its own, every pair measured
  against WCAG on both themes, and the editor renders the chips and the
  Translations section).
