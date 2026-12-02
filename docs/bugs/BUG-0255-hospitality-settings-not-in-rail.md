# BUG-0255: Hospitality's settings pages were listed inside the page, not in the rail

- Area: Hospitality; navigation; loading states
- Status: Fixed
- Reported: 2026-12-02 (owner)

## Seen

Opening Hospitality > Settings showed its pages (Venue and ticket, This device,
Taxes and rounding, Service, Stations and steps, Payments and tips, Invoices,
Staff, Printers, Guest menu and ordering) as a list inside the page, beside the
rail, instead of in the rail the way Runners' pages are inside Apps. While the
screens loaded they showed grey blocks of guessed heights rather than the
shape of what was coming.

## Cause

BUG-0241 split the settings into pages and drew their list itself
(`settings-nav.tsx`). The rail's "take over while inside" mechanism
(`APP_SUBAPPS`, `resolveSubapp`) was only declared in core code, so an app had
no way to use it. The loading states were `<Skeleton className="h-40" />`-style
blocks, one per screen and panel.

## Changed

- Manifest `subapps` (`dashboard/apps/hospitality/package.json`): the settings
  pages, each at its own address and behind `hospitality.manage`, with icons and
  labels in en-US and es-ES. `bundledSubapps()` turns them into `APP_SUBAPPS`
  entries, so the rail, the phone drawer and search read them; "back" returns to
  Hospitality. Core names no app.
- `settings-nav.tsx` removed; the page draws only the open page.
- `screens/skeleton-shapes.tsx` and `screens/settings-skeleton.tsx`: loading
  sketches shaped like the content (list rows, tables, label/value lines, bars,
  kitchen tickets, product cards, order-number tiles, board columns, fields, the
  customer's bill, and each settings page's own fields). The server's sketch
  (`screen-skeleton.tsx`) and every screen's and panel's own loading state draw
  from them.
- The venue picker in the app bar keeps the last name per account on this
  browser, so a new tab opens on the name; the control-sized sketch shows only
  when nothing is known yet.

## Verified

- `test/hospitality/screens/sidebar-sections.test.tsx`: every settings address
  resolves to the settings rail with all pages in order, labelled as the pages
  are in both languages, offered to a manager only; the server sketch of
  `/hospitality/settings/printers` is the Printers page's shape.
- `test/hospitality/screens/venue-settings-page.test.tsx`: no list of pages
  inside the page; the open page's shape while the venue loads; each page's
  shape differs.
- Web typecheck, hospitality sources. Not exercised in a browser or container;
  the sketches are drawn from the code, not recorded (`docs/skeletons.md`'s
  capture needs a running dashboard).

## If it happens again

The address, a screenshot of the rail, and whether the account manages venues.
