---
id: VULN-0072
title: A sent code could be switched on as the second step without any code having arrived
status: fixed
severity: low
cwe: CWE-358
stride: Denial of service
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

`/two-factor/enable` with `method: "otp"` turned the second step on with the password alone.

## Root cause / data flow

The library's route, which no Polaris screen calls; Polaris's own path spends a mailed code first.

## Impact

An account could be left asking for a code that never arrives.

## Fix

The `otp` method is refused. `armFactorByEmail` is unchanged.

## Test

`dashboard/packages/auth/test/two-factor/code-guards.test.ts`.
