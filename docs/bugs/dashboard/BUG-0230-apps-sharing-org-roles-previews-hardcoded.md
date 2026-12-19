# BUG-0230: Sharing, organization roles, minors and link previews listed apps by name in core

- Area: Apps, access, organizations, family, link previews
- Status: Fixed (Places' share subjects remain, see below)
- Reported: 2026-12-01 (owner principle: core names no installable app)

## Seen

Class of bug, not one screen: core kept fixed lists of what specific apps
share, what an organization's role may do in them, and what their public pages
preview as. An app outside those lists - every third-party app, and any app
whose words are not baked into the dashboard image - cannot share anything,
has no organization permissions in the role editor, and previews as nothing,
with no error anywhere. The same shape already hid Hospitality from
Account > Assistants on an updated instance.

## Cause

Evidence, on origin/main `68989509d3` (paths under `dashboard/`):

- `packages/core/src/access-grants.ts:84-88,205-219,320-324`: `crm.record`,
  `crm.dashboard`, `calendar.calendar`, `calendar.booking`, `status.page` in
  `GRANT_SUBJECTS`, `GRANT_CAPABILITIES`, `GRANT_ACTIONS` and
  `GRANT_SUBJECT_PRINCIPALS`.
- `apps/web/src/lib/access/sharing-service.ts:153-333,341-351,623-632`: who may
  share each of them (Prisma reads of the CRM's, Calendar's and status pages'
  tables) and where each opens, inside core's switch.
- `apps/web/src/lib/access/subject-owner.ts:52-60,153-171`: their owner readers.
- `apps/web/src/lib/access/forget.ts:56-60`: their tables for the orphan sweep.
- `apps/web/src/app/(app)/access-actions.ts:99`: their names from core's
  `share.subjects.*` catalog.
- `packages/core/src/schemas/organizations.ts:80-180`: `crm.*.edit/delete` in
  `ORG_PERMISSIONS` and `ORG_PERMISSION_META`;
  `account/organizations/[slug]/roles/roles-view.tsx:86-100` and
  `accountOrgs.json` `roles.permissions.crm*`, `roles.areas.crm`.
- `packages/core/src/minors.ts:368-376`: `stageLevel` indexes `STAGE_PRESETS`
  only, so an app's registered permission had no stage level and no way to get
  one (`minorCeiling` never iterated it).
- `apps/web/src/lib/link-preview/policy.ts:34-49`: `calendar` and `status`
  preview kinds, with their words in `common.json` `linkPreview.*`.

## Changed

Each app brings these from its manifest (`polaris.*` in its package.json) and
its extension; core offers the mechanism.

- Share subjects: `polaris.shareSubjects` (subject, capabilities, actions,
  principals, table, label per locale), registered by the app's own module
  (`src/lib/share-subjects.ts`) with `registerAppShareSubjects` in
  `@polaris/core`, on the server when its code loads and in the browser from
  the screens that open the share dialog. `GrantSubject` is core's subjects or a
  registered one; `grantCapabilities`, `grantSubjectActions`,
  `subjectPrincipals`, `atLeast`, `strongest`, `isGrantSubject` read both. An
  app cannot register a core subject or another app's.
- Resolvers: new `AppExtension.shareResolvers` (separate block in
  `lib/app-extensions/types.ts`): `mayShare`, `owners`, `validId`, `href`. The
  CRM, Calendar and Status pages moved their code there
  (`apps/<app>/src/lib/share-resolvers.ts`); core asks
  `lib/access/app-subjects.ts`, which asks only the app that declared the
  subject. The orphan sweep takes the manifest's `table`.
- Existing grants keep working: the subject strings stored on `AccessGrant`
  rows are unchanged, and the same rules decide who may share.
- Organization permissions: `polaris.orgPermissionDefs` (key, label, area per
  locale), registered with `registerAppOrgPermissions`. `OrgPermission` is
  core's or a registered one; the role editor gets the installed apps' ones from
  the server, worded for the reader. A role keeps a grant of an app that is away
  (the schema accepts an app-shaped key; `role-service` refuses a new one no
  installed app declared, and keeps what the role already held). Stored roles
  are untouched: they hold the same strings.
- Minors: `permissionDefs[].minor` (`everyday`, `publicAddress`, `builder`,
  `floor` or five levels), in `runtime-catalog-schema.ts`, registered with
  `registerAppPermissionMinors`. Saying nothing is the floor, which is exactly
  what an app permission was before, so no child gains anything.
  The read-only policy template already denies `writes: true` app permissions
  (`policyTemplateStatements`).
- Link previews: `polaris.linkPreview` (label and description per locale),
  handed over by the extension; `/cal` and `/status` call
  `appLinkPreviewMetadata(<app>)`, pictured at `/api/og/app/<app>`. The `/k`
  lent-link kind is now `access` (it also serves terminals and session files);
  an old `/api/og/places/...` address still draws it.
- i18n: `share.subjects.{crm,calendar,status}*`, `linkPreview.*.{calendar,status}`
  and `accountOrgs` `crm*` left the shared catalogs; the words are in the
  manifests, en-US and es-ES.

## Not moved

- Places' subjects (`place.device`, `place.camera`, `place.room`,
  `place.place`, `place.panel`) stay in core: they are link subjects opened by a
  guest at `/k` with acts, opening hours and a fence, beside the `place.ups`,
  `place.nas`, `place.server` and `place.domain` subjects core itself owns.
  Making link subjects registerable is its own change. Listed in the guard.
- Built-in permissions (`crm.use`, `hospitality.*`, `home.*`, ...) in
  `STAGE_PRESETS`: the permission catalog is moved by BUG-0227; the guard lists
  them with that reason.
- `CRM_OBJECTS`, `CRM_VERBS`, `CRM_REQUEST_URL_MAX` remain exported by
  `@polaris/core` for the CRM's own code.

## Tests

- `dashboard/apps/web/test/apps/sharing-orgs-previews-boundary.test.ts`: guard
  over every surface above, reading the apps' manifests, with the allowlist.
- `dashboard/packages/core/test/access/app-share-subjects.test.ts`,
  `dashboard/packages/core/test/family/app-permission-minors.test.ts`,
  `dashboard/packages/core/test/listed-permissions.test.ts`.
- Updated: `test/access/{deletion-coverage,subject-owner}`,
  `test/crm/server/{record,dashboard}-sharing`, `test/calendar/role-sharing`,
  `test/status-pages/page-sharing`, `test/seo/link-preview`.

## Not exercised

No real instance: sharing a CRM record, a calendar to a role, a booking page and
a status page, the role editor's CRM section, and a pasted `/cal` or `/status`
link's preview were not tried on a running Polaris (no Docker on the
development machine). CI runs the tests above.
