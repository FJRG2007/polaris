# BUG-0467: Code review pages and rules stayed under Automations

- Area: Polar, Code review
- Status: Fixed, not verified on a deployment
- Reported: 2026-12-25
- Where: dashboard/apps/web/src/app/(app)/polar/code-review, lib/automations/service.ts

## Seen

Code review's runs, orchestration, settings and setup pages sat in the
Automations rail, and each repository's review rule ("owner/repo: Pull request
opened") was listed among the automations.

## Cause

The move of Code review into Polar covered its main pages only. Repository rules
moved into automations had no list of their own.

## Changed

- The four pages live under /polar/code-review, with no redirect. Links stored
  before the move are read as the new address.
- The Automations list leaves out automations whose `legacyRef` starts with
  `agent:`; each repository's page lists them. Dispatch is unchanged.

## Verified

Unit tests only. No browser or deployment was exercised.
