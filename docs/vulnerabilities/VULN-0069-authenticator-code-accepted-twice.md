---
id: VULN-0069
title: An authenticator code was accepted more than once while it was valid
status: fixed
severity: medium
cwe: CWE-294
stride: Spoofing
location: dashboard/packages/auth/src/totp.ts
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

A six-digit authenticator code stayed good for its whole window (about 90 seconds), at sign-in, at confirmations and for the vault and network sign-in.

## Root cause / data flow

Neither better-auth 1.7.30 nor `verifyTotpForUser` recorded which time step had been used (RFC 6238 section 5.2 asks for it).

## Impact

Somebody who saw or intercepted one code, and had the password or a session, could use it again.

## Fix

`TwoFactor.lastUsedStep`, taken in one conditional write: by `verifyTotpForUser`, and by a hook before `/two-factor/verify-totp`. Only a matching code takes a step. A second use is refused with `TOTP_CODE_USED` and the screens ask for the next code.

## Test

`dashboard/packages/auth/test/two-factor/code-guards.test.ts`.
