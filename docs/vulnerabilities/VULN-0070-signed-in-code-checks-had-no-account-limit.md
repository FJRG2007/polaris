---
id: VULN-0070
title: Second-step codes checked from a signed-in session had no per-account limit
status: fixed
severity: medium
cwe: CWE-307
stride: Elevation of privilege
location: dashboard/packages/auth/src/code-guards.ts
component: auth
reachability: AUTHENTICATED
exploitability: MODERATE
confidence: 90
discovered: 2027-01-01
last_seen: 2027-01-01
fixed: 2027-01-01
fix_commit:
---

## Summary

The `/two-factor/verify-*` routes called with a session cookie could be asked without limit per account.

## Root cause / data flow

better-auth applies its lockout only to a pending sign-in; with a session only a per-address limiter held in memory remains.

## Impact

Somebody holding a stolen session could guess codes from many addresses.

## Fix

Ten wrong codes per session and thirty per account in 15 minutes, counted in the database before the check. The sign-in lockout is not touched, so it cannot be used to keep the owner out.

## Test

`dashboard/packages/auth/test/two-factor/code-guards.test.ts`.
