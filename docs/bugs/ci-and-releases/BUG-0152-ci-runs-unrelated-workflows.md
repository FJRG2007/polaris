# BUG-0152: Every commit starts workflows for things it did not touch

- Area: CI (`.github/workflows`)
- Status: Fixed, watching
- Reported: 2026-11-30 (owner)

## Seen

Every push - a docs line, a dashboard fix, a stray file removed from the
repository root - started `rust-core`, `terminal` and `Extension version check`
on main, and `rust-core` and `terminal` twice more on every branch with a pull
request (once for the push, once for the pull request). The owner had been told
this was already solved. On the free plan's 20 concurrent jobs, each of those
runs took a runner from work that mattered while the queue was congested.

## Cause

Measured on the last 15 pushes to main (2026-11-29 to 2026-11-30) and the
branch and pull request runs in the same window, pairing each run with the files
its push changed (`before..after`, which is what GitHub's path filter reads, not
the merge commit against its first parent):

- Every workflow with a `paths` filter ran only for its own inputs: Dashboard
  CI, Publish dashboard image, CI, Desktop, Device plugins, Site, Mobile and TV
  each matched a file they read.
- Three workflows had no `paths` filter at all and ran on every push and pull
  request:
  - `rust-core.yml` (`on: push` with no branches, so also on every tag push:
    `desktop-v*`, `extension-v*`, several a day; and `pull_request`).
  - `terminal.yml` (every branch push and every pull request).
  - `extension-version-check.yml` (every pull request and every push to main).
- They were left unfiltered on purpose: "a filtered workflow never reports, and
  a required check that never reports stays pending forever". Their `changes`
  job then skipped the work, so each run cost a runner start, a full-history
  checkout and an API call, and showed on the commit as a run. But none of them
  is a required check: main has no branch protection and no ruleset
  (`gh api repos/FJRG2007/polaris/branches/main/protection` answers 404,
  `rules/branches/main` and `rulesets` are empty), so the reason did not hold.
- Example: `ecd9d690ae` changed one file, `docs/terminal-warp-parity.md`, and
  started `rust-core`, `terminal` and `Extension version check`. So did
  `646d8547fa`, which only removed `fr-allow.txt`.

The earlier work this was thought to be fixed by, branch `ci/pipeline-overhaul`,
never reached main and does not address it: it stops the pull request copy of
`rust-core`, `terminal` and `CI` for same-repository branches and keeps
`rust-core` off tags, but both still start on every branch push, and it is a
wider change to the publish pipeline (its Dashboard CI run at `12b1612d59` is
red). It is unrelated to this fix and can land on its own.

## Fix

- `rust-core.yml`, `terminal.yml` and `extension-version-check.yml` have trigger
  `paths` that are the same set their own `changes` logic reads, so a change
  outside it starts no run. The in-job `changes` decision stays (a push is still
  compared with the last green commit, so a change whose run failed is checked
  again by the next push that touches it), and so do the always-reporting final
  jobs.
- `rust-core.yml` runs on branch pushes only, not tags: path filters are not
  evaluated for tag pushes, so a filter alone would not stop them.
- `terminal.yml` keeps its nightly schedule unfiltered (the macOS and Windows
  legs). Its `clients/terminal/` docs still start a run, because `changes`
  checks them for rook.dev.
- `extension-version-check.yml` keeps `merge_group` unfiltered.
- Each file says that if one of its checks is ever made required, the trigger
  `paths` must go again.

## Verified

- actionlint 1.7.12 on the three workflows: no findings.
- Replayed the new filters over the last 15 pushes to main and over the
  first-parent history of main (1500 commits): no commit for which the in-job
  `changes` logic would have run the work is skipped by a trigger filter.
- Of those last 15 pushes, the new filters start `rust-core` on 2 (was 15),
  `terminal` on 2 (was 15) and `Extension version check` on 9 (was 15). Over the
  1500 first-parent commits: `rust-core` 179, `terminal` 51,
  `Extension version check` 482, each of them where its own inputs changed.

## Not verified

- The first real runs after this lands. Watch the next docs-only push to main:
  it should start none of the three.

## If it happens again

List the runs of the push (`gh run list --commit <sha> --json workflowName`),
the files of the push (`git diff --name-only <before> <after>`), and the `on:`
block of each workflow that ran; a workflow without `paths`, or a tag push
(path filters are not evaluated for tags), is the first suspect.
