# BUG-0371: The dependency audit blocked every PR on two MongoDB driver advisories

- Area: CI, dependencies
- Status: Fixed (PR #1513)
- Reported: 2026-12-10
- Where: `dashboard/apps/web/package.json`, `dashboard/package.json`,
  `dashboard/package-lock.json`

## What happened

- The production-dependency audit in "typecheck, lint, test" failed on PRs that
  did not touch dependencies. It was first seen on #1512.

## Cause

- Two new advisories hit the `mongodb` driver used by the data browser:
  GHSA-qmhq-mh7j-xr7c (critical, fixed only in 7.8.0) and GHSA-77w5-j825-v4qm
  (high). A second copy came in through `@better-auth/mongo-adapter`.

## What was changed

- The web app uses `mongodb` 7.8.0. A root override makes the adapter's copy
  resolve to it too; the adapter's peer range already allows ^7.
- The lock was regenerated with npm 10, CI's major, and `npm ci --dry-run`
  passes.
- The driver's only importer, `lib/data/drivers/mongo.ts`, uses APIs that did
  not change in 7.x.

## Not verified

- Against a live MongoDB server.
