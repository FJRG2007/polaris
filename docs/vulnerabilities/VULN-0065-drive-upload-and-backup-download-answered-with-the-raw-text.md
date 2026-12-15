---
id: VULN-0065
title: Drive upload and backup download answered with the raw text of an unexpected error
status: fixed
severity: low
cwe: CWE-209
stride: Information disclosure
location: dashboard/apps/web/src/app/api/drive/upload/route.ts
component: api
reachability: AUTHENTICATED
exploitability: MODERATE
confidence: 90
discovered: 2026-12-15
last_seen: 2026-12-15
fixed: 2026-12-15
fix_commit:
---

## Summary

The catch-all branch of both routes returned `error.message` of whatever was thrown, which can name a filesystem path, a driver or a database error.

## Root cause / data flow

The branch was meant for typed refusals worded for the sender but also caught everything else.

## Impact

Internal paths and driver details reached the browser of any signed-in caller who could trigger a failure.

## Fix

Both routes log the error server-side and answer a fixed `Upload failed` / `Not found`. Typed refusals keep their worded messages.

## Test

Covered by review of every `error.message` response in `src/app/api` and the app routes (see docs/security-exposure.md).
