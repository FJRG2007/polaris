# BUG-0504: CI jobs canceled with no fallback when hosted runners are short

- Area: CI, Runners
- Status: Fixed, watching
- Reported: 2026-12-30

## Seen

While GitHub's service was degraded, macOS and iOS jobs were canceled without
ever getting a machine. The repository had no self-hosted runner and no runner
pool, and no workflow could have used one.

## Cause

Every `runs-on` was a fixed GitHub-hosted label. The Runners screen did not say
what a pool was for, and its contained runners had no CPU, memory, process, disk
or time cap and could reach the machine and the LAN. With pull requests turned
off and "Everything else" on, the job guard let a fork's pull request through.

## Changed

- Runners is a generic feature for any connected repository. Each one, and each
  of its workflows, picks GitHub only, failover, Polaris first or shorter queue.
  Polaris keeps the choice in the repository variable `POLARIS_CI`, with a lease
  it renews while the runners are up (`lib/runners/ci-repos.ts`).
- A workflow follows it through `.github/actions/polaris-runner`, which Polaris
  adds by pull request after showing the changed lines
  (`lib/runners/adopt-workflow.ts`). This repository adopted it the same way for
  the web test shards of `dashboard-ci.yml`. Guarded by
  `.github/scripts/polaris-runner.test.mjs`: a fork's run never leaves GitHub's
  machines.
- Contained runners are capped and fenced off from private addresses
  (`packages/core/src/runner-fence.ts`, `crates/polaris-hostd/src/deploy.rs`).
- Code review runs on "This server" had the whole LAN and every port the machine
  publishes in reach, with a shell reading untrusted pull request code. They now
  get the same fence, with a route only to the callback address.
- A public repository is only served by a contained pool.
- The guard refuses pull requests whenever their event is off.
- The Runners screens are Overview, Repositories (secrets included) and Runs.

## Not covered

- An outage of GitHub Actions itself: self-hosted runners take their jobs from
  the same service.
- macOS and iOS jobs: they need a Mac that runs each job in a throwaway machine,
  and Polaris has none.
- Publishing the dashboard images: building them needs a container engine, and
  handing one to a contained job is handing it the machine. Those jobs stay on
  GitHub's machines.

## Not verified

No runner has been started: the fence, the caps, a job on a pool, the variable
and the pull request have not run against a real machine or repository.
