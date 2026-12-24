# BUG-0315: A VPS install prints a polaris.local setup link, and its public IP refuses everything

- Area: Install, edge
- Status: Fixed, waiting for the owner's check on a VPS
- Reported: 2026-12-06, by the owner installing on a VPS
- Where: `dashboard/scripts/install.sh`, `dashboard/cli/polaris`, `dashboard/docker/docker-compose.yml`, `dashboard/apps/web/src/middleware.ts`, `dashboard/apps/web/src/lib/public-ip-access-token.ts`, `dashboard/apps/web/src/lib/domain-edge.ts`

## What happened

The installer always ended with `http://polaris.local/oauth/setup?token=...`.
On a VPS that name is on nobody's network, so the link opened nothing. The
machine's address did not help either: the edge answers a bare public IPv4
address with 403 by design (`polaris-web-ip` sits behind the LAN allow list, so
an IPv4 scan finds no login form), and sign-in only trusted private addresses.
A VPS without a domain could not be set up at all without editing `.env`.

## Fix

- The installer and `polaris setup` print the link that opens from where the
  reader is: the configured address when it is a real one; on a machine whose
  default route leaves from a public address, `https://<that address>/oauth/setup?token=...`;
  otherwise `polaris.local` with the LAN address beside it.
- The edge lets a bare public address through on two narrow routers
  (`polaris-web-ip-open`, priority 11): the setup page with the build's files,
  and requests carrying the access cookie. Both are stamped
  `X-Polaris-Public-Ip`. Everything else on the address still answers 403.
- The middleware refuses a stamped request whose cookie does not verify (HMAC
  under the auth secret, 400 days), except the setup page. The setup link with
  the right token hands the cookie out, and so does finishing setup with the
  token typed. Sign-in accepts the public address for a browser holding it.
- Once the dashboard has a domain, its generated route closes the address one
  step higher (priority 12) by redirecting to the domain, unless an
  administrator keeps it in Admin > Domains > Public IP access.

## Not verified

No container runs on the development machine. The routers, the cookie round
trip and the redirect have not been exercised against a running Traefik.
