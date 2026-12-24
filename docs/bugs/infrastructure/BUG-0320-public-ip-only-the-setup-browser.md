# BUG-0320: A VPS reached by its public IP opens only in the browser that used the setup link

- Area: Domains, edge, desktop app, extension
- Status: Fixed
- Reported: 2026-12-06, by the owner: a VPS with no domain yet opened in the tab that used the setup link, not in a private window, and the Polaris apps given the IP said there was no Polaris there
- Where: `dashboard/apps/web/src/lib/public-ip-access.ts`, `dashboard/apps/web/src/lib/public-ip-policy.ts`, `dashboard/apps/web/src/lib/public-ip-edge.ts`, `dashboard/apps/web/src/lib/public-ip-access-token.ts`, `dashboard/apps/web/src/middleware.ts`, `dashboard/apps/web/src/app/(app)/admin/domains/public-ip-access-card.tsx`, `dashboard/apps/web/src/app/api/polaris/ip-access/route.ts`, `clients/desktop/src/shared/access-link.ts`, `dashboard/apps/extension/src/lib/access-link.ts`

## What happened

The edge refuses a bare public IPv4 (BUG-0315) except for the first-run setup
page and a browser holding the `polaris.ip_access` cookie, which only the
installer's setup link hands out. Nothing else could ever get the cookie: a
private window, another device or a second browser saw the refusal page, and an
administrator had no way to let anybody else in.

The apps fared worse. Their "is this a Polaris?" probe asks `/api/polaris/identity`
without cookies, so on the IP it met the edge's 403 and answered "not a
Polaris". Behind that sat a second wall: the IP only serves the local CA's
certificate, which neither app trusts unless that CA was learned over a trusted
address first - and an IP-only instance has none.

## Fix

Admin > Domains > Public IP access now sets who the address answers to:

- Access link only (the default, unchanged for every existing install), plus
  access links an administrator creates from the card: signed with the auth
  secret, opened for 1 hour to 30 days, revocable. Opening one sets the cookie
  through the setup path the edge already lets through; revoking it also shuts
  out the devices it let in.
- Everybody, with a warning that the sign-in is then exposed to address scans.
- By rules: the address and region rules shared links use, plus the client
  patterns API keys use.

The edge follows from a new dashboard-rendered file, `polaris-public-ip.yml`
(`renderPublicIpConfig`, priority 13, written through `writeDynamicFile` on
startup and on every change), so the Update button delivers it with no `.env`
or compose change. The middleware asks an internal, HMAC-keyed route for any
decision that needs the database.

The apps take the access link as the address, exchange it at
`/api/polaris/ip-access` for the credential and send it as
`X-Polaris-Ip-Access`, which the edge and the middleware accept like the
cookie. The desktop app also pins the local CA fingerprint the link carries,
on that address only, through the existing `local-ca-pin` check. Both offer to
move to the instance's domain once it has one, and so does the dashboard in a
browser on the IP.

## Not verified

Nothing here was run: tests, type checks and the build run in CI only, and no
container was started. The edge route, the middleware's loopback call, the
desktop certificate pin and the extension against a self-signed address have
not been exercised against a real install. The extension cannot accept the
address's certificate; until the browser trusts it, the check reads as
unreachable. The mobile apps were not changed.
