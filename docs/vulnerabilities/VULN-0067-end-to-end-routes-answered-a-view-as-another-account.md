---
id: VULN-0067
title: An administrator viewing as an account could act in its name on the end-to-end encryption routes
status: fixed
severity: high
cwe: CWE-863
stride: Information Disclosure
location: dashboard/apps/web/src/lib/chat/e2ee/mls-handler.ts
component: chat-e2ee
reachability: ADMIN
exploitability: EASY
confidence: 95
discovered: 2026-12-27
last_seen: 2026-12-27
fixed: 2026-12-27
fix_commit:
---

## Summary
A "view as user" session swaps the session's identity to the viewed account
(`identityFor`, `lib/session.ts`). The end-to-end routes took that identity as
the account's own: `/api/e2ee/mls` ran every op (it only left the device unbound
to a session), `/api/e2ee/keys` refused only the hand-over ops, the key log
refused nothing, the encrypted Drive refused changes but not reads, and the
vault's actions did not look at the view at all. Opening a chat was enough: the
page registered a device and published its key packages with nothing to press.

## Root cause / data flow
Each route asked `backgroundUser()` / `requirePermission()` for a user and never
asked `viewingAs`, except for single ops. An MLS credential is the address
`account/device` with a signature key the device made itself; members add every
device `claim-key-packages` hands out, so a device registered from the view was
added to the account's sealed groups at the next member's send.

## Impact
From that point the administrator's browser could decrypt what was sent to those
groups, send sealed messages signed as that account, and retire its devices. An
account with no chat key yet had one made and held by that browser
(`create-account-key`), so history keys would then be sealed to it. Recovery
code and passkey locks could be replaced or deleted, and a vault created,
emptied or a client approved for it. History sealed to an existing account key
stayed closed: its private half never leaves that account's devices.

## Fix
While `viewingAs` is set the MLS, account-key, key-log, encrypted Drive and
sealed chat routes and actions answer 403 (or a plain sentence), history and
unread answers carry no sealed content, and the vault is closed. The page opens
no device (`lib/chat/e2ee/view-only.ts`) and says what cannot be read there.

A device registered from a view before this change is not removed by it: it has
no session recorded, so it retires only after the inactivity limit (30 days by
default), or when the account removes it.

## Test
`test/chat/e2ee/view-as-refusal.test.ts`, `test/drive/e2ee/handler.test.ts`,
`test/chat/e2ee/device-client-record.test.ts`.
