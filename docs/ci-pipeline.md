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
