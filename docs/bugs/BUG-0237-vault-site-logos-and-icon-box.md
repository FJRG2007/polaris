# BUG-0237: Vault logins showed letters instead of the site's logo, and identities broke the list's alignment

- Area: Vault, Mail, browser extension
- Status: Fixed
- Reported: 2026-12-01 (owner)

## Seen

1. A login for a well-known brand (`www.brand.example`) showed its initials
   instead of the brand's logo, while Mail draws logos for the same kind of sites.
2. In the Vault list, identity items (and every other non-login kind) had a
   smaller icon than logins, so their names started further left and the column
   no longer lined up.

## Cause

1. The web vault never asked Polaris for a logo. `item-icon.tsx` loaded
   `https://<host>/favicon.ico` straight from the browser, and only when a
   per-browser switch ("Fetch website icons") had been turned on - it was off by
   default, so every login drew letters. `www.brand.example/favicon.ico` itself is a
   valid 15 KB icon; nothing was ever requested.
   The Vault's server-side icon fetch for Bitwarden clients
   (`lib/vault/icons.ts`) was a second, weaker copy of Mail's: it refused every
   redirect (`brand.example/favicon.ico` is a 301 to `www.brand.example`), never read the icon
   a page declares in its head, and tried only the exact host.
2. The list drew a login through `ItemIcon` (a 28 px square) but every other
   kind as a bare 16 px glyph with no box; the header did the same at 40 px vs a
   separate span.

## Fix

- One shared site-logo service: `apps/web/src/lib/site-logo/` (`site.ts`
  normalizes a URL, host or email address to the site and refuses LAN names and
  addresses; `fetch.ts` is the hunt Mail had - well-known paths with redirects
  followed through `safe-fetch`, then the icon the page declares - with one
  bounded cache by host). Served at `/api/site-logo/<host>` with
  `stale-while-revalidate`, drawn by `components/site-logo.tsx` (`SiteLogo`,
  `MarkFace`: shipped marks first, then the fetched logo with a contrast plate,
  then letters).
- Mail's face route and `SenderFace`, the Vault list and the Bitwarden icon
  endpoint all use it; `lib/vault/icons.ts` and Mail's private copies are gone.
- Logos are fetched by Polaris, never by the browser and never by an icon
  service. The Vault's switch now defaults to on; somebody who turned it off
  keeps it off, and off means the server is not asked about the vault's sites.
- `ItemIcon` draws every kind in the same box (`ITEM_ICON_BOX`), row and header.
- The browser extension's popup draws the same logos: its worker asks
  `/api/site-logo/<host>` with the account key it already holds (the route
  accepts a session or a key) and hands the popup a `data:` URL; every row gets
  the same 28 px square, logo or letters (`apps/extension/src/lib/site-logo.ts`,
  `src/entrypoints/popup/site-logo.tsx`). Extension 0.1.356.

## Tests

- `dashboard/apps/web/test/site-logo/fetch.test.ts` (the `brand.example` redirect)
- `dashboard/apps/web/test/site-logo/public-site.test.ts`
- `dashboard/apps/web/test/vault/item-icon.test.tsx` (same box for every kind)
- `dashboard/apps/web/test/vault/icon-endpoint.test.ts`
- `dashboard/apps/web/test/site-logo/route.test.ts`
- `dashboard/apps/extension/test/site-logo.test.ts`

Not exercised in a real browser.
