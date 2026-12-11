# Ownership transfer

Hand something owned to another owner: the account's own shelf, an organization
the caller runs, or another person. Code is in
`dashboard/apps/web/src/lib/transfer/`, the dialog in
`dashboard/apps/web/src/components/transfer/`.

## Model of ownership here

- A shelf is the workspace scope: the caller's own account, or one organization
  (`lib/workspace-scope.ts`). A row names it with a nullable `orgId` (or
  `organizationId`); null is the personal shelf.
- Most rows also carry a person (`ownerId`, `createdById`). On an organization's
  shelf that person is only whoever made it; the organization owns it.
- The organization permission that lets somebody put a thing on its shelf is the
  destination check (`ORG_PERMISSIONS` in `@polaris/core`, or an app's own
  `remote-desktops.manage`).

## A fresh proof first

A transfer, a bulk transfer, and handing an organization itself to another
owner (`transferOrgAction`, Account > Organizations > settings) all go through
the `ownership-transfer` step-up gate (`use-step-up-gate.tsx`,
`lib/step-up-grant.ts`) first: a PIN, passkey or code from this session in the
last two minutes, because once it moves the caller no longer controls it. A
session that already proved itself for something else does not get a free
pass; each purpose asks on its own.

## Rules, after GitHub

Source: <https://docs.github.com/en/repositories/creating-and-managing-repositories/transferring-a-repository>.

| GitHub                                                                 | Here                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Needs admin on the repository                                          | The caller must be able to let it go where it is now (`authorizeSource`): its owner, an organization manager, or the organization's owner. Anybody else is told it is not found.                                                                                                                                                                                                                                       |
| To an organization: permission to create repositories there            | `authorizeDestination`: the kind's create permission in that organization (`deploy.manage`, `spaces.manage`, `remote-desktops.manage`, `settings.manage`) and the kind's global permission.                                                                                                                                                                                                                            |
| To another personal account: the new owner must accept, one-day expiry | `TransferRequest` row, accepted or declined in Account > Organizations, bell alert (`account.transfer`) plus mail, ends after `OFFER_TTL_MS` (24 h). Expiry is ignored on read, never a sweep. Both sides are checked again on accept.                                                                                                                                                                                 |
| Account to organization you own: immediate                             | Own account <-> organization <-> organization where the caller holds both permissions moves at once.                                                                                                                                                                                                                                                                                                                   |
| The target cannot already have the same name                           | A name or address already there refuses the move (`nameTaken`, `addressTaken`); a name clash can be settled with a new name in the dialog.                                                                                                                                                                                                                                                                             |
| Collaborators and settings are kept, some access is dropped            | What only made sense under the old owner is dropped and listed before confirming: shares to the old organization's teams and roles, other people's saved sign-ins, tokens minted by the old owner. Shares to individual people stay.                                                                                                                                                                                   |
| The previous owner stays a collaborator                                | A person who hands over their own tasks space stays on it as admin.                                                                                                                                                                                                                                                                                                                                                    |
| Moving several at once                                                 | `lib/transfer/bulk.ts`: a selection of one kind from one owner goes to the caller's own shelf or an organization in one `$transaction`, all or none (at most `MAX_BULK_TRANSFER`, 100). Each item is checked like a single move, and two items of the selection that clash with each other fail the whole move. A selection is never offered to another person: an offer stands for one thing. The dialog takes `ids`. |

Audit: `transfer.completed` / `transfer.offered` / `transfer.accepted` /
`transfer.declined`, written to both organizations' histories and the actor's.
The move is one `$transaction`; a thing already at its destination answers as
done (idempotent); a row changed between the checks and the move answers `busy`.

## Ledger

Status: done, or not transferable with the reason.

### Done

