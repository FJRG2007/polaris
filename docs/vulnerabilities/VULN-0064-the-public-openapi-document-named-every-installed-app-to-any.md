---
id: VULN-0064
title: The public OpenAPI document named every installed app to anybody
status: fixed
severity: low
cwe: CWE-200
stride: Information disclosure
location: dashboard/apps/web/src/app/api/openapi.json/route.ts
component: api
reachability: UNAUTHENTICATED
exploitability: TRIVIAL
confidence: 90
discovered: 2026-12-15
last_seen: 2026-12-15
fixed: 2026-12-15
fix_commit:
---

## Summary

`/api/openapi.json` is public so client generators work, but it also listed the routes of each installed app, which tells a stranger which apps an instance runs.

## Root cause / data flow

The document was built from the core routes plus `appApiRoutes()` for every caller.

## Impact

Fingerprinting of the instance's installed apps without an account.

## Fix

A caller without a session gets the core routes only; the app routes are added for a signed-in reader or a valid API key. The answer is `private` and `Vary: cookie, authorization`.

## Test

`dashboard/apps/web/test/security/exposure-inventory.test.ts` (route stays on the public list with its reason).
