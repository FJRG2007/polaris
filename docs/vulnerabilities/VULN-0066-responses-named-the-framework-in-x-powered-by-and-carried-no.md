---
id: VULN-0066
title: Responses named the framework in X-Powered-By and carried no X-Content-Type-Options
status: fixed
severity: low
cwe: CWE-693
stride: Information disclosure
location: dashboard/apps/web/next.config.mjs
component: web
reachability: UNAUTHENTICATED
exploitability: EASY
confidence: 90
discovered: 2026-12-15
last_seen: 2026-12-15
fixed: 2026-12-15
fix_commit:
---

## Summary

Every response carried `X-Powered-By: Next.js`, and responses without their own header could be content-sniffed by a browser.

## Root cause / data flow

Framework defaults.

## Impact

Stack fingerprinting for targeted probes; sniffing of a file served with a loose type.

## Fix

`poweredByHeader: false`, and `X-Content-Type-Options: nosniff` on every path from `headers()`.

## Test

`dashboard/apps/web/test/security/response-headers.test.ts`.
