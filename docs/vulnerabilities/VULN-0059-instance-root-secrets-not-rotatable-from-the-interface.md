---
id: VULN-0059
title: The instance auth secret and master key cannot be rotated from the interface after a leak
status: open
severity: medium
cwe: CWE-321
stride: Information Disclosure
location: dashboard/packages/config/src/env.ts
component: platform
reachability: NETWORK
exploitability: COMPLEX
confidence: 90
discovered: 2026-11-30
last_seen: 2026-11-30
fixed:
fix_commit:
---

## Summary
`POLARIS_AUTH_SECRET` and `POLARIS_MASTER_KEY` are written to `.env` by the
installer (`env.ts:44-45,67`) and never change. The master key seals every
third-party credential the server holds and the OPAQUE server setup
(`opaque-service.ts:20,57`); the auth secret signs session cookies and seals
TOTP secrets (`packages/auth/src/totp.ts:76`). After a leak of `.env` together
with the database, an attacker can decrypt every stored connector token and
run offline password guesses against each account's OPAQUE record (Argon2id
sets the cost, `packages/chat-crypto/src/password-lock.ts:26-31`). Polaris
offers no way to replace either secret without a terminal.

## Remediation (not built)
A key ring kept on the dashboard's data volume (not `.env`, per CLAUDE.md):
key ids on every sealed value, decrypt with any ring key, seal with the
newest, a resumable re-seal sweep, and the old key dropped only once the sweep
reports zero values left. The auth secret needs better-auth to accept the
ring, TOTP rows re-sealed, and every session ended (now possible from Admin >
Security). The OPAQUE server setup cannot be re-sealed into something a past
copy does not open: after a full leak, every password lock must be re-made at
each account's next sign-in.

## Mitigation shipped
2026-11-30: Admin > Security "Respond to a breach" ends every session and
extension connection, forgets every remembered browser and tells every
account in-app, with no terminal. docs/incident-response.md, playbook 3.
