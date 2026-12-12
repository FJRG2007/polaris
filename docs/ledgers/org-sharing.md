# Organization sharing

Ledger for member management and sharing across every Polaris app: each
user-facing resource an organization can own is seen by the organization's
members according to their role, can be shared with a member, a team or an
outside collaborator through the one share dialog, and is listed per person on
the organization's People page. Status per row: `todo`, `doing`, `done (PR)`,
`n/a (reason)`.

Builds on the per-resource grant model from `feat/org-resource-grants` (org
roles including the built-in Guest role, grants to an org member or an outside
collaborator, one server-side check the UI also reads). This ledger does not
define a second model.

## What exists today

- Generic grants: `AccessGrant` (schema.prisma) with `GRANT_SUBJECTS`
  (`packages/core/src/access-grants.ts`), principals `user | team | role`,
  served by `lib/access/grants.ts` and `lib/access/sharing-service.ts`, drawn by
  `components/access/share-dialog.tsx` (people search, paged and virtualized).
  Apps add subjects from their manifest (`polaris.shareSubjects`) and resolvers
  (`lib/access/app-subjects.ts`).
- Role-free per-resource grants: `ResourceGrant` (`install | project | domain |
  space | drive`), checked by `lib/resource-access.ts`.
- Org roles: `OrgRole` + `ORG_PERMISSIONS` / `ORG_PERMISSION_META`
  (`packages/core/src/schemas/organizations.ts`); apps add keys with
  `polaris.orgPermissionDefs`. Seeded roles: admin, member, restricted.
- Older per-app share tables still in use: `NoteShare`, `TaskShare`,
  `CalendarShare`, `PolarThreadShare`, `ProjectMember`, `TaskSpaceMember`,
  `NoteSpaceMember`, `ChatSpaceMember`, `VaultCollectionAccess`, `DriveAcl`.

## Inventory

How it was built: models with an `orgId`/`organizationId` column
(`awk '/^model /{m=$2} /^\s+(organizationId|orgId)\s/{print m}' schema.prisma`),
the remaining user-owned models per app route under `apps/web/src/app/(app)`
and `dashboard/apps/*`, the importers of `components/access/share-dialog.tsx`,
the `*access*.ts` modules, and the app manifests' `shareSubjects` /
`orgPermissionDefs`.

Columns: owner = owner column(s); org = can belong to an organization (has an
org column); share = subject in the one share dialog, or the older table/UI;
check = server-side check module; role perm = org permission keys a role can
grant today.

