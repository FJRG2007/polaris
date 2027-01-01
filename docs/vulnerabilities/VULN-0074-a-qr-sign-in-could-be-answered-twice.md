---
id: VULN-0074
title: A QR sign-in code could be approved after it had been denied
status: fixed
severity: low
cwe: CWE-367
stride: Tampering
location: dashboard/packages/auth/src/device-login.ts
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

Approve and deny read the code as pending and then wrote unconditionally, so the last of two answers won.

## Root cause / data flow

better-auth 1.7.30 device authorization.

## Impact

A denial could be overwritten by an approval sent at the same moment from the same account.

## Fix

`decideDeviceCode` writes only while the code is pending, unexpired and claimed by that account. The sealed account key is stored on the same condition.

## Test

`dashboard/packages/auth/test/device-login/first-answer.test.ts`.
