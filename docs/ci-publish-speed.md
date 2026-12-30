# How long publishing the dashboard takes

Push to `main` -> `latest` moved, in `.github/workflows/dashboard-publish.yml`.
Target: under 15 minutes. It is not met yet; this page records where the time
goes so the next change starts from numbers.

## Measured, 2026-12-29/30

The `web` job (builds the dashboard image), four successful runs:

| Run | Job | `core-rs-bindings` | image build step | layer cache save |
| --- | --- | --- | --- | --- |
| 52555845003 | 38 min | 196 s | 2010 s | - |
| 52631906318 | 38 min | 187 s | 1791 s | 199 s |
| 52658431150 | 27 min | 139 s | 1389 s | - |
| 52745972452 | 30 min | 145 s | 1416 s | 159 s |

("-" is under 30 s.)

Inside the image build of run 52745972452:

| Part | Time |
| --- | --- |
| base images, build context, manifests | about 2 min |
| `npm ci` (dependency layer missed) | 77 s |
| workspace packages | 115 s |
| `next build` compile, server | 11.8 min |
| `next build` compile, client | 114 s |
| page data and static pages | 215 s |
| traces, export, push | about 1 min |

The webpack compile is the critical path. It runs without a compile cache on
purpose: carrying one cost more than it saved (see the `web` job's comments).

The suites are not on the critical path when runners are free: they start with
the image jobs (`needs: changes`), and the longest (typecheck, lint, test) is
about 18 minutes against the image's 30. A tree that already passed them is not
run again (`.github/scripts/ci-tree-pass.mjs`). On run 52745972452 they ran late
because no runner was free, and no record existed for a tree pushed straight to
`main`.

Waiting is the other half. Publishes run one at a time, so a push also waits out
the run already building.

## Changes

| Change | Expected saving | Applies when |
| --- | --- | --- |
| Built Rust bindings cached by a hash of their inputs | 2-3 min of `web` and `app-bundles` | the crates, lockfile, compiler and runner image are unchanged; not the first run |
| Layer cache saved in `web-cache`, which nothing waits on | 2.5-3 min before `latest` moves | every publish that builds the image |

Both are estimates from the step times above until a publish has run with them.

## What is left to get under 15 minutes

In order of what each could save. None is done; each needs a measurement in CI.

1. A faster compile. The server compile alone is most of the budget. Candidates:
   Turbopack (`next build --turbopack`, beta in Next 15.5, and the config has a
   `webpack` hook to port), or `experimental.serverMinification: false`.
2. Faster machines: Polaris runners for the image job (virtual-machine pools).
3. The workspace packages in a layer of their own, so a change to the app alone
   skips their 115 s (about two thirds of recent merges change no package).
4. Building the images of two commits at once and serializing only the tag,
   which removes the wait for the run ahead. The tag would then have to refuse
   to move `latest` backwards.
