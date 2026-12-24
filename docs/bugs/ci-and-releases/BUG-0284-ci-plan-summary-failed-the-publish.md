# BUG-0284: the Dashboard CI plan failed on its own summary, and the publish was held back

- **Area:** CI
- **Status:** Fixed, watching
- **Reported:** 2026-12-03, found while watching the publish of cc139d91bc
- **Fixed in:** this change

## What happened

The publish of cc139d91bc ended `held-back`: "built but not tagged, because a
suite covering it failed". One of those failures was `dashboard-ci / plan`,
whose every real step passed; the job failed on the step that only writes the
plan to the run summary, with no output.

## Why

That step, added with the affected-tests plan (#1333), ended on
`[ -n "$REASON" ] && echo ...`. When there is no web-test reason (a run scoped
to `checks`, as the publish calls it), the test is false, the brace group
returns 1, and under `bash -e` that is the step's exit status. Every publish
that scoped Dashboard CI this way would be held back the same way.

## Fix

Both conditional lines of the summary use `if ...; then ...; fi`, which
returns 0 when the condition is false. The other workflows were swept for a
step that ends on a bare `[ ... ] &&`: none does.
