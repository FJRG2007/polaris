# Security exposure

What Polaris answers to a stranger, how that is counted, and what keeps it from
growing by accident. Findings are in [`vulnerabilities/`](vulnerabilities/README.md)
(VULN-0062 to VULN-0066).

## The inventory

`dashboard/apps/web/scripts/exposure-inventory.mjs` walks every route handler under
`src/app/api`, every installed-app route under `dashboard/apps/*/src/routes`, and
every page, and names the gate each one stands behind. Run it by hand:

```
node dashboard/apps/web/scripts/exposure-inventory.mjs          # counts and the public list
node dashboard/apps/web/scripts/exposure-inventory.mjs --json   # every entry point
```

| Kind              | Session | API key / bearer / run token | Signed token or link | Webhook signature | Local secret (cron, internal) | Delegates | Public, listed |
| ----------------- | ------: | ---------------------------: | -------------------: | ----------------: | ----------------------------: | --------: | -------------: |
| API routes        |     557 |                          108 |                   38 |                 4 |                           137 |        10 |             60 |
| App bundle routes |      65 |                           22 |                    1 |                 0 |                             0 |         0 |             26 |
| Pages             |     341 |                            0 |                    0 |                 0 |                             0 |         0 |             34 |

The classifier reads source: a route is tied to a gate when it, or the one local
module it imports, calls a known guard (`apiUser`, `pollRoute`, `authenticateApiKey`,
`authorizeCron`, a signed-token check, and so on). It is a floor, not a proof. Pages
under `(app)` sit behind the signed-in layout; pages outside it count as public
unless the page itself demands a user. A route the classifier cannot tie to a gate
is "none".

## The allowlist

`dashboard/apps/web/scripts/exposure-allowlist.json` holds every "none", keyed by
file, with a one-line reason. `test/security/exposure-inventory.test.ts` fails when:

- a route or page lands as "none" and is not listed (add a gate, or list it with
  the reason it is public);
- a listed entry is no longer public, or no longer exists;
- a reason is empty or spans lines.

Why the entries are public, grouped:

| Group                                                                                                                                                | Credential or bound                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Share, key and feed links (`/s`, `/c`, `/p`, `/api/s/*`, `/api/home/keys/*`, calendar and finance feeds, kiosk links)                                | Unguessable token in the path; per-address limits where the token is looked up                            |
| Game server and mod callbacks and downloads                                                                                                          | Per-server token or download key; counted per address                                                     |
| Device sign-in (`/api/{cli,deck,terminal,tv}/authorize*`, computer pairing)                                                                          | One-time code a signed-in person approves; limited per address                                            |
| Webhooks and inbound addresses (alerts, automations, deploy hooks, CRM, UniFi inform)                                                                | Secret in the address or the device key                                                                   |
| Pre-sign-in pages and polls (`/oauth/*`, setup, recovery, i18n, tours)                                                                               | Half-signed-in state, ticket or one-time token; polled actions answer nothing unless the caller qualifies |
| Remote support invite landing page (`/h`)                                                                                                            | Invite tag and the code's secret digits stay after `#` in the fragment, never reaching this server         |
| Machine reports (client error, CSP report, analytics and telemetry ingest)                                                                           | Capped body, capped rate, masked fields                                                                   |
| Public identity and artifacts (health, instance identity, local CA root, agent runtime bundle, extension metadata, OpenAPI, breached-password range) | Public data by design; limited per address                                                                |

## Edge for deployed apps

`lib/deploy/exposure-deny.ts` renders, for every routed hostname, a router
`polaris-app-<id>-exposure` at the app's rank plus 8 (explicit priority, above
every router of the app and below the next reserved band) that answers 403 from
an `ipAllowList` of no address (`polaris-exposure-deny`) for repository metadata
(`.git`, `.svn`, `.hg`, `.bzr`), environment and credential files (`.env*`,
`.htpasswd`, `.htaccess`, `.npmrc`, `.netrc`, `.aws`, `.DS_Store`), source maps of
scripts and styles (`*.js.map`, `*.css.map`), editor and backup leftovers in the
web root (`bak`, `old`, `orig`, `swp`), dumps and archives in the web root under a
backup-like name (`db.sql`, `www.zip`, `backup-2024.tar.gz`), and `server-status` /
`server-info`. Any other root download (`/release.zip`, `/dataset.sql`) and any
other `.map` file still reach the app. A shared `polaris-exposure-headers`
middleware, last in every app chain, removes `SourceMap` and `X-SourceMap` response
headers. It is part of the one function that renders `polaris-apps.yml` and is
written through `writeDynamicFile`, so an existing install has it after its next
route publish. `test/deploy/exposure-deny.test.ts` asserts the deny list, the
router, its rank, the refusing middleware and the header middleware.

Directory listings come from the app's own web server and cannot be recognized at
the edge.

## Reviewed with no finding

- CORS: `*` appears only on public, credential-free answers (identity, season,
  OpenAPI, telemetry ingest, immutable app bundle files, the API host, a preview's
  static answers). No route answers `*` with credentials.
- Source maps: `productionBrowserSourceMaps` is off, and a test keeps it off.
- Static files: `public/` holds icons, sounds, the service worker and the analytics
  script; uploads are only served through authenticated or token routes.
- Debug and status endpoints: every `*status*` and `*metrics*` route is behind a
  session or key; `/api/health` returns a boolean and no detail.
- Private responses: dynamic routes carry Next's `no-store` default; the `public,
max-age` answers are the public ones above.

## Not verified on a real deployment

The test machine has no Docker or Traefik. Not exercised against a live edge: that
the allow list of no address answers the deny router with 403, how the installed
Traefik matches percent-encoded variants of a denied path, and that an existing
install picks the router up on its next publish. These are asserted on the rendered
file only.
