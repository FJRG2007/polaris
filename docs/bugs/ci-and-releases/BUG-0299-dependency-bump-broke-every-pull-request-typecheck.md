# BUG-0299: a dependency bump on main broke the typecheck of every pull request

- **Area:** CI
- **Status:** Fixed
- **Reported:** 2026-12-04, found by the integrator on #1340, #1345, #1350, #1351 and #1352
- **Fixed in:** 8c4275ba30

## What happened

After c21bc722bb raised dompurify to 3.5.1 on main (the audit gate refused
GHSA-hrxw-jjj6-2g2j), the `typecheck, lint, test` and `build` jobs of every open
pull request failed on `src/lib/polar/export-picture.ts(117,31): 'clean' is
possibly 'null'`. Main's own run of c21bc722bb was green.

## Why

dompurify 3.5's types declare the `RETURN_DOM` result as possibly null. A push
to main runs only the jobs its change reaches, and a lockfile and manifest edit
did not select the web typecheck, so the break first showed on the pull
requests that merged main.

## Fix

The export page treats an empty sanitized result as no content
(`clean?.childNodes ?? []`). Every open pull request merged main again.

## Still open

A change to `package.json` or the lockfile of the web app should select its
typecheck on main; it does not today.
