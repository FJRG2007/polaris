# BUG-0245: "New venue" did not look or sit like every other picker's "New ..." entry

- Area: Hospitality; shared UI (pickers)
- Status: Fixed
- Reported: 2026-12-02 (owner)

## Seen

In the venue picker in the app bar, "New venue" was the first entry, above the
venues, and had no icon. In Deploy's project and environment pickers "New
project" and "New environment" are the last entry and carry a +.

## Cause

There was no shared "New ..." entry. Deploy drew its own option with a `Plus`
twice (project, environment), Places drew one with a differently sized `Plus`,
and the venue picker passed "New venue" to `PagedPicker` as a `fixed` option -
the slot meant for "Any server"-style choices, drawn above the list and
filtered by the search.

## Changed

- `packages/ui/src/components/new-option.tsx`: `NewOptionIcon` and
  `newOption(value, label)`, the one "New ..." entry for a `Select`, appended
  last.
- `packages/ui/src/components/async-select.tsx`: `AsyncSelect` takes
  `create: { value, label }` and draws it last with the same +, whatever is
  searched; `PagedPicker` passes it through. Offered to apps as
  `hostUi.pagedPicker.PagedPicker`'s `create`, host API 1.7.
- Now on the shared entry: the venue picker, Deploy's project and environment
  pickers (and the shared-variables environment picker), the Places switcher,
  the marketplace template dialog's "Create project", the Vault folder picker
  and the device dialog's "New room".

## Verified

- `test/hospitality/screens/venue-picker.test.tsx`: for a manager "New venue" is
  the last menu item, its icon is `NewOptionIcon`'s, and it stays while
  searching; a waiter and a linked device are not offered it.
- Web typecheck (`tsconfig.typecheck.json`), hospitality sources, `@polaris/ui`.
- Not exercised in a browser or a container.

## If it happens again

Which picker, a screenshot of its open menu, and whether the account manages
the venue/project.
