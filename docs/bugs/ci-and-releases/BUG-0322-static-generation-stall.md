# BUG-0322: "Generating static pages (0/19)" sits for 1.5-2.5 minutes in every dashboard build

- Area: CI, dashboard build
- Status: Explained, not changed (no fix that keeps the build's peak memory)
- Reported: 2026-12-06, measured in the publish and dashboard-ci build logs
- Where: `next build` (Next.js 15.5, `dist/build/index.js`), `dashboard/apps/web/next.config.mjs`

## What happened

Every build printed `Generating static pages (0/19)` and then nothing for 148 s
(publish) or 94 s (dashboard-ci), after which all 19 pages finished within 3 s.
It looked like one page waiting on something.

## Cause

No page waits. Next starts output file tracing (`collectBuildTraces`, nft) in the
main `next build` process right before the static export, and only awaits it at
the end. Tracing keeps the main process busy, so it hands the pages to the
static workers late. The build's memory samples, with per-process CPU time added
for this (PR #1394), show it during the stall (21:03:04 -> 21:04:30):

- the two static workers stayed at 11 s of CPU time throughout, i.e. idle;
- the main process went from 38 s to 3 min 24 s of CPU and from 2.4 to 3.7 GB.

`Collecting build traces` afterwards only shows the ~25 s of tracing left over.

## Why it is not changed

The stall is the tracing work, overlapped with the export; running them one
after the other would take as long. The only switch Next offers,
`experimental.parallelServerBuildTraces`, moves tracing into an extra process
that runs during the server compile - the build's memory peak (BUG-0308) - so it
is left off. Narrowing what is traced (`outputFileTracingExcludes`) would cut the
time but risks files missing from the standalone output, and needs its own change.

## Not verified

The CPU numbers come from one dashboard-ci build; the publish build (inside the
image, no samples) is assumed to behave the same.