| # | App | Resource | Model | Owner | Org | Share (dialog subject / older) | Check | Role perm | Status |
|---|-----|----------|-------|-------|-----|--------------------------------|-------|-----------|--------|
| 1 | Drive | Connection / folder / file | StorageConnection, DriveAcl | ownerId, orgId | yes | own Drive share UI, `DriveAcl`, `Share` | `lib/drive-sharing.ts`, `lib/organization-drive.ts` | drive.manage | todo |
| 2 | Notes | Space | NoteSpace | ownerId, orgId | yes | note.space; `NoteSpaceMember`/`NoteSpaceTeam` | `lib/notes/access.ts` | spaces.manage | done (G1 PR): role levels view/edit/manage enforced in check and list |
| 3 | Notes | Note | Note | userId, spaceId | via space | note.note; `NoteShare` | `lib/notes/share-access.ts` | spaces.manage | done (G1 PR): follows its space |
| 4 | Tasks | Space / folder | TaskSpace, TaskFolder | ownerId, orgId | yes | task.space, task.folder; `TaskSpaceMember`/`TaskSpaceTeam` | `lib/tasks/access.ts` | spaces.manage | done (G1 PR): role levels view/edit/manage enforced in check and list |
| 5 | Tasks | Task | Task | createdById, spaceId | via space | task.task; `TaskShare` | `lib/tasks/share-access.ts` | spaces.manage | done (G1 PR): follows its space |
| 6 | Calendar | Calendar | Calendar | ownerId | no | calendar.calendar; `CalendarShare` (teams) | `apps/calendar/src/lib/access.ts` | - | todo |
| 7 | Calendar | Booking page | CalendarBookingPage | owner via calendar | no | calendar.booking | `apps/calendar/src/lib/access.ts` | - | todo |
| 8 | Mail | Mailbox | MailAccount | userId, orgId | yes | mail.mailbox | `lib/mailbox/access.ts` | mail.manage | todo |
| 9 | Mail server | Server / domain | MailServer | ownerId, orgId | yes | none | `lib/mail-server/access.ts` | domains.manage | todo |
| 10 | Vault | Collection | VaultCollection | orgId | yes | `VaultCollectionAccess` (own UI, key-gated) | `lib/vault/orgs.ts` | vault.manage | todo |
| 11 | CRM | Company / person / opportunity | CrmCompany, CrmPerson, CrmOpportunity | orgId, userId | yes | crm.record | `apps/crm/src/lib/access.ts` | crm.{companies,people,opportunities}.{edit,delete} | todo |
| 12 | CRM | Dashboard / view / workflow | CrmDashboard, CrmView, CrmWorkflow | orgId, userId | yes | crm.dashboard | `apps/crm/src/lib/access.ts` | - | todo |
| 13 | Office | Document | OfficeDocument | ownerId, orgId | yes | office.document | `lib/office/documents.ts`, `lib/office/link-access.ts` | - | done (G1 PR): role levels view/edit/manage enforced in check and list |
| 14 | Deploy | Project | Project, ProjectMember | ownerId, orgId | yes | `ProjectMember` (own UI); ResourceGrant project | `lib/deploy-project-access.ts`, `lib/resource-access.ts` | deploy.manage | todo |
| 15 | Deploy / apps | Installed app (incl. game servers) | InstalledApp | ownerId, orgId | yes | ResourceGrant install | `lib/apps/install-access.ts`, `lib/resource-access.ts` | deploy.manage | todo |
| 16 | Deploy | Domain | OwnerDomain | userId, orgId | yes | ResourceGrant domain | `lib/resource-access.ts` | domains.manage | todo |
| 17 | Deploy | Variable group | VariableGroup | ownerId, orgId | yes | none | deploy services | deploy.manage | todo |
| 18 | Cloud servers | Cloud account | CloudAccount | ownerId, organizationId | yes | none | `apps/cloud-servers` | - | todo |
| 19 | Places | Machine / server | Host, HostGroup | ownerId | no | place.server | `lib/machines/machine-access.ts` | - | todo |
| 20 | Remote desktops | Computer / group | RemoteComputer, RemoteComputerGroup | createdById, orgId | yes | remote-desktops.computer | `apps/remote-desktops/src/lib/access.ts` | remote-desktops.manage | todo |
| 21 | Places | Place / panel / room / device / camera | Place, PlacePanel, PlaceRoom, PlaceDevice, Camera | orgId | yes | place.place, place.panel, place.room, place.device, place.camera | `apps/places/src/lib/access.ts` | places.manage | todo |
| 22 | Places | UPS / NAS / domain | Ups, StorageConnection, OwnerDomain | owner | partly | place.ups, place.nas, place.domain | `lib/ups/ups-access.ts`, `lib/nas/nas-access.ts` | places.manage | todo |
| 23 | Automations | Automation / folder | Automation, AutomationFolder | orgId, userId | yes | automation.automation | `lib/automations/service.ts` | - | todo |
| 24 | Polar | Project | PolarProject | ownerId, orgId | yes | polar.project | `lib/polar/access.ts` | - | todo |
| 25 | Polar | Agent / skill | PolarAgent, PolarSkill | ownerId, orgId | yes | none | `lib/polar/shelf.ts` | - | todo |
| 26 | Polar | Chat thread | PolarThread | userId, projectId | via project | `PolarThreadShare` (own UI) | `lib/polar/share-access.ts` | - | todo |
| 27 | Agents | Session / environment / repo / schedule | AgentSession, AgentEnvironment, AgentRepo, AgentSessionSchedule | orgId, ownerId | yes | agents.session, agents.artifact | `lib/agents/shelf.ts` | agents.manage | todo |
| 28 | Chat | Space / channel | ChatSpace, ChatChannel | ownerId, orgId | yes | chat.space, chat.channel; `ChatSpaceMember` | `lib/chat/access.ts` | spaces.manage | todo (G1 follow-up): chat has four reach paths (space, channel, admin channels, batch standings); not changed |
| 29 | Analytics | Site | AnalyticsSite | instance | no | analytics.site | `app/(app)/analytics/site-access.ts` | - | todo |
| 30 | Telemetry | Project | TelemetryProject | ownerId, orgId | yes | telemetry.project | telemetry services | - | todo |
| 31 | Status pages | Page | StatusPage | createdById | no | status.page | `apps/status-pages/src/lib/page-access.ts` | - | todo |
| 32 | Watch | Connectivity check / alarm | (watch models) | owner | no | watch.connectivity, watch.alarm | `lib/connectivity/access.ts` | - | todo |
| 33 | Backups | Plan | (backup plans) | owner | no | backup.plan | `lib/backup-access.ts` | - | todo |
| 34 | Network filter | DNS filter | (dns-blocker) | owner | no | dns.filter | `lib/dns-blocker/access.ts` | - | todo |
| 35 | Terminals | Terminal instance | (terminals) | owner | no | terminal.instance | terminals service | - | todo |
| 36 | Hospitality | Venue | HospitalityVenue | orgId | yes | none (staff roster) | `apps/hospitality` | hospitality.manage | todo |
| 37 | Finance | Ledger / purchases | (finance models) | orgId | yes | none | `apps/finance/src/lib/access.ts` | finance.manage, finance.purchases | todo |
| 38 | Security scans | Scan | SecurityScan | instance | no | none | `apps/security-scans/src/lib/access.ts` | - | todo |
| 39 | Snippets | Snippet | Snippet | ownerId | no | visibility only | `lib/snippet-access.ts` | - | todo |
| 40 | Quicklinks | Quicklink | Quicklink | userId, orgId | yes | none | quicklink actions | - | todo |
| 41 | Storage | Storage connection | StorageConnection | ownerId, orgId | yes | see row 1 | `lib/connections/org-scope.ts` | drive.manage | todo |
| 42 | Org People | "Access" tab per person | - | - | - | - | - | - | done (G1 PR): per-person Access panel |
| 43 | Org Roles | view/edit/manage entry per app in the role catalog | - | - | - | - | - | - | doing: notes, tasks, office in catalog; each later group adds its apps |

