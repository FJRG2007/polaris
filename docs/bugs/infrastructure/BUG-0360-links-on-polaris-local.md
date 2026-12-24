# BUG-0360: Invite and share links used the LAN name on an instance with a Polaris Cloud domain

- Area: Domains
- Status: Fixed, watching
- Reported: 2026-12-08
- Where: `dashboard/apps/web/src/lib/domain-service.ts`, copy and share buttons across `dashboard/apps/web` and `dashboard/apps/*`

## What happened

A member invite created from the admin users screen read `http://polaris.local/...`
on an instance linked to Polaris Cloud, whose dashboard already answered on its
`*.onpolaris.app` name. Nobody outside the network can open that link.

## Cause

- `appBaseUrl()` and `sharingBaseUrl()` pick the public address through
  `reachableBaseUrl()`: the configured domain, the operator's proven zone, a
  tunnel, DuckDNS, the free subdomain, then the environment. The Polaris Cloud
  name was not in that chain, so a linked instance with no domain of its own fell
  through to the LAN name. The invite link (`invite-service.ts`) is built on
  `appBaseUrl()`.
- Separately, a dozen copy and share buttons built their link on
  `window.location.origin`, the name this browser reached Polaris by. Opened on
  the LAN, that is `polaris.local` whatever the instance's public address is.

## What was changed

- `reachableBaseUrl()` returns the Polaris Cloud name while the instance is
  linked (`activeCloudHostname()`), after the configured domain and the proven
  zone and before the tunnel, DuckDNS, the free subdomain and the environment.
  It applies to `appBaseUrl()` and `sharingBaseUrl()` alike.
- Links that are copied, shared, sent or opened on another device are built on
  `useAppUrl()` (`hostUi.appUrl.useAppUrl()` in apps), which carries the
  server's `appBaseUrl()`: the call guest link, status page address, calendar
  event link, CRM record link and workflow webhook, finance calendar feed,
  telemetry issue links, the command palette's copied link, and the Polar Code
  session and preview links.
- Reads of the page's own address that stay in the tab (WebSockets,
  `postMessage`, passkeys, LAN detection, deep links back to this server) are
  unchanged and listed with their reason in the guard test below.

## Tests

- `test/domains/app-base-url.test.ts`: the cloud name is used when linked with no
  domain, the configured domain and the proven zone stay ahead of it, it wins over
  a tunnel, and `sharingBaseUrl()` follows the same order.
- `test/domains/shared-link-origin-guard.test.ts`: every file under `apps/*/src`
  and `packages/*/src` that reads `location.origin`, `host` or `hostname` must be
  in an allow-list with the count and the reason; a new read fails the test, and
  so does a stale entry.

## Not verified

- No running instance or container was exercised: the invite on a linked
  instance was not created end to end from here.
- Links already sent before this fix keep the LAN name.
