# BUG-0359: A Vault login whose first website is a bare address showed no logo

- Area: Vault
- Status: Fixed, watching
- Reported: 2026-12-08
- Where: `dashboard/apps/web/src/app/(app)/vault/item-icon.tsx`, `dashboard/apps/web/src/lib/site-logo/site.ts`

## What happened

A login saved with two websites, a server's public address first and its name
second (`https://203.0.113.10/` then `https://example.onpolaris.app/`), was drawn
with letters in the Vault list, while the site behind the name does have an icon.

## Cause

- `ItemIcon` handed `SiteLogo` only the login's first website (`uris[0]`).
- An IP literal is never a public site (`isPublicSite` in `site.ts`): it is
  refused before anything is asked, which is the request-forgery guard and is
  correct. So the first website named no host, letters were drawn, and the
  second website, the one that carries the icon, was never consulted.

## What was changed

- `firstSiteHost` (`site.ts`) returns the first of several addresses that names
  a public site, in the order they were saved.
- `ItemIcon` draws a login's logo from that host, and falls back to the first
  saved website (its letters) when none names one.
- Nothing about the fetch changed. It follows the approach of the Bitwarden
  icons service (https://github.com/bitwarden/server/tree/main/src/Icons): the
  icons the page declares, then `/favicon.ico`, an in-memory cache of answers
  including missing ones, and letters on the client when there is no icon.
- Addresses stay refused, private and loopback addresses are never fetched, and
  TLS verification stays on: a certificate that does not match the name is a
  failed request, so the list draws letters rather than an empty box.

## Tests

- `test/site-logo/site.test.ts`: the address-then-name order, a scope with a
  path, the saved order kept, and nothing for addresses, LAN names and `ssh://`.
- `test/vault/item-icon.test.tsx`: the logo is asked of the name that follows
  an address, and a login with only an address draws letters.
- `test/site-logo/fetch.test.ts`: a certificate mismatch answers no logo.

## Not verified

- The live site's own icon and how its edge (firewall, scrape shield) answers
  Polaris's request: not exercised from here.
- The browser extension picks a login's host the same way
  (`displayHost` in `dashboard/apps/extension/src/lib/matching.ts`) and was not
  changed in this fix.
