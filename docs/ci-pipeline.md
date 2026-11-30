# CI pipeline: how a commit reaches production

How the dashboard and its service images get from a push to the `latest` tag
every install pulls, what each stage costs, and the rules that keep a failure
cheap to fix. Numbers are wall-clock minutes measured from the GitHub API
(`gh run view <id> --json jobs`), never estimates.

## Baseline (2026-11-27 -> 2026-11-30, before the overhaul)

### Publish dashboard image, whole runs

Last 60 runs on main (2026-11-27 21:50Z -> 2026-11-30 12:57Z):

| Outcome | Runs | Average | Max |
| --- | --- | --- | --- |
| success | 19 | 77 min | 238 min |
| failure | 9 | 84 min | - |
| cancelled (a queued run replaced by a newer push) | 31 | - | - |

The last successful publish before the overhaul was 2026-11-29 20:22Z: production
went ~17 h without an update while main took 277 commits (83 of them merges).
Failures came late: every failing run of 2026-11-29/30 failed in `held-back`,
after the web image had been built, because a web test shard or the typecheck
failed - checks that had never run on the branch, since Dashboard CI on a main
push skips them and Publish was their only run.

### Publish dashboard image, per stage

From runs 46310178696, 46324318856, 46332003388, 46402388772, 46407758879 and
46410132265 (minutes; the run's own span excludes the time it queued):

| Stage | Minutes | On the critical path |
| --- | --- | --- |
| queued behind the previous publish (`concurrency`, never cancelled) | 0 - 49 | yes |
| `web` job, total | 43 - 52 | yes |
| - core-rs bindings | 2.6 - 3.1 | yes |
| - image build (`docker/build-push-action`) | 22 - 25 | yes |
| - "Export the app bundles" | 17 - 20 | yes |
| `dashboard-ci / typecheck, lint, test` | 11 - 13 | no |
| `dashboard-ci / web tests (n/8)` | 6 - 11 each | no |
| `dashboard-ci / web MLS devices` | 5 - 6.5 | no |
| `rust-ci (tunnel)` / `rust-ci (hostd)` | 5.5 - 6 / 0.7 - 1 | no |
| `vision` / `face` | 10 - 13 / 5 - 6 | no |
| other service images | 0.6 - 4 each | no |
| `tag` (waits for every image and suite) | 0.5 - 0.8 | yes |
| run span (first job start -> last job end) | 48 - 92 | |

Two findings drive most of the overhaul:

1. "Export the app bundles" rebuilt the whole Next.js app a second time. It
   builds the `app-bundles` target `FROM builder`, but without the
   `POLARIS_CORE_RS_REQUIRED=1` build argument the image build passes, so the
   `npm run build` layer had a different cache key and ran again (17-20 min).
   The integrity export, which does pass the argument, takes seconds.
2. One `tag` job moved every image's tag and needed every image and every
   suite, so the slowest or reddest job decided when, and whether, the web image
   shipped.

### Dashboard CI

| Event | Span | Critical path |
| --- | --- | --- |
| pull request (full suite) | 31 - 32 min | `build` (Next build + `typecheck:web`), 31 min |
| push to main (standalone apps only) | 4 - 6 min (to 62 when queued) | `standalone apps` |
| push to a branch without a pull request | no run at all | - |

Agents push branches without opening pull requests, so most changes reached
main without the web shards, the typecheck or the version guards ever running.
The tunnel daemon's version guard (`ci.yml` `tunnel-version`) ran on pull
requests only, and the device plugins' version guard ran on main only.

## How it works now

### Test once, reuse the result

Every Dashboard CI job (typecheck/lint/packages, standalone apps, the eight web
shards, the MLS devices, the app build) starts by computing a fingerprint of
everything it reads (`.github/scripts/ci-inputs.sh`: git's tree hashes of
`dashboard/`, `crates/`, `vendor/`, the Cargo files, `.github/actions`,
`.github/scripts`, `dashboard-ci.yml`, plus the runner image) and asking
`.github/actions/ci-pass` whether that job already passed on exactly those
inputs. A hit skips the job's work and names the run that passed; a miss runs the
job and, only if every step succeeded, records a pass.

- Records are artifacts named `ci-pass-<job>-<fingerprint>`, kept 14 days. The
  Actions cache cannot carry them: a branch's cache is readable by that branch
  alone, and the pass has to be found on main and in the publish.
- Only runs of this repository count. A fork's pull request runs its own copy of
  the workflow; its artifacts are ignored.
- A failed, cancelled or partial job never records: the record step is the last
  step and runs only on success.
- The fingerprint is the tree, not the commit, so the branch push that passed and
  the main commit it is fast-forwarded to share it, and so does the publish's call
  of the same suites.

### Fail on the branch, not on main

| Check | Before | Now |
| --- | --- | --- |
| web shards, typecheck, lint, MLS, app build | pull requests only; on main inside Publish | every branch push (a same-repo pull request is skipped: its push ran the same commit) |
| tunnel daemon version (`ci.yml` `tunnel-version`) | pull requests only | also every branch push, from the merge base with main, plus the registry's "already published from other sources" question the publish asks |
| device plugin version guard | main only, inside its publish | also every branch push (`device-plugins.yml` `guard`) |

### Each image ships on its own

- `tag` names the dashboard (and its app bundles) as soon as the web image is
  built and the two dashboard suites passed. It no longer waits for the vision
  and face multi-arch builds or any other image.
- `tag services` names the guard and every sidecar, each on its own result.
- The dashboard's dependency on the tunnel daemon is explicit and minimal: the
  `latest-service-tunnel-<version>` tag it names must be in the registry. A red
  `tunnel-manifest` stays red in its own job and no longer holds the dashboard.
- `changes` measures the web image from the commit `latest` was built from
  (`POLARIS_BUILD_SHA` in the image) when that is newer than the run's base, so a
  run that shipped the web image and failed elsewhere does not make the next push
  rebuild it.
- The app-bundles export reuses the image build's layers (same build arguments),
  instead of building the app a second time.

### What a fix costs now

A red test is found on the branch push, in the shard that failed, about 10-30
minutes after the push instead of two hours after the merge. The fix is another
branch push. That push re-runs the branch's suites: the fingerprint covers the
whole of `dashboard/`, so any source change counts as a new input for every
shard (a per-test affected graph, as Nx or Bazel keep, is the next step and is not
built). After that, main's run and the publish find every pass already recorded
and go straight to the image build. A job lost to the infrastructure (a runner that
went away) is re-run alone with "Re-run failed jobs"; a test that fails
intermittently is a bug to fix, never a reason to re-run.

### Prior art

- Bazel remote caching keys an action's result by the digest of its inputs and replays it: https://bazel.build/remote/caching
- Turborepo hashes a task's inputs and restores its logs and outputs instead of re-running it: https://turborepo.com/docs/core-concepts/remote-caching
- Nx runs only what a change affects and caches computation by input hash: https://nx.dev/ci/features/affected
- Chromium's commit queue reuses a recent successful try job for the same patch instead of re-running it: https://chromium.googlesource.com/chromium/src/+/main/docs/infra/cq.md
- Kubernetes' Tide (Prow) merges only what was tested against the current base, and retests only what is stale: https://docs.prow.k8s.io/docs/components/core/tide/
- GitHub merge queues test the exact merged tree once before it lands: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue
- GitHub restricts a cache to its branch and the default branch, which is why passes are artifacts: https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching
