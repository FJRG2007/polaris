# BUG-0381: The organization's invite dialog suggested nobody while typing

- Area: Organizations
- Status: Fixed
- Reported: 2026-12-11
- Where: `dashboard/apps/web/src/app/(app)/account/organizations/[slug]/people/invitee-field.tsx`,
  `dashboard/apps/web/src/lib/orgs/invite-search.ts`, `dashboard/apps/web/src/app/(app)/account/organizations/actions.ts`

## What happened

"Invite somebody" was a bare text field. Whoever ran the roster had to know the
exact username or email of the person; typing part of a name found nobody and
gave no hint who was already a member.

## Cause

The field had no lookup behind it: the only search the dialog ran was the
invitation itself, on submit.

## Fix

- `searchOrgInviteesAction` suggests accounts of this instance by part of their
  name or username, and by email only when the whole address is typed. Checked
  with `people.manage` (the same as inviting), validated with
  `orgInviteSearchSchema`, rate limited per person, bounded to 8 results, and
  each account's own discoverability setting and blocks in either direction
  still apply (`findableBy`).
- Members and people already asked are listed disabled with the reason.
- The field is a keyboard combobox (arrows, Enter, Escape), debounced, and an
  answer to an older query is dropped. A whole email of nobody is still invited
  by link, as before.
- Trigram indexes on `User.name` and `User.username` keep the substring lookup
  off a full scan where pg_trgm is available.
