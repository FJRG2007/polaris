# BUG-0289: the script tests failed on every push to main, because the packages were never built

- **Area:** CI
- **Status:** Fixed, watching
- **Reported:** 2026-12-03, found by the integrator on main 00b1c88370 and 8d58b80bcf
- **Fixed in:** this change

## What happened

Dashboard CI failed on main for 00b1c88370 and 8d58b80bcf, both changes to CI
files only. The one red job was `script tests`: 54 tests passed and
`scripts/test/readme-media.test.mjs` failed with `Build failed with 406 errors`,
every one of them `Could not resolve "@polaris/core"` - `./dist/index.js` was
not found.

## Why

The `script tests` job (BUG-0277) runs `npm run test:scripts` straight after
`npm ci`. The readme-media test bundles the app's own screens with esbuild, and
those screens import the workspace packages through their `dist/`, which only
exists once the packages are built. The `checks` job runs the same tests after
its typecheck has built them; the standalone job never built anything, so it
failed whenever it was the one that ran - a change to CI files only, or a push
to main.

## Fix

The job runs `npm run build:packages` before the tests, the same build the rest
of the pipeline uses.

## Still open

Nothing, once a push to main shows `script tests` green.
