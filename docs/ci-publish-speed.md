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
| Built Rust bindings cached by a hash of their inputs | 2-3 min of `web` and `app-bundles` | crates, lockfile, compiler and runner image unchanged |
| Layer cache saved in `web-cache`, which nothing waits on | 2.5-3 min before `latest` moves | every publish that builds the image |
| Workspace packages in a layer of their own | 2-3 min of the image build (115-172 s measured for that step) | nothing under `dashboard/packages` or the lockfile changed (about two thirds of recent merges) |
| Publishes no longer wait for the one ahead | up to a whole run (about 35 min) | a push lands while another publish is running |

The savings are estimates from measured step times until publishes have run.

## Compile: measured and rejected

One dry run of each on `ubuntu-latest` (run 52790860294), same commit:

| Variant | Compile | `.next/server` | Result |
| --- | --- | --- | --- |
| webpack, as shipped | 18.1 min | 1294 MB | passes, 2613 files in the integrity manifest |
| `experimental.serverMinification: false` | 19.4 min | 1624 MB | passes; no faster, and bigger |
| `next build --turbopack` (beta in 15.5) | - | - | build worker killed (out of memory) after 6 min |

Turbopack also ignores the `webpack` hook in `next.config.mjs`
([docs](https://nextjs.org/docs/15/app/api-reference/turbopack)) and has no
`extensionAlias` ([next.js#82945](https://github.com/vercel/next.js/issues/82945)),
both of which this app uses. Worth measuring again on Next 16.

The same compile took 13.7 min on the publish's runner: hosted runners vary.

## How overlapping publishes stay in order

Each job that moves something a deployment reads has its own concurrency group
([`queue: max`](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)),
and asks `.github/scripts/publish-superseded.mjs` whether a newer commit already
published it. `ghcr-prune.yml` deletes nothing pushed since the oldest publish
still running began.

The price is runners: overlapping publishes each build, and none is cancelled.
If pushes start waiting for machines, give the workflow two concurrency lanes.

## What is left to get under 15 minutes

The compile alone is 14-18 minutes on a hosted runner, so no change to the rest
reaches the target. What is left:

1. Faster machines: Polaris runners for the image job (virtual-machine pools).
2. A smaller compile (fewer routes and heavy imports in the server bundle), or
   Turbopack once it is stable and fits in memory.
