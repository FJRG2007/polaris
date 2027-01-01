---
id: VULN-0073
title: Passkey sign-in passed a value of any shape into a database filter
status: fixed
severity: low
cwe: CWE-943
stride: Tampering
location: dashboard/packages/auth/src/code-guards.ts
component: auth
reachability: UNAUTHENTICATED
exploitability: MODERATE
confidence: 90
discovered: 2027-01-01
last_seen: 2027-01-01
fixed: 2027-01-01
fix_commit:
---

## Summary

`response.id` of `/passkey/verify-authentication` went into the credential lookup as sent.

## Root cause / data flow

The route's schema is a record of anything.

## Impact

An anonymous request could make the lookup match other rows. The signature check that follows still refused it.

## Fix

The id must be a string of 1 to 1500 characters before the library sees it. The other body values that reach a filter are typed as strings.

## Test

`dashboard/packages/auth/test/two-factor/code-guards.test.ts`.
