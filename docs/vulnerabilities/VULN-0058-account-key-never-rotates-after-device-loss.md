---
id: VULN-0058
title: The account key never rotates, so a stolen device's copy keeps opening the owner's future chat history and Drive key
status: fixed
severity: medium
cwe: CWE-324
stride: Information Disclosure
location: dashboard/apps/web/src/lib/chat/e2ee/account-keys.ts
component: chat-e2ee
reachability: AUTHENTICATED
exploitability: COMPLEX
confidence: 90
discovered: 2026-11-30
last_seen: 2026-11-30
fixed: 2026-11-30
fix_commit: 3dbb8a4c4d
---

## Summary

A device that held the account key (AK) - a stolen laptop, a browser someone
else used - keeps a copy of it. Every history key sealed afterwards for the
owner is sealed to that same AK, and the Drive key (DK) is sealed under it
too. Cutting the device off (sessions, MLS leaf, passkeys) stops it from
fetching anything through Polaris, but anyone who later also reads the
server's data (a backup, a breach) can open the owner's future history keys
and Drive key with the stolen copy. Account keys have a single version.

## Root cause / data flow

`createAccountKey` refuses a second key ("replacing it is a rotation ... a
later phase", `account-keys.ts:56-57`); the browser assumes version 1
(`account-key-client.ts:36`, `drive/e2ee/key-client.ts:22`). Nothing seals a
new AK generation or rewraps DK.

## Exploitation

Requires both a copy of the device's AK (an unlocked device) and later access
to the server's envelopes (a breach, a backup, or a session on the account).

## Remediation (built 2026-11-30)

AK generations, the Keybase per-user-key model: a new AK v(n+1) made on a
trusted device, published to the key log, with the previous generation sealed
under it so old history stays readable; every lock re-sealed (password through
the OPAQUE set flow, passkey PRF on next passkey use, a new recovery kit);
history keys from then on sealed only to v(n+1); a new DK version sealed under
it, with folder keys re-wrapped once Drive holds content. The "Lost or
compromised device" action (`lib/device-sessions/compromised-device.ts`) is
where it plugs in.

Built as described: `chat-crypto/generations.ts` (the chain and the signed
hand-over), `lib/chat/e2ee/account-key-rotation.ts` (start and commit, one
transaction, idempotent), `lib/chat/e2ee/key-rotation-client.ts` (the browser
steps, next key kept in its own device-lock slot before anything is sent),
Account > Security "Rotate my keys", recommended after a lost-device report.
Passkey locks are re-sealed at the next passkey use on a browser holding the
new key rather than during the rotation. Design and limits:
docs/chat-e2ee-mls.md "Account key rotation".

Residual: a conversation's current epoch stays under a history key sealed to
the old generation until its next commit; the root folder key of Drive is
carried over until the tree layer re-keys it.

## Mitigation shipped

2026-11-30: "Lost or compromised device" on Account > Sessions ends the
device's sessions, blocks it, forgets remembered browsers, removes its
passkeys and their chat locks, and retires every other encrypted-chat device,
so the device can no longer fetch envelopes through Polaris.

2026-12-11: the same report also signs out, on that device only, any other
account signed in there, and tells the reporter's organizations - see
docs/session-devices.md "Reaching past the account" and
`lib/device-sessions/compromised-reach.ts`.
