---
id: VULN-0071
title: Remembered browsers came back when the second step was turned off and on again
status: fixed
severity: medium
cwe: CWE-613
stride: Spoofing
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

A browser remembered before the second step was turned off skipped it again once it was turned back on.

## Root cause / data flow

`/two-factor/disable` removes only the pass of the browser that asked.

## Impact

Turning the second step off and on again did not shut out a browser the owner meant to forget.

## Fix

Every pass of the account is removed when the second step is turned off, and again when it is turned on, which covers passes left from before. Other accounts are not touched.

## Test

`dashboard/packages/auth/test/two-factor/code-guards.test.ts`.
