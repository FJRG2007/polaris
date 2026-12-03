# BUG-0280: the dashboard build was cut off at 40 minutes and every PR had to run again

- **Area:** CI
- **Status:** Fixed, watching
- **Reported:** 2026-12-03, found while landing pull requests
- **Fixed in:** this change

## What happened

The `build` job of Dashboard CI was cancelled with no error on #1302, #1321,
#1330 and others. Its log had no failing step: the job hit its
`timeout-minutes: 40` while `next build` was still compiling.

## Why

A green build takes 21-36 minutes: the webpack compile alone is 9.4-17.4
minutes, and static generation and traces add 4-5 more, with the Next.js build
cache restored. Memory is not the cause (about 13 GB free, no swap). On a
slower runner the same build passes 40 minutes, and the cancelled job means a
rerun of the whole build, which costs more runner time than the minutes it
was meant to save.

## Fix

`timeout-minutes: 60` on the `build` job in `.github/workflows/dashboard-ci.yml`.
A build that is genuinely stuck still ends; one that is only slow finishes.

## Still open

The compile time itself. Cutting it (smaller client bundles, fewer routes
compiled per build) is what brings the job back under 40 minutes.
