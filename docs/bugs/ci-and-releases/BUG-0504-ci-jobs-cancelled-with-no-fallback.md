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

## Publishing images (virtual-machine pools)

The first fix left every job that builds an image on GitHub's machines: a
contained runner has no container engine, and giving it the server's would hand
the job the server. So a starved queue still stopped the dashboard image from
being published.

A pool can now be "virtual machines": each job boots a fresh Incus VM with its
own container engine and the VM is destroyed after it. The pick step answers a
second label, `vm_label`, for jobs that need an engine, under the same trust
rules as `label`. `dashboard-publish.yml` adopts it the way any repository
does, grants `packages: write` only on the jobs that push, and pushes only from
`main` and tags. The `hostd` and `tunnel` matrix jobs (one leg is arm64) stay
on GitHub's machines.

## Not covered

- An outage of GitHub Actions itself: self-hosted runners take their jobs from
  the same service.
- macOS and iOS jobs: they need a Mac that runs each job in a throwaway machine,
  and Polaris has none.
- arm64 image legs: a virtual machine has its server's processor, so they need
  an arm64 server or GitHub's machines.

## Not verified

No runner has been started: the fence, the caps, a job on a pool, the variable
and the pull request have not run against a real machine or repository.

No virtual machine has been booted either: the image build, the fence's
nftables rules, a job in a VM and an image build inside it are untested on a
real server.
