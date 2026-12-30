# Status pages: feature parity ledger

Sources: Cachet (2.x and `cachethq/core` 3.x), openstatus, Kener and maintenant,
read on 2026-12-30. User-facing features only. "-" means the source does not
offer it.

Paths are under `dashboard/`. `SP` = `apps/status-pages/src`, `MON` =
`apps/web/src/lib/monitors`.

Status: **done** (in the named PR, with a test), **has** (Polaris already did
it), **gap** (not built), **n/a** (does not apply, with the reason).

PRs: S #2186, C #2187, I #2188, P #2189, A #2190, M #2191, X the monitoring PR
stacked on #2191, U subscriber lists and MCP stacked on X, R code and imports on U, K Slack and analytics on R, C2 check kinds on K, G locations on C2, U subscriber lists and MCP stacked on X.

## Subscriptions (PR S)

| Feature | Cachet | openstatus | Kener | maintenant | Polaris before | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Email subscription | yes | yes | yes | yes | none | done S (`SP/lib/subscriptions.ts`) |
| Double opt-in | yes | yes | yes | yes | none | done S (email, webhook, Slack, Discord) |
| Unsubscribe link, one-click (RFC 8058) | link | yes | yes | yes | none | done S (`SP/routes/api/status-pages/unsubscribe`) |
| Per-component subscription | yes | yes | - | - | none | done S |
| Manage a subscription from its link | yes | yes | - | - | none | done S |
| Webhook subscription | - | yes | - | - | none | done S |
| Slack / Discord subscription | - | yes (incoming webhook or app) | - | - | none | done S (incoming webhooks) |
| Telegram subscription | - | - | - | - | none | n/a: no source offers it to visitors |
| Slack `/subscribe` command | - | yes | - | - | none | done K (the page's own Slack app, secrets sealed; test `slack.test.ts`) |
| Follow from inside Polaris | - | - | - | - | none | done S (notification `status-pages.update`) |
| RSS and Atom feeds | yes (RSS, Atom) | yes (+ JSON) | RSS | Atom | none | done S (`SP/routes/api/status-pages/feed`) |
| JSON feed | - | yes | - | yes (`/status/api`) | none | done P (`/api/status-pages/json/<slug>`) |
| Operator adds, lists, removes subscribers | yes | yes | yes | list | none | done S (`SP/screens/subscribers.tsx`) |
| Allow or block sign-ups | yes | per channel | yes | with SMTP | none | done S (per page) |
| Choose which updates are sent | yes | yes | incidents, maintenance | - | none | done S (per incident, update, window) |
| Notice on incident and update | yes | yes | yes | yes | none | done S |
| Notice on maintenance scheduled, started, completed | scheduled, completed | scheduled, notes | yes | at start and end | none | done S |
| Import subscribers, subscriber labels | - | yes | - | - | none | done U (paste a list, label and filter; test `subscriber-import.test.ts`) |

## Components

| Feature | Cachet | openstatus | Kener | maintenant | Polaris today | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Components with name, description, order | yes | yes | monitors | yes | `packages/db/prisma/schema.prisma` StatusComponent | has |
| Reorder components by hand | yes | yes | yes | yes | position is append-only (`SP/lib/manage.ts` addComponent) | done C (up and down, `SP/lib/manage.ts` moveComponent; test `components.test.ts`) |
| Component groups, collapsed / expanded / expand on incident | yes | groups | page sections | - | none | done C (`SP/model/components.ts`, `SP/screens/status-view.tsx`) |
| Statuses: operational, performance issues, partial, major, maintenance | yes | yes | up/degraded/down | yes | operational, degraded, down, maintenance, unknown (`SP/model/uptime.ts`) | done C (`SP/model/uptime.ts`) |
| Status set by hand, override of the automatic one | yes | via reports | yes | yes | none | done C |
| Component without monitors (third party) | yes | static | yes | - | component with no monitor reads "unknown" | done C (its status is set by hand) |
| Component link, tags | yes | - | tags | - | none | done C |
| Hidden component | yes | - | yes | yes | none | done C (page, feeds and notices) |
| Automatic status from checks | yes | yes | yes | yes | `SP/model/uptime.ts` componentState, `SP/lib/public.ts` | has |
| Uptime history bars | 90 days | configurable | configurable, per device | - | 90 days (`SP/screens/status-view.tsx`) | has |
| History window and calculation settings | yes | yes | yes | - | fixed | done C for the window (30, 60 or 90 days); one calculation (share of successful runs), no other method |

## Incidents

| Feature | Cachet | openstatus | Kener | maintenant | Polaris today | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Investigating, identified, monitoring, resolved | yes | yes | yes | yes | `SP/model/incidents.ts` | has |
| Updates timeline | yes | yes | yes | yes | `SP/screens/status-view.tsx` | has |
| Affected components | with a status each | with an impact each | with an impact | yes | list only (StatusIncident.componentIds) | done I (impact per component, test `incidents.test.ts`) |
| Markdown in messages | yes | yes | yes | - | plain text | done I (`SP/screens/markdown.tsx`, `marked` lexer, no HTML; test `incidents.test.ts`) |
| Incident templates | yes (variables) | - | alert templates | - | none | done I (`{components}`, `{date}`, `{time}`) |
| Past or retroactive incident, edit and backdate | yes | yes | yes | - | start is "now" (`SP/lib/manage.ts` openIncident) | done I (incident and update editing; test `incidents.test.ts`) |
| Opened and resolved automatically by checks | - | yes | yes (alerts) | yes | alerts only, no public incident (`MON/alerts.ts`) | done I (per page, off by default; `SP/lib/automation.ts`; test `incidents.test.ts`) |
| Link to one incident | yes | yes | yes | - | none | done I (`/status/<slug>/incident/<id>`) |
| History beyond 14 days, by date | yes | yes | yes | 30 days | 14 days (`SP/lib/public.ts`) | done I (`/status/<slug>/history`, newest first, 20 a page) |
| Long-running incident reminder | yes | yes | - | escalation | none | done I (to the page's author, 4/24/72 h or never) |
| Commander, severity, postmortem, Slack channel | - | yes | acknowledge | - | impact only | done I for commander, severity (impact) and postmortem; Slack channel per incident needs a Slack app of the operator's: gap |

## Maintenance

| Feature | Cachet | openstatus | Kener | maintenant | Polaris today | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Scheduled window with affected components | yes | yes | yes | yes | StatusMaintenance, `SP/screens/forms.tsx` | has |
| Window pauses alerts | - | yes (pause or continue) | yes | yes | `MON/runner.ts` inMaintenance | has |
| Edit or reschedule, with updates | yes | yes | yes | yes | create and delete only | done I |
| Recurring windows | - | - | yes (RRULE) | - | none | done I (daily, weekly, monthly in UTC, until a date; alerts pause as for any window; test `incidents.test.ts`) |

## Metrics

| Feature | Cachet | openstatus | Kener | maintenant | Polaris today | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Metrics with points, sum or average, units, decimals | yes | - | value display | - | none | done M (points by API, `SP/lib/metrics.ts`; test `metrics.test.ts`) |
| Visibility and chart periods on the public page | yes | - | yes | - | none | done M (24 h, 7, 30, 90 days) |
| Response time chart on the public page | via metrics | per region | yes | - | latency stored (StatusDay.latencySum), not shown publicly | done M (per component; one region) |

## Public page

| Feature | Cachet | openstatus | Kener | maintenant | Polaris today | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Custom domain | - | yes | per site | own host | `SP/lib/edge.ts` | has |
| Publish / unpublish | - | yes | yes | yes | StatusPage.published | has |
| Several pages | - | yes | yes | - | yes | has |
| Password, allowlist of emails or IPs, sign-in only | - | yes | - | proxy | public or unpublished | done P (`SP/lib/access.ts`; feeds, JSON, badges and widget are closed for private pages; test `access.test.ts`) |
| Logo, favicon, colors, theme, custom CSS / header / footer | yes | yes | yes | yes | none | done P (logo and icon stored with the page; header and footer are Markdown, not HTML) |
| Forced light or dark | yes | yes | yes | - | follows the viewer | done P |
| About text | yes | yes | yes | FAQ | description, 500 characters | has |
| Timezone shown or chosen | yes | - | yes | - | viewer locale, server time zone | done P (the page's zone, named on the page) |
| Page in several languages, visitor's switcher | one | yes | yes | - | visitor's locale, en-US and es-ES | done P (en-US and es-ES) |
| Embeddable badge (status, uptime, latency) | - | yes | yes | - | none | done P (test `access.test.ts`) |
| Embeddable widget / iframe | - | yes | yes | - | none | done P (script widget; framing stays refused, so no iframe) |
| Live refresh | yes | - | yes | stream | on reload | done P (every minute while the tab is visible) |
| SEO and social preview | yes | yes | yes | - | title, kind preview | has |
| Analytics integrations | - | - | yes | - | none | done K (the public page loads a Polaris Analytics project's tracker) |

## API, webhooks, access

| Feature | Cachet | openstatus | Kener | maintenant | Polaris today | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Public JSON of a page | yes | yes | yes | yes | none | done P |
| Management API: components, incidents, schedules, metrics, subscribers | yes | yes | yes | yes | none | done A, metrics in M (`SP/lib/api.ts`; test `api.test.ts`) |
| API tokens | yes | yes | yes | - | Account > API keys has `status.manage`, no endpoints (`apps/web/src/lib/api-key-scopes.ts`) | done A (Account > API keys, scope `status.manage`) |
| Outgoing webhooks on component, incident, metric, schedule, subscriber events | yes | yes | yes | yes | subscriber webhooks only | done A, `metric.point` in M (signed, retried; `api.test.ts`) |
| Team with roles, per-page sharing | yes | yes | yes | - | `SP/lib/page-access.ts` | has |
| MCP tools | yes | yes | - | yes | none for status pages | done U (manifest tools behind `status.manage`, `SP/lib/mcp-tools.ts`; test `mcp-tools.test.ts`) |

## Monitoring (also in Watch's UptimeRobot list)

| Feature | Cachet | openstatus | Kener | maintenant | Polaris today | Status |
| --- | --- | --- | --- | --- | --- | --- |
| HTTP, TCP, DNS, ping, ICMP, TLS, heartbeat | - | yes | yes | yes | `MON/checks.ts`, `MON/probe.ts` | has |
| gRPC, SQL, game server, Docker, Prometheus, group checks | - | gRPC | yes | containers | none | done C2 (gRPC health, Prometheus rule, game query from Game servers, a Polaris database answering, an app container running, group; test `kinds.test.ts`); no SQL check of a database Polaris does not run |
| Several regions and private locations | - | yes | - | agents | one (this server) | done G (this Polaris and your own servers, per place latency on the monitor; HTTP status, TCP and ping only; test `locations.test.ts`); runners are not a place of their own and the public chart stays one line |
| Synthetic assertions (status, header, body, latency) | - | yes | custom eval | - | status, keyword, JSON path, latency | done X (required response header, `MON/checks.ts`; test `header-assertion.test.ts`) |
| Monitors as code (YAML import, Terraform, CLI) | - | yes | - | Docker labels | none | done R for YAML export and import (Watch > Monitors, `apps/web/src/lib/monitors/code.ts`; test `code.test.ts`); no Terraform provider |
| Import from another status page | Oh Dear | yes | - | - | none | done R (Statuspage, openstatus, Cachet JSON; test `page-import.test.ts`) |
