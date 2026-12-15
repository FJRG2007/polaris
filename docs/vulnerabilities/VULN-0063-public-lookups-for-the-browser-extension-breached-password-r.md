---
id: VULN-0063
title: Public lookups for the browser extension (breached-password range, release metadata, package) had no per-address limit
status: fixed
severity: low
cwe: CWE-770
stride: Denial of service
location: dashboard/apps/web/src/app/api/polaris/pwned/[prefix]/route.ts
component: api
reachability: UNAUTHENTICATED
exploitability: EASY
confidence: 90
discovered: 2026-12-15
last_seen: 2026-12-15
fixed: 2026-12-15
fix_commit:
---

## Summary

`/api/polaris/pwned/<prefix>`, `/api/polaris/extension` and `/api/polaris/extension/firefox` answer without a session by design, and each can cause an outbound request (the breach corpus, the release lookup, a package download) with no ceiling per caller.

## Root cause / data flow

The routes validated their input but counted nothing.

## Impact

A loop from one address spends the instance's outbound bandwidth and the upstream's goodwill.

## Fix

A shared `publicLimit` (`lib/public-limit.ts`) counts per address and answers 429 with `Retry-After`; the three routes call it first (120, 60 and 20 per minute).

## Test

`dashboard/apps/web/test/security/exposure-inventory.test.ts` keeps the public list explicit; route tests mock the limiter.
