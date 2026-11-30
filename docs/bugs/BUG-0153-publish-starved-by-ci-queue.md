# BUG-0153: An update to Polaris took hours to publish because CI runs filled every runner first

- Area: CI
- Status: Open, mitigated by hand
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

## Not done yet

- Cancel a branch's queued and running runs when its pull request is
  merged or closed (a `pull_request: closed` job, or `concurrency` keyed by
  branch with `cancel-in-progress: true` for branch CI only - never for the
  publish and never for the push-only two-browser E2EE workflow).
- Keep branch CI from taking every runner while a publish waits.

## If it happens again

- `gh run list --workflow "Publish dashboard image" --limit 3`: a run that
  is `queued` or `in_progress` for more than ~40 min, or one `pending`.
- `gh run list --status queued --limit 100`: count how many queued runs are
  for branches that are already merged or for superseded commits.
- For a stuck publish, compare the `createdAt` of the run with the
  `startedAt` of its first job.
