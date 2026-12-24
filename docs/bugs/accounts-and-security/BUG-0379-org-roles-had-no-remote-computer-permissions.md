# BUG-0379: An organization's role editor offered no permission for its remote computers

- Area: Organizations, Remote desktops
- Status: Fixed
- Reported: 2026-12-11
- Where: `dashboard/apps/remote-desktops/package.json`, `dashboard/apps/remote-desktops/src/lib/share-subjects.ts`,
  `dashboard/apps/finance/src/lib/org-permissions.ts`, `dashboard/apps/hospitality/src/lib/org-permissions.ts`,
  `dashboard/apps/places/src/lib/org-permissions.ts`

## What happened

Account > Organizations > [org] > Roles listed General, People, Work and CRM,
and nothing for servers, virtual machines or remote desktops. No role could be
given access to the organization's machines at all.

## Cause

An app's organization permissions (`polaris.orgPermissionDefs`) reach the role
editor only once the app's code calls `registerAppOrgPermissions`. Only the CRM
did. Remote desktops declared `remote-desktops.manage` and never registered it;
Finance, Hospitality and Places had the same gap. There was also no permission
for seeing or connecting to the organization's computers, only for managing them.

## Fix

- Remote desktops registers its organization permissions next to its share
  subjects; Finance, Hospitality and Places register theirs from a new
  `org-permissions.ts` their extension imports.
- Two new organization permissions: `remote-desktops.view` (see every computer
  of the organization) and `remote-desktops.connect` (open them; implies view).
  `remote-desktops.manage` still covers both. Owners and admins hold the
  wildcard and keep everything; no existing role gains anything.
