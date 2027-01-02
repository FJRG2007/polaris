# BUG-0576: The Runners screens took long to open, every time

- Area: Dashboard
- Status: Fixed, watching
- Reported: 2027-01-02
- Where: `dashboard/apps/web/src/lib/github-runners.ts`,
  `dashboard/apps/web/src/app/(app)/apps/runners/`

## What happened

Overview, Runs, Repositories, a run and the settings showed placeholders for a
long while, and again on every return to them.

## Cause

Read from the code; not timed on a live install.

- Every call to GitHub minted a new installation token first, so each read was
  at least two requests, one after the other.
- Nothing survived leaving a screen except in one tab's memory for the client
  reads; server screens showed their placeholder again on every visit.
- The last run of a row, the setup steps and a repository's CI card waited for
  GitHub again once their minute-long memory ran out. The setup steps asked
  about repositories one after another.
- A run asked for its jobs only after the run itself had answered.
- Each tab of a repository asked the server for the whole page again.

## Fix

- One token per account is held for five minutes, and dropped when GitHub
  refuses it.
- Those three reads answer with the last one and ask again behind it.
- Each screen keeps what it showed (`kept.tsx`, over `snapshot-cache`) and its
  loading boundary paints that. Run lists and runs outlive a reload.
- A run and its jobs are asked together; tabs read by the browser switch in place.
- An index for a pool's jobs since a date.

## Verified

`test/runners/opens-at-once.test.tsx` (runs in CI). Not timed on a live install.

## If it comes back

Which screen, whether it was the first visit, and how long the GitHub
connection takes to answer from that machine.
