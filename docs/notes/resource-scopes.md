# Resource scopes: limiting an app to some of its things

A grant adds reach; a limit is a ceiling. Besides deciding whether a person may
open an app at all (see "Every app is a permission" in `AGENTS.md`), an
administrator can narrow what a user, a group, or everyone a policy is
attached to reaches *inside* an app - some of its resources, with some of its
features on them. Once a principal is limited in an app, they reach exactly
the listed resources with exactly the listed features, whatever their role,
project membership or shares would otherwise grant. Several limits on the same
principal add up (union, not intersection); nobody limited anywhere keeps what
they had. Administrators are never limited, here or anywhere else.

Set and read from the "Limits" section the `AccessLimits` component
(`apps/web/src/components/access-limits.tsx`) adds to a person's own access
view, a group's dialog and a policy's card under Management > Users / Groups
/ Policies - there is no separate screen for it.

## The generic pieces

- **`SCOPABLE_APPS`** (`packages/core/src/resource-scopes.ts`) is the registry:
  one entry per app that can be limited, naming its `features` and which ones
  `implies` which others. Today it holds `analytics`, `notes` and `deploy`, each with
  `view`, `export`, `edit` and `manage` (`manage` implies `export` and `edit`), and
  `places`, with `view`, `live`, `recordings`, `control`, `edit` and `manage`
  (`manage` implies the last four before it).
- **`ResourceScope`** (`packages/db/prisma/schema.prisma`) stores a principal's
  own limit per app: principal type (`user` | `group` | `policy`) and id, the
  app, and a JSON list of `{id, features}` entries, unique per
  (principalType, principalId, app).
- **`scopeFor(userId, app)`** (`packages/auth/src/resource-scopes.ts`) is what
  an app calls wherever it decides who may open one of its things. It adds up
  the account's own limit, its groups', and those of every policy attached to
  any of those principals, and returns `null` when none applies (unlimited) or
  a `ResolvedScope` (resource id to the features held on it, possibly empty)
  otherwise. Administrators always get `null`.
- **`scopesOn`/`setScope`** (same file) read and write one principal's own
  limit, used by the admin screen's actions
  (`apps/web/src/app/(app)/admin/access-limits/actions.ts`).
- **`mergeScopes`/`scopeFeatures`/`parseScopeEntries`**
  (`packages/core/src/resource-scopes.ts`) do the merging, feature expansion,
  and safe parsing (a rotten or unparseable stored row reads as naming
  nothing, never as naming everything).

## Plugging in a new app

An app that wants a limit of its own adds three things:

1. One entry under `SCOPABLE_APPS`.
2. A picker source in `SCOPE_SOURCES`
   (`apps/web/src/lib/access-scopes/sources.ts`), so the "Limits" section can
   search the app's resources and label ones already saved.
3. A `scopeFor` check on every read and write path the app has, server side.
   The UI only hides what the check would refuse anyway - never the other way
   around.

Four apps are wired. Analytics
(`apps/web/src/app/(app)/analytics/site-access.ts` and its callers): sites.
Notes (`apps/web/src/lib/notes/access.ts` and the few reads that do not go
through it): notebooks. There a limit becomes the role on a listed notebook
(view: guest, edit: member, manage: admin, or owner where they own it); export,
moving writing out of a notebook and publishing a link are checked on their own,
and a limited account makes no new notebook. The private shelf is not a
notebook and is never limited.

Deploy (`apps/web/src/lib/deploy-project-access.ts`): projects. Under a limit
`projectAccess` answers with exactly the capabilities of the listed features
(`limitedProjectCapabilities`), and the project lists (`visibleProjectWhere`,
`visibleProjectIds`, `managedProjectWhere`) hold the listed ids, so every
action, route, tool and page that goes through them inherits it. Logs, file
downloads and taking every variable at once are "export"; a terminal needs
"edit" and "export"; deleting (project, service, database, volume) is
"manage"; a limited account makes no new project. What projects share (a
variable group, a registry login) is changed only when every project using it
may be edited.

Places (`apps/places/src/lib/limit.ts`): places, each with its devices and
cameras. A ceiling over permissions and lent keys, never a way in of its own.
"view" lists a place and what is in it, "live" serves camera pictures,
"recordings" the events, clips, timeline and alerts, "control" operates devices,
cameras, scenes and automation steps, "edit" changes devices, cameras, rooms,
labels, panels, alerts and automations, and "manage" covers the place itself,
lending it and deleting recordings. What stands at no place and what is over the
whole house (device accounts, people, detection defaults, new places) is out of a
limited account's reach. A new Places action asks `overLimit`/`overHouse`
(`lib/action-guard.ts`) or `test/home/places-access-limit.test.ts` fails.

Not narrowed by a Places limit: the UPS, NAS, server and domain screens a place
links to (their own permissions apply), public guest links already handed out,
and the network screen's names for the devices it matched.

## Cleanup

Removing a user, a group or a policy also deletes its `ResourceScope` rows
(`deleteUser` in `apps/web/src/lib/user-admin-service.ts`,
`deleteGroup`/`deletePolicy` in `packages/auth`), or a stale row would keep
naming a principal that no longer exists. `principalId` is a soft pointer, the
same as `PolicyAttachment`'s, so nothing enforces this at the database level.

## Migration

`20290419000000_resource_scopes` is additive only (one new table) and written
to be safely re-run.
