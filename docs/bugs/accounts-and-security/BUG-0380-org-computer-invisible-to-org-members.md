# BUG-0380: A computer that belongs to an organization was invisible to its members

- Area: Organizations, Remote desktops
- Status: Fixed
- Reported: 2026-12-11
- Where: `dashboard/apps/remote-desktops/src/lib/access.ts`, `dashboard/apps/remote-desktops/src/lib/computers.ts`,
  `dashboard/apps/remote-desktops/src/lib/computer-query.ts`, `dashboard/apps/web/src/lib/access/org-resources.ts`

## What happened

A member who opened Remote desktops on the organization's shelf saw an empty
list, although the organization had computers, and could not reach them.
Somebody who was not a member could not be given a single machine either.

## Cause

On an organization's shelf the list showed everything only to a manager
(`remote-desktops.manage` in the role plus the instance permission) and, to
anyone else, only computers shared with them one by one. No role could say
"members see and open the organization's computers". `mayConnect` also refused
anybody off the roster before reading any share.

## Fix

- The shelf carries `seesAll` and `connects`, read from the caller's role
  (`remote-desktops.view` / `.connect` / `.manage`). A role that sees lists every
  computer of the organization; one that sees without connecting gets each
  row disabled with the reason, and the server refuses the session the same way.
- Connecting is decided by the role or by a live share of that computer. A share
  given to a person by name opens it even off the roster (an outside
  collaborator, listed on the organization's People page and revocable there and
  in the share dialog); a share to a team or a role still stops with membership.
- The personal shelf lists the organization computers shared with an outside
  collaborator.
