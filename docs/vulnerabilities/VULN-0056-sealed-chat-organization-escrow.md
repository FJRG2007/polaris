---
id: VULN-0056
title: Organization administrators could open any member's sealed chats through quorum recovery
status: fixed
severity: high
cwe: CWE-639
stride: Information Disclosure
location: dashboard/apps/web/src/lib/chat/e2ee/handlers.ts
component: chat-e2ee
reachability: AUTHENTICATED
exploitability: MODERATE
confidence: 90
discovered: 2026-11-29
last_seen: 2026-11-29
fixed: 2026-11-29
fix_commit:
---

## Summary
Sealed chats promised that only a conversation's participants can read it. The
quorum recovery built for "forgot the password and lost every device" broke
that promise: each browser split its account key into shares sealed to the
administrators of the account's first organization (or the instance's
administrators), and every room's history key was also sealed to an
organization recovery key (`ork:<id>`). Two of three custodians - one of one
in an organization with a single administrator - could rebuild a member's
account key or open the history of every sealed room in the organization.

## Root cause / data flow
`recovery-client.ts` and `account-key-client.ts` sealed shares of the account
key to the custodians (`ChatRecoveryShare`); `mls-client.ts`
(`sealToRecoveryKeys`) and `legacy-migration.ts` sealed each history key to
the organization recovery key (`ChatHistoryKey` with recipient `ork:`), whose
private half was itself split among the administrators
(`ChatRecoveryKeyShare`). The request gate (`recovery-service.ts`) only
required a recent password recovery, which an administrator can approve.

## Impact
An administrator, alone or with one other, could read the sealed chats of
anybody in the organization without being a participant, and an attacker who
took over enough administrator accounts could do the same. End-to-end
encryption was escrow in practice.

## Remediation
Escrow removed entirely:
- Deleted `recovery-client.ts`, `recovery-service.ts`, `recovery-opening.ts`,
  `recovery-keys.ts` and `recovery-policy.ts`. The quorum ops in `handlers.ts`
  answer 410 "retired", `recovery-keys` answers an empty list,
  `put-history-keys` drops any `ork:` recipient, and browsers no longer split
  the key or seal to a recovery key.
- Migration `20290120000000_chat_recovery_escrow_removed` deletes every share,
  organization recovery key, open request and `ork:` history key. Members'
  own envelopes are untouched.
- Replacement: a personal recovery kit (chat-crypto `recovery-code`,
  `lib/chat/e2ee/recovery-kit-client.ts`). The account key is sealed under a
  high-entropy code only the person holds; the server stores the envelope and
  cannot open it. Losing every device and the kit loses the sealed history, by
  design.

Tests: chat-crypto `test/recovery-code.test.ts`; apps/web
`test/chat/e2ee/recovery-kit-client.test.ts`, and
`test/chat/e2ee/opaque-password-flows.test.ts` ("the personal recovery kit
ops": the envelope is stored and returned for the current key version only, and
the quorum ops answer 410).

## History
- 2026-11-29: found in review of the sealed chat recovery design, removed the
  same day.
