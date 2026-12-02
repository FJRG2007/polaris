# BUG-0234: The hospitality app was never type-checked, and shipped eight type errors

- Area: Hospitality; CI
- Status: Fixed
- Reported: 2026-12-01 (agent run of the app's own typecheck)

## Seen

`tsc` over the hospitality app reported errors in paid-checks, print-notice,
printer-form, printers-panel, till-screen, invoice-book and catalog that CI had
never shown.

## Cause

The dashboard CI type-checks app bundles through
`apps/web/tsconfig.typecheck.json`, which listed game-servers and places but not
hospitality; nothing else checks its sources (the bundler strips types). Two of
the errors were visible at the bar:

- `print.slip.noDrawer` was missing from both catalogs, so a reprint, test page
  or Z report answered by a driver printer that cannot open a drawer showed the
  raw key.
- The "Print a test page" action on the toast after saving a printer returned
  nothing where the toast expects a promise of an error or null.

The rest: a "default" button variant that does not exist (the found printer
was not highlighted), an unused import, and an index the compiler could not
prove present.

## Changed

- `apps/web/tsconfig.typecheck.json`: includes `../hospitality/src` and
  `../hospitality/messages`.
- `messages/*/hospitality.json`: `print.slip.noDrawer` (en-US, es-ES).
- `src/screens/printers-panel.tsx`, `printer-form.tsx` (`primary`),
  `invoice-book.tsx`, `src/lib/catalog.ts`.
- `test/hospitality/screens/allergen-tones.test.tsx`: the palette lookup no
  longer indexes with a possibly missing match.

## Verified

- The `typecheck, lint, test` job on the pull request, which now covers the
  app.
