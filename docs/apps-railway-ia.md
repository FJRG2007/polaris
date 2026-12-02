# Apps is Railway-only

Owner decision, 2026-12-02. The dashboard's Apps area holds projects, services,
containers and deploy templates, and nothing else. Everything else it held moved
to a home of its own. Rail layout: [`navigation-groups.md`](navigation-groups.md).

## Phase 1: routes and navigation (done)

Pages moved; every internal link, test, i18n string and doc points at the new
address. API routes (`/api/*`, `/api/v1/*`), MCP tools, webhooks and OAuth
callbacks did not move. Permissions did not change: every page and action asks
the same `requirePermission` key it asked before, and each rail entry keeps its
`needs` / `adminOnly`.

| Old path | New path | Home |
| --- | --- | --- |
| `/apps/servers` (and `/compare`, `/insights`, `/rollouts`, `/[serverId]`) | `/servers/...` | Servers |
| `/apps/servers/security` | `/servers/security` | Servers (Security scans bundle) |
| `/apps/servers/cloud` | `/servers/cloud` | Servers (Cloud servers bundle) |
| `/apps/tunnels` | `/network/tunnels` | Network |
| `/apps/firewall` | `/network/firewall` | Network |
| `/admin/domains` (and `/remote-access`, `/ports`, `/certificates`, `/security`) | `/network/domains/...` | Network |
| `/apps/code` | `/code` | Code |
| `/apps/code/[owner]/[repo]/[number]` | `/code/work/[owner]/[repo]/[number]` | Code |
| `/apps/runners` (and `/repos`, `/runs`, `/secrets`, `/guide`) | `/code/runners/...` | Code |
| `/apps/databases` | `/databases` | Databases |
| `/apps/backups` (and `/[resourceId]`) | `/backups/...` | Backups |

Unchanged: `/apps/deploy`, `/apps/containers`, `/apps/marketplace` (deploy
templates), `/apps/installed` (what was installed from them), `/admin/apps`
(Polaris's own apps), `/vpn`, `/router`.

A pull request's page sits under `/code/work/` so a GitHub owner named
`runners` cannot collide with `/code/runners`.

### What keeps answering for existing installs

- **Links.** Polaris is in beta: every link inside Polaris, and every address
  it generates (notifications, OAuth return paths, search results), points at
  the new address. Old page addresses are not forwarded. Every `/api/*` route
  stayed where it was; `test/navigation/released-routes.test.ts` asserts the
  ones the moved screens and released clients call.
- **Runner advice from older servers.** A server not updated yet words its
  advice as "Apps > Runners"; that text is still recognized.
- **App bundles.** Cloud servers and Security scans update on their own, apart
  from the dashboard. A new bundle serves its screen at `/servers/...` and, for a
  dashboard not updated yet, at the old `/apps/servers/...` (a one-line
  re-export in its `src/routes/apps/servers/`). A new dashboard asks an older
  bundle for the old surface when the new one is not there (`formerly` in
  `renderAppPage`).
- **Favorites.** Pinned apps are stored by app id. `apps` is still an app, so a
  pin keeps working; the new apps appear in the app menu for everybody who can
  open them.

## Phase 2: optional apps (not started)

Mandatory core: Apps (deploy), Servers, Network, Backups. Optional and
installable: Cloud servers, Database client, Runners, and later Virtual machines
and Remote desktops.

Phase 1 kept Database client and Runners in core and Cloud servers native
(always present, `lib/apps/native-apps.ts`), because turning them into optional
app bundles moves their code, their data and their access checks, and is too
large to land safely in the same change as the reorganization.

The mechanism to follow is the one Cloud servers and Security scans already use:
a workspace package under `dashboard/apps/<id>` with a `polaris` block in its
`package.json` (`id`, `extension`, `integrations`, `catalog`), its screens under
`src/routes/`, served by a dashboard mount through `renderAppPage`, and listed in
`lib/apps/bundled-apps.generated.json` by `scripts/app-catalog.mjs`.

1. **Cloud servers: native -> optional.** Remove `cloud-servers` from
   `NATIVE_APPS`; give the Cloud servers rail entry `requiresApp:
   "cloud-servers"`. Every instance that has a cloud account connected or a
   cloud server recorded gets an install row written once (a carry, like
   `optional-app-carry.ts`, with a mark so it runs once and never re-installs an
   app somebody removed). An instance with neither is offered it in Polaris
   apps.
2. **Database client: core -> bundle `dashboard/apps/database-client`.** Move
   `app/(app)/databases/*` screens to `src/routes/databases/`, the server
   actions to the bundle's actions, and keep `/api/databases/*` answering from
   the dashboard (released clients call them) as thin routes into the bundle.
   Deploy's database panel (`apps/deploy/database-panel.tsx`,
   `database-workspace.tsx`) uses the workbench: either it stays in core and the
   bundle imports it through `@polaris/app-host`, or Deploy links into the
   bundle when installed. Carry: install on every instance with a saved
   connection.
3. **Runners: core -> bundle `dashboard/apps/runners`.** Same shape for
   `app/(app)/code/runners/*` and `/api/runners/*`; the relay and pool services
   (`lib/runners/*`) move with it. The Agents app reads pool coverage
   (`packages/core/src/agents.ts` advice "Code > Runners"): when the bundle is
   not installed, the advice names installing it. Carry: install on every
   instance with a pool.
4. **Virtual machines, Remote desktops:** new bundles under Servers
   (`/servers/vms`, `/servers/desktops`), `requiresApp` on their rail entries.

Each step ships on its own, with a test that an existing instance keeps every
screen it had after the update (the carry) and that a fresh one offers the app
in Polaris apps instead.