| Resource                              | Owner fields                               | Moves with it                                                                                                                           | Left behind (reported)                                                                                                                                                                                       | Entry point                                                                                                                              |
| ------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Remote computer                       | `RemoteComputer.orgId`, `createdById`      | Connection history (`RemoteDesktopSession.orgId`), saved sign-ins of people who can still reach it                                      | Other people's sign-ins, personal routes and network path of the old owner, power link, shares to old teams/roles                                                                                            | Remote desktops, row menu > Transfer; a selection through the bulk bar (bulk: done). A computer moved on its own leaves its group behind |
| Group of remote computers             | `RemoteComputerGroup.orgId`, `createdById` | The group, the group inside it, every computer in them (each as a computer moves on its own, summed in the confirmation) and its filing | As for each computer. A group over `MAX_GROUP_TRANSFER` (200) computers is refused (`tooMany`); an inner group cannot move alone (`unsupported`); a name or an address already at the destination refuses it | Remote desktops, Groups rail > group menu > Transfer                                                                                     |
| Deploy project                        | `Project.ownerId`, `orgId`                 | Environments, services, databases, domains, deployments, error-tracking projects (`TelemetryProject.ownerId/orgId`)                     | Access tokens (when the owning person changes), team/organization members, shares; servers it runs on keep their owner                                                                                       | Project settings > Danger                                                                                                                |
| Tasks space                           | `TaskSpace.ownerId`, `orgId`               | Lists, tasks, docs, goals, views, named members                                                                                         | Teams, shares to roles                                                                                                                                                                                       | Space header                                                                                                                             |
| Installed app (game servers included) | `InstalledApp.ownerId`, `orgId`            | The install, its container, variables, volumes                                                                                          | -                                                                                                                                                                                                            | Installed app header. Shelf to shelf only: bound to its owner's Deploy environment and server, so it cannot go to a different person     |
| Cloud server account                  | `CloudAccount.ownerId`, `organizationId`   | The account and the servers created through it                                                                                          | -                                                                                                                                                                                                            | Servers > Connections. Shelf to shelf only, same reason                                                                                  |

### Not transferable, or not done

| Resource                                                                                                                                                                                        | Reason                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enrolled servers (`Host`, `HostGroup`, `DeployTarget`)                                                                                                                                          | Owner-only (`ownerId`, no organization shelf), and every Deploy target, runner pool and backup destination bound to one names that person. Needs a shelf on `Host` first. |
| Bulk for kinds other than remote computers                                                                                                                                                      | The service and the dialog are kind-agnostic (`ids`); only Remote desktops has a multi-select to attach it to.                                                            |
| Remote network paths (`RemoteNetworkPath`)                                                                                                                                                      | Scoped personal / organization / instance with a sealed secret; computers that use one are detached on transfer instead.                                                  |
| Chat spaces and channels, vault ciphers and collections                                                                                                                                         | End-to-end keys and rosters belong to the old owner; a move would strand the data.                                                                                        |
| Mail accounts, mail servers                                                                                                                                                                     | A mailbox is reached by being the person it was given to.                                                                                                                 |
| CRM (`Crm*`, 12 tables)                                                                                                                                                                         | One dataset per organization with per-record owners; no personal counterpart to move to.                                                                                  |
| Automations (`Automation*`), Polar agents, projects and skills, agent repos and environments                                                                                                    | Secrets and credentials sealed per owner; children not audited.                                                                                                           |
| Notes spaces, office documents, variable groups, registry credentials, storage connections, quicklinks, launcher snippets, port shares, owner domains, deploy imports, SSO providers, name tags | Same owner-plus-organization shape as a tasks space; the adapter needs a child audit first. Not started in this change.                                                   |
| Model marketplace picks                                                                                                                                                                         | Owned by the marketplace work in progress.                                                                                                                                |
| Personal data (settings, sessions, keys, contacts, calendars, backups, per-user Polar data: about 250 user-only models)                                                                         | Belongs to the person by definition; there is nothing to hand to an organization.                                                                                         |
| Organization-only rows (`Team`, `OrgRole`, `Org*`, `AuditLog`, `Invite`, `Place`, `HospitalityVenue`)                                                                                           | Define the organization itself, or are its children.                                                                                                                      |

The model inventory comes from `dashboard/packages/db/prisma/schema.prisma`: 46
models with a person and a nullable organization column, 17 organization-only,
254 person-only (plus `RemoteComputer`, which names its creator as `createdById`).
