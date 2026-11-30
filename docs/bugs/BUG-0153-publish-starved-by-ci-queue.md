# BUG-0153: An update to Polaris took hours to publish because CI runs filled every runner first

- Area: CI
- Status: Fixed, watching
- Reported: 2026-11-30 (owner: updates used to ship every few minutes and now about once a day; every check on a main push sat in "Queued - Waiting to run this check")

## Seen

- The publish of `9c79b8f681` (run 46460415591) was created at 16:18 UTC.
  Its first job, `changes`, only got a runner at 17:54, and its `web` job
  ran 18:06-18:52. It was still unfinished when the next main push arrived.
- The publish of the following main push (`b38eae04ee`, run 46490732313)
  stayed `pending` behind it: the publish workflow runs one at a time, so
  a newer publish waits for the one in progress.
- At the same time about 45 runs were queued, most of them for pull
  requests that had already been landed or replaced (`pull_request` runs of
  merged branches, `push` runs of superseded main commits, and duplicate
  `push` + `pull_request` runs of the same commit).

## Cause

- The account is on GitHub Free: 20 concurrent jobs for the whole
  repository, shared by every workflow. A publish is roughly 30 jobs
  (image builds per architecture plus the dashboard CI it calls), so it
  needs the queue nearly empty to move.
- Nothing gives the publish priority over branch CI. Every pull request
  push queues its own Dashboard CI (8 web shards and more), and the
  workflows without a `paths` filter (BUG-0152) added runs on every push.
- Runs of a branch are not cancelled when the branch is merged or closed,
  so their queued jobs keep competing with main for hours after nobody
  needs their result.
- `concurrency.cancel-in-progress: false` on the publish is deliberate
  (see the comment in `dashboard-publish.yml`: cancelling the running build
  meant no image was ever published on busy days). It is not the cause, but
  it means a publish starved of runners also holds back the next one.

## Changed

- 2026-11-30, by hand: force-cancelled 23 queued runs that no longer had a
  purpose (landed or superseded branches, superseded main commits) and the
  superseded publish of `9c79b8f681`, whose commit is contained in
  `b38eae04ee`. The newer publish moved from `pending` to `queued`.
- BUG-0152 (PR #1221) removes the runs that started on every push.

- 2026-11-30, branch `ci-strictly-necessary`: only what a commit can affect
  runs, once.
  - A closed or merged pull request's queued and running runs are cancelled
    (`cache-cleanup.yml`, which already ran on every close). Only that pull
    request's own branch and repository, never main, never "Chat E2EE in two
    browsers".
  - `CI`, `rust-core` and `terminal` run for pull requests and main only. A
    branch push with a pull request open ran each of them twice on the same
    commit; a branch with no pull request can still be run by hand. `CI` also
    stopped running on tag pushes.
  - On main, `CI` no longer checks the crates other runs check on the same
    commit: the publish calls it for `polaris-hostd` and `polaris-tunnel`
    whenever their image is rebuilt, and `rust-core` checks the `polaris-core`
    crates. A push to main that changes `rust-toolchain.toml`, `Cargo.toml`
    or `Cargo.lock` still checks both daemons in `CI`, since pushes often land
    on main without a pull request. On a pull request `CI` leaves out only the
    `polaris-core` crates.
  - The publish measures each image from the newest run that published it, not
    only from the last run that published everything. Most images are tagged on
    their own result, so while the web suite was red every run rebuilt and
    pushed all fifteen of them again (run 46490732313: 31 jobs for a push that
    changed the web app, the guard, the vision worker and the two daemons).
  - `Extension version check` cancels its superseded pull request runs like the
    other checks.
  - `Site` rebuilds after another workflow only when that run can have
    released something (a tag, a run by hand, the companion or the Stream Deck
    plugin on main), not after every Desktop build on main.
  - The terminal's nightly macOS and Windows run skips when nothing under
    `clients/terminal/` changed since the last nightly that passed.
- Checked and left as they are: Dashboard CI on a main push runs only the
  standalone apps job (the publish runs typecheck and the web shards, once);
  the publish's web suite still runs for an extension or guard change, because
  the web suite's repository-wide guards read those files; the weekly full
  rebuild and the daily cache warm-up are one run each.

Jobs that take a runner, per event (measured on runs from 2026-11-29/30;
"after" counted from the triggers and job conditions on this branch):

| Event | Before | After |
| --- | --- | --- |
| Docs-only push to main (`ecd9d690ae`) | 6 (rust-core 2, terminal 2, extension check 1, terminal auto-release 1) | 0 |
| Dashboard web-only push to main | about 38: Dashboard CI 1, extension check 1, rust-core 2, terminal 2, auto-release 1, publish 31 with every image rebuilt | about 16: Dashboard CI 1, publish 15 (changes, checks, 8 web shards, MLS, web image, tag, catalog, integrity) |
| Push to a dashboard pull request (`ca2ff6d70e`) | 22 (Dashboard CI 12, extension check 1, rust-core 2+1, terminal 5+1) | 12, plus 1 when it touches `dashboard/packages` (extension check) |
| Pull request merged or closed | 1 (cache cleanup), and its queued runs kept running | 1, and its queued and running runs are cancelled |
| Tag push (`desktop-v0.1.153`) | 8 (CI 1, rust-core 1, Desktop 6) | 6 (Desktop) |
| Desktop change pushed to main | Desktop 6 + Site 2 | Desktop 6 |
| Terminal nightly, nothing changed | 9 | 2 |

## Not done yet

- The publish still has no priority over branch CI: GitHub Actions has no
  queue priority, so a publish created while pull request runs hold every
  runner still waits for them. Fewer and shorter runs make that wait shorter;
  they do not remove it.
- Measure the table above again on the first real runs after the merge.

## If it happens again

- `gh run list --workflow "Publish dashboard image" --limit 3`: a run that
  is `queued` or `in_progress` for more than ~40 min, or one `pending`.
- `gh run list --status queued --limit 100`: count how many queued runs are
  for branches that are already merged or for superseded commits.
- For a stuck publish, compare the `createdAt` of the run with the
  `startedAt` of its first job.
