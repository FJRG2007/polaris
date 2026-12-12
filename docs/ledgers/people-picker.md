# People and organization picker, and the lookup guard

One picker for choosing a person or an organization by typing
(`apps/web/src/components/directory-picker.tsx`, backed by
`lib/people/directory-search.ts`), and one guard in front of every lookup by
email, username or handle (`lib/people/lookup-guard.ts`, sweep rules in
`lib/people/lookup-sweep.ts`).

Inventory commands (run from `dashboard/apps/web`):

- Server lookups: `rg -U "\.user\.(findUnique|findFirst|findMany)\(\{\s*where:\s*\{[^}]{0,200}\b(email|username|emails)\b" src`
- Shared searches: `rg -l "findPeople|resolveNamedAccount|searchAccounts|findInviteCandidates" src`
- UI fields: `rg -l "directory-picker\"|principal-picker\"|chat-people-picker\"" src` and `rg -n "Username or email" messages/en-US`
- Transfers: `rg -n "export async function \w*[Tt]ransfer\w*Action" src/app`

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

Each direct lookup has its own test under `test/people/direct-lookups/`, with
the guard mocked: the lookup goes through it with the expected scope and
normalized term, as the right caller, and a refused lookup reads nothing.

| Site | Status | Notes |
| --- | --- | --- |
| `lib/orgs/org-service.ts` `addTeamMember` (email/username on the roster) | done | exact, scope `team`; `team-member.test.ts` |
| `lib/friends-service.ts` `requestFriendByUsername` | done | exact, scope `friend`; `friend-request.test.ts` |
| `lib/apps/install-sharing.ts` `invitePlayer` (email) | done | exact, scope `games`; `invite-player.test.ts` |
| `app/(app)/vpn/connect-actions.ts` `grantVpnAccessAction` (admin, email) | done | counted, never blocked (admin); `vpn-grant.test.ts` |
| `lib/vault/orgs.ts` `inviteMember` (email) | done | exact, scope `vault`; `vault-invite.test.ts` |
| `lib/tasks/share-service.ts` `sendTaskByEmail` (list of emails) | done | `guardedBatch`, each address charged; `task-email.test.ts` |
| `lib/snippet-service.ts` `resolveAccounts` (usernames/emails) | done | `guardedBatch`, normalized terms; `snippet-invites.test.ts` |
| `lib/calendar-host.ts` `accountsByEmail` | exempt | app-host delivery routing; the answer is never shown to the organizer and there is no caller identity at this layer |
| `lib/chat/e2ee/opaque-service.ts` (sign-in by own email) | exempt | authentication flow, throttled by sign-in limits |
| `app/oauth/accept-invite/actions.ts` (invite's own email) | exempt | reads the address the invite was issued to, not a typed term |
| `lib/mailbox/face-owner.ts` | exempt | internal mailbox ownership, no typed term |
| `lib/username-availability.ts`, `lib/orgs/org-service.ts` slug collision | exempt | availability checks must answer by design; not a person lookup |
| `lib/profile-service.ts`, `lib/people-follow.ts` (public profile by handle) | exempt | public profile pages addressed by URL; out of scope here |
| `lib/people-search.ts` `findAccountsAsAdmin` | exempt | administrators read the whole directory |

## Picker: screens

One component, `components/directory-picker.tsx`, in three modes: `single`
(one person or organization), `multiple` (people and organizations as chips,
with fixed options such as the caller's organizations listed before anything is
typed) and `text` (stores
the username or address typed; comma lists; FormData-friendly). The old
`components/people-picker.tsx` and `components/account-input.tsx` are removed.
Verified by `test/components/directory-picker.test.tsx` (every mode), the
typecheck, and every suite that renders the screen (named where one exists).

| Site | Mode | Status | Verified by |
| --- | --- | --- | --- |
| `components/transfer/transfer-dialog.tsx` (every resource's Transfer) | single | done | transfer suites |
| `account/privacy/audience-dialog.tsx` | multiple | done | picker suite, typecheck |
| `account/privacy/lists-card.tsx` | multiple | done | `test/account/list-filter.test.tsx` |
| `account/security/successor-card.tsx` | multiple (max 1) | done | `test/account/successor-dialog.test.tsx` |
| `admin/announcements/announcements-view.tsx` | multiple | done | picker suite, typecheck |
| `admin/badges/badges-admin.tsx` | multiple | done | picker suite, typecheck |
| `admin/groups/groups-admin.tsx` | multiple | done | `test/admin/i18n/groups.test.tsx` |
| `admin/policies/policies-admin.tsx` | multiple | done | picker suite, typecheck |
| `apps/firewall/login-principals.tsx` | multiple | done | `test/access/login-principals.test.tsx` |
| `automations/[id]/alert-fields.tsx` | multiple | done | picker suite, typecheck |
| `chat/chat-people-picker.tsx` (new direct, new channel, add people, call room) | multiple | done | `test/chat/group-people-picker.test.tsx`, chat suites |
| `chat/meetings/invitations-dialog.tsx` | multiple | done | picker suite, typecheck |
| `chat/meetings/meetings-view.tsx` | multiple | done | picker suite, typecheck |
| `chat/s/[spaceId]/soundboard/space-soundboard-view.tsx` | multiple | done | picker suite, typecheck |
| `chat/search-panel.tsx` | multiple (max 1) | done | picker suite, typecheck |
| `drive/people-share-dialog.tsx` | multiple | done | drive suites |
| `telemetry/alert-rules.tsx`, `telemetry/issue-dialogs.tsx` (+ `issue-stream`, `telemetry-view` types) | multiple | done | picker suite, typecheck |
| `components/polar/polar-sharing.tsx` | multiple | done | picker suite, typecheck |
| `drive/principal-picker.tsx` -> `drive/access-dialog.tsx` | single | done | drive suites; groups stay a dropdown of the caller's own |
| `account/organizations/[slug]/people/invitee-field.tsx` | text | done | org suites; an invite may go to an address with no account, so it stores what is typed |
| `account/organizations/[slug]/settings/successor-card.tsx` | text | done | picker suite, typecheck |
| `drive/drop-points/[id]/drop-point-detail.tsx` | text (multiple) | done | drive suites |
| `drive/drop-points/new-text-drop-point-button.tsx` | text (multiple) | done | drive suites |
| `drive/drop-points/text/[id]/text-drop-point-detail.tsx` | text (multiple) | done | drive suites |
| `drive/request-dialog.tsx` | text (multiple) | done | drive suites |
| `drive/snippets/share-snippet-dialog.tsx` | text (multiple) | done | drive suites |
| `components/arcade/game-invite-dialog.tsx` | text | done | picker suite, typecheck |
| `components/link-advanced-fields.tsx` | text (multiple) | done | `test/components/link-advanced-limits.test.ts` |
| `components/app-host/client.tsx` `accountInput.AccountInput` (calendar attendees and proposals, game-server players) | text | done | host contract kept; `test/build/app-host-contract.test.ts`, game-server and calendar suites |
| `tasks/task-share.tsx`, `vault/vaults/vaults-view.tsx`, `vpn/vpn-admin-settings.tsx`, `chat/meetings/meeting-invitation.tsx`, `admin/users/invite-dialog.tsx` (email inputs) | - | exempt | addresses to send to, not accounts to find; task, vault and VPN lookups are guarded server-side |
| `drive/send-dialog.tsx` (send to people and organizations) | multiple (organizations up front) | done | `test/drive/send-dialog.test.tsx` |
| `drive/quick-send/quick-send-view.tsx` | multiple | done | `test/drive/quick-send-picker.test.tsx` |
| `notes/notebook-dialogs.tsx` (a notebook's people) | single (acts on pick) | done | `test/notes/notebook-people-picker.test.tsx` |
| `account/friends/friends-view.tsx` (add friend) | text (acts on pick; Enter asks by handle) | done | `test/account/add-friend-picker.test.tsx`, `test/chat/remove-friend-everywhere.test.tsx` |
| `tasks/task-share-sheet.tsx` | - | exempt | chooses conversations; a person found by name is merged into the same list as a chat, so it is a conversation chooser, not an account picker; its search is guarded server-side |
| game servers `minecraft-players.tsx`, `ark-panel.tsx` (`findXPlayerByUserAction`) | - | exempt | one exact lookup of a linked game account on a button press, not a list |

## Throttled lookups

One sentence for every throttled or blocked lookup, `components.directory.throttled`
("Too many searches, try again in N min.", es-ES alongside), mapped from
`LookupThrottled` with `throttledMinutes()` in each search action;
`/api/polar/people` answers 429 with `Retry-After`, never 500.
Drive's `findTransferPeopleAction` (send dialog, quick send) answers it the
same way: `test/drive/transfer-people-throttled.test.ts`.

## Transfers: a fresh second factor every time

`lib/transfer/second-factor.ts` `withTransferProof` is the one guard every
caller runs the move through (`transferProofRefusal` stays for a caller with
nothing to hand back). No second factor: refused with "Set up two-step sign-in
to transfer." and a button to `/account/security/two-factor`
(`components/transfer/second-factor-notice.tsx`). Otherwise it needs a proof
for `ownership-transfer` this session gave a moment ago, and spends it before
the move runs: the next transfer asks again. A move that throws, or whose
answer counts as failed, gives the spent proof back for what was left of its
window, so a transfer refused for another reason does not also cost a new
code. `transferNeedsProof`: a move to your own account skips it only when the
thing is already yours or sits in an organization you alone own with nobody
else on its roster.

| Site | Status | Verified by |
| --- | --- | --- |
| `app/(app)/transfer-actions.ts` `transferAction` (projects, servers, computers, cloud accounts, installs, task spaces, groups) | done | `test/transfer/actions-second-factor.test.ts` |
| `app/(app)/transfer-actions.ts` `bulkTransferAction` | done | `test/transfer/actions-second-factor.test.ts` |
| `app/(app)/account/organizations/actions.ts` `transferOrgAction` (organization ownership) | done | `test/transfer/org-and-group-second-factor.test.ts` |
| `app/(app)/chat/actions.ts` `transferGroupAction` (chat group ownership: settings dialog and member menu) | done | `test/transfer/org-and-group-second-factor.test.ts` |
| `app/(app)/drive/transfer-actions.ts` `sendTransferAction` (files, when moved) | done | `test/transfer/org-and-group-second-factor.test.ts`; a copy changes no hands and does not ask |
| the guard itself | done | `test/transfer/second-factor.test.ts` |
| `app/(app)/chat/meeting-actions.ts` `transferHostAction` | exempt | hands over hosting a live call, not ownership of anything |

Copy: every transfer screen says "Transfer" / "Transfer to" / "Choose who"
(es-ES "Transferir" / "Transferir a" / "Elige a quién"), including the
organization's ownership card and the chat group's.

## Not done in this branch

- Step-up has no passkey proof in Polaris today; the second factor a transfer
  asks for is whatever the account armed (authenticator or a delivered code),
  never the password.
