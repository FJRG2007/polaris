---
id: VULN-0068
title: A signed-in session with the password could read the authenticator secret again
status: fixed
severity: low
cwe: CWE-522
stride: Information disclosure
location: dashboard/packages/auth/src/auth.ts
component: auth
reachability: AUTHENTICATED
exploitability: HARD
confidence: 80
discovered: 2027-01-01
last_seen: 2027-01-01
fixed: 2027-01-01
fix_commit:
---

## Summary

The sign-in library serves a route that returns the authenticator's secret after setup. Polaris never uses it, and nothing closed it.

## Root cause / data flow

`refuseProtectedEndpoint` lists the library routes Polaris holds back, and this one was missing. It asked for a session and the password only, and not for the session to be approved first.

## Impact

Somebody with a signed-in session and the password could copy the authenticator and keep producing codes. Found by reading the code; no use of it is known.

## Fix

The route answers 404 to everybody. No Polaris screen or app calls it.

## Test

`dashboard/packages/auth/test/passkeys/registration-gate.test.ts`.
