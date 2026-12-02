# Navigation groups

The left rail draws an app's screens from `APP_SECTIONS` in
`dashboard/apps/web/src/lib/apps.ts`. A screen with a `group` is drawn under that
heading; headings follow in the order they first appear, and screens with no
group sit at the top under the app's own name. Group names are translated through
the `labels` of the `nav` catalogs, like every other rail label.

`test/navigation/rail-group-sizes.test.ts` keeps the Management and Apps rails at
no more than 8 entries per heading, each heading declared in one run, and every
screen they offered before still present.

## Where the groups come from

Consoles with many settings converge on short headings of a handful of entries
each, split by the question the reader arrives with rather than by feature
(headings paraphrased; each product renames them from time to time):

- GitHub organization settings: Access, Code planning and automation, Security,
  Integrations, Archive.
- Vercel team settings: General, Billing, Members, Security & Privacy, Domains,
  Integrations.
- Nextcloud administration: Basic settings, Sharing, Security, Theming, Logging,
  Overview.
- Google Workspace admin: Directory, Devices, Apps, Security, Reporting, Billing,
  Account.

## Management rail

Only the former Platform heading changed. Overview, Activity and Evidence stay
ungrouped; People, Access and Communication are as they were.

| Screen | Path | Before | After |
| --- | --- | --- | --- |
| Get started | `/admin/setup` | Platform | General |
| Updates & settings | `/admin/settings` | Platform | General |
| Display defaults | `/admin/display` | Platform | General |
| Domains | `/network/domains` | Platform | General (now in the Network app) |
| Integrations | `/admin/integrations` | Platform | Integrations |
| AI providers | `/admin/apps/polar/settings/providers` | Platform | Polaris apps > Polar > Settings |
| Agent defaults | `/admin/apps/polar/settings` | Platform | Polaris apps > Polar > Settings |
| Storage locations | `/admin/storage` | Platform | Storage & data |
| Uploads | `/admin/uploads` | Platform | Storage & data |
| Keeping records | `/admin/retention` | Platform | Storage & data |
| Consumption | `/admin/consumption` | Platform | Usage & health |
| Billing | `/admin/billing` | Platform | Usage & health |
| Diagnostics | `/admin/diagnostics` | Platform | Usage & health |

## Apps rail

Deploy and Marketplace stay ungrouped at the top. Mail server and Network filter
appear only once installed.

| Screen | Path | Before | After |
| --- | --- | --- | --- |
| Agents | `/apps/agents` | (ungrouped) | Development |
| Code | `/code` | (ungrouped) | Development |
| Runners | `/code/runners` | Machines | Development |
| Servers | `/servers` | Machines | Machines |
| Compare | `/servers/compare` | Machines | Machines |
| Insights | `/servers/insights` | Machines | Machines |
| Rollouts | `/servers/rollouts` | Machines | Machines |
| Security scans | `/servers/security` | Machines | Machines |
| Cloud servers | `/servers/cloud` | Machines | Machines |
| Containers | `/apps/containers` | Machines | Machines |
| Tunnels | `/network/tunnels` | Machines | Network |
| Firewall | `/network/firewall` | Operations | Network |
| Network filter | `/network-filter` | Operations | Network |
| Databases | `/databases` | Operations | Data & services |
| Backups | `/backups` | Operations | Data & services |
| Mail server | `/mail-server` | Operations | Data & services |
| Analytics | `/analytics` | - | An app of its own |
| Telemetry | `/telemetry` | - | An app of its own |

Paths, permissions (`needs`, `adminOnly`, `requiresApp`) and search keywords did
not change, so search and breadcrumbs find every screen where they did before.

## Apps split (2026-12)

Apps is now Railway-shaped: projects and services (Deploy), Containers, and the
Marketplace of deploy templates with what was installed from them. Everything
else in its rail became an app of its own, so the Apps rail has no headings.
Polaris's own apps are switched on from Management > Polaris apps
(`/admin/apps`), as before. Path map and the optional-app plan:
[`apps-railway-ia.md`](apps-railway-ia.md).

| App | Screens | Gate |
| --- | --- | --- |
| Apps | Deploy, Marketplace, Containers | `deploy.read` |
| Servers | Servers, Compare, Insights, Rollouts, Security scans, Cloud servers | `system.manage` |
| Network | Tunnels, Firewall; Domains heading (Domains, Remote access, Ports, Certificates, Domain security) | `deploy.manage`; Domains admin only |
| Code | Code (pull requests and issues), Runners | `agents.read`; Runners `system.manage` |
| Databases | The database client | `deploy.read` |
| Backups | Backups of everything | admin only |

VPN and Router stay apps of their own at `/vpn` and `/router`, beside Network
in the switcher. Section permissions (`needs`, `adminOnly`) did not change.
