# BUG-0321: The tagged-messages scan times out on a busy CI shard

- Area: CI
- Status: Fixed
- Reported: 2026-12-06, on PR #1391 (web tests 3/8), unrelated to the change under test
- Where: `dashboard/apps/web/test/i18n/tagged-messages.test.ts`

## What happened

`every tagged message in every app > is formatted so its tags render, in 'web'`
parses every source file of the web app with the TypeScript parser. On a shard
that shares its runner with the rest of the suite it went past vitest's default
30 s and failed with `Test timed out in 30000ms`, holding a pull request back
until the job was run again.

## Fix

The scan is fixed work, not a wait, so it gets an explicit 120 s timeout instead
of a retry.
