# BUG-0235: Hospitality's settings were all on one long page

- Area: Hospitality; settings
- Status: Fixed
- Reported: 2026-12-01 (owner, a bar using it that day)

## Seen

"The Settings part is all on one page instead of sub-pages with their sidebar."
Name and ticket, this device, taxes, service rules, payments, invoices, staff,
printers and the guest menu were stacked in one scroll, with no way to go
straight to one of them or send someone its address.

## Cause

`SettingsScreen` drew `VenueSettingsPage`, which rendered the same single list
of fields the menu's "..." dialog shows. `hospitalityScreen` accepted one path
segment only, so `/hospitality/settings/<part>` answered 404.

## Changed

- `src/model/settings-sections.ts` (new): the pages (`venue`, `device`,
  `taxes`, `service`, `payments`, `invoicing`, `staff`, `printers`, `guests`),
  their addresses, and the page an address shows.
- `src/screens/sections.ts`: `/hospitality/settings/<page>` is the Settings
  screen; any other second segment is still a 404.
- `src/screens/settings-nav.tsx` (new): the list of pages beside the open one,
  laid out as Polar's and Mail's settings lists are (icon, name, the open page
  marked with `aria-current`); a column on a wide screen, a row that scrolls
  sideways on a phone. The venue picked in the rail rides along in each link.
- `src/screens/venue-settings.tsx`: the fields split into one part per page.
  The dialog still draws every part in its old order. The pages share one form,
  so what is typed on one page is kept while another is open and Save sends it
  all; a page with nothing Save sends (printers, guest menu, this device) shows
  Save only while a change waits on another page. Nothing stored changed.
- `messages/*/hospitality.json`: `settingsPages.*` (en-US, es-ES).

## Verified

- `test/hospitality/screens/venue-settings-page.test.tsx`: every page listed,
  the open one marked, only its fields drawn; a page opened by address; an edit
  kept across pages and saved from another; unknown pages answer 404. The
  earlier name and footer tests pass unchanged.
- Not exercised in a browser or on a phone; jsdom has no layout.
