# People and organization picker, and the lookup guard

One picker for choosing a person or an organization by typing
(`apps/web/src/components/directory-picker.tsx`, backed by
`lib/people/directory-search.ts`), and one guard in front of every lookup by
email, username or handle (`lib/people/lookup-guard.ts`, sweep rules in
`lib/people/lookup-sweep.ts`).

Inventory commands (run from `dashboard/apps/web`):

- Server lookups: `rg -U "\.user\.(findUnique|findFirst|findMany)\(\{\s*where:\s*\{[^}]{0,200}\b(email|username|emails)\b" src`
- Shared searches: `rg -l "findPeople|resolveNamedAccount|searchAccounts|findInviteCandidates" src`
- UI fields: `rg -l "people-picker\"|account-input\"|principal-picker\"|chat-people-picker\"" src` and `rg -n "Username or email" messages/en-US`

Status: **done** = verified by tests in this branch; **guarded** = the server
lookup goes through the guard, the screen keeps its existing component;
**exempt** = not a lookup somebody can probe, with the reason.

## Guard: shared lookup functions (every caller covered through these)

| Site | Status | Verified by |
| --- | --- | --- |
| `lib/people-search.ts` `findPeople` (chat, drive shares, notes, telemetry, firewall, badges, privacy lists, polar sharing, successor, `/api/polar/people`) | done | `test/people`, caller suites |
| `lib/people-search.ts` `resolveNamedAccount` (transfer, org invitations, successor, deploy project, app host, install sharing) - exact, constant time | done | `test/people/lookup-guard.test.ts`, caller suites |
| `lib/people-search.ts` `resolveAccountById` (new; transfer by picked id) | done | transfer suites |
| `lib/rich-text/mention-service.ts` `searchAccounts` (`AccountInput` fields) and the `@` people search | done | mention suites |
| `lib/orgs/invite-search.ts` `findInviteCandidates` (replaces the ad-hoc `rateLimit` in `searchOrgInviteesAction`) | done | `test/orgs/invite-search*.test.ts` |
| `lib/people/directory-search.ts` `searchDirectory` (new; people and organizations as one lookup) | done | `test/people/directory-search.test.ts` |

## Guard: ad-hoc lookups moved onto the guard

Verified by typecheck and the guard's own tests (`guardedLookup` /
`guardedBatch`); none of these functions had a dedicated test before, and none
was added for the one-line wrap.

| Site | Status | Notes |
| --- | --- | --- |
| `lib/orgs/org-service.ts` `addTeamMember` (email/username on the roster) | done | exact; caller now passed from `addTeamMemberAction` |
| `lib/friends-service.ts` `requestFriendByUsername` | done | exact; answer already constant |
| `lib/apps/install-sharing.ts` `invitePlayer` (email) | done | exact |
| `app/(app)/vpn/connect-actions.ts` `grantVpnAccessAction` (admin, email) | done | counted, never blocked (admin) |
| `lib/vault/orgs.ts` `inviteMember` (email) | done | exact; caller passed from `vault/share-actions.ts` |
| `lib/tasks/share-service.ts` `sendTaskByEmail` (list of emails) | done | `guardedBatch`, each address charged |
| `lib/snippet-service.ts` `resolveAccounts` (usernames/emails) | done | `guardedBatch`; terms now normalized with the shared normalizer |
| `lib/calendar-host.ts` `accountsByEmail` | exempt | app-host delivery routing; the answer is never shown to the organizer and there is no caller identity at this layer |
| `lib/chat/e2ee/opaque-service.ts` (sign-in by own email) | exempt | authentication flow, throttled by sign-in limits |
| `app/oauth/accept-invite/actions.ts` (invite's own email) | exempt | reads the address the invite was issued to, not a typed term |
| `lib/mailbox/face-owner.ts` | exempt | internal mailbox ownership, no typed term |
| `lib/username-availability.ts`, `lib/orgs/org-service.ts` slug collision | exempt | availability checks must answer by design; not a person lookup |
| `lib/profile-service.ts`, `lib/people-follow.ts` (public profile by handle) | exempt | public profile pages addressed by URL; out of scope here |
| `lib/people-search.ts` `findAccountsAsAdmin` | exempt | administrators read the whole directory |

## Picker: screens

| Site | Status | Notes |
| --- | --- | --- |
| `components/transfer/transfer-dialog.tsx` (every resource's Transfer) | done | one `DirectoryPicker`: "My account" one click, organizations and people from one search, no kind step; `transferDirectoryAction`; bulk offers organizations only |
| `account/organizations/[slug]/people/invitee-field.tsx` | guarded | stays a text field: an invite may go to an address with no account yet; suggestions come from the guarded `findInviteCandidates` |
| `components/people-picker.tsx` consumers (chat new/add/call, meetings, privacy lists and audiences, security successor, admin announcements/badges/groups/policies, firewall principals, automations alerts, telemetry, drive people-share, polar sharing, soundboard, chat search) | guarded | multi-select people-only pickers; organizations are not a valid target there; backend through `findPeople` |
| `components/account-input.tsx` consumers (drop points, text drop points, drive request, snippet share, org successor, app host, arcade invite, link advanced fields) | guarded | store a typed username/email by design; backend through `searchAccounts` |
| `app/(app)/drive/principal-picker.tsx` -> `drive/access-dialog.tsx` | guarded | people through `findPeople`; teams/roles listed from the caller's own organizations |
| `app/(app)/tasks/task-share.tsx`, `vault/vaults/vaults-view.tsx`, `vpn/vpn-admin-settings.tsx`, `chat/meetings/meeting-invitation.tsx`, `admin/users/invite-dialog.tsx` (email inputs) | guarded / exempt | task, vault and VPN lookups guarded server-side; meeting and instance invites send to an address and look nobody up |

## Not done in this branch

- The multi-select `PeoplePicker` and the text-storing `AccountInput` were not
  rebuilt on top of `DirectoryPicker`; they search people only and are guarded.
  Folding them into one component needs a multi-select mode in
  `DirectoryPicker` and a migration of their 30+ screens.