Out of scope (personal by design, no org column, nothing to hand to a member):
translate history/glossary, VPN profiles, arcade sessions, preferences.

## Groups (one PR each)

- G1 Work: Notes, Tasks, Office, Chat (rows 2-5, 13, 28)
- G2 Business: CRM, Calendar, Mail, Vault (rows 6-12)
- G3 Infra: Deploy, Cloud servers, Remote desktops, Places/Machines (rows 14-22, 41)
- G4 Automation and AI: Automations, Polar, Agents, Telemetry, Analytics (rows 23-30)
- G5 Rest: Status pages, Watch, Backups, Network filter, Terminals, Hospitality, Finance, Security scans, Snippets, Quicklinks (rows 31-40)
- G0 Org surfaces: People "Access" tab, role catalog (rows 42-43), shipped with G1

## Model used

`feat/org-resource-grants`: `AccessGrant.orgId` stamped on every share,
`orgResourceAccess`, outside collaborators, the Guest role. The per-app levels
are org permission keys `<app>.view|edit|manage` (core `ORG_ACCESS_APPS`),
read by the same `hasOrgPermission` every check uses: each level implies the
weaker ones, and `org.read` implies `.view` only for Notes and Tasks, whose
internal spaces the roster already read, so no existing role reaches more or
less than before. An app joins `ORG_ACCESS_APPS` only in the PR that enforces it.
