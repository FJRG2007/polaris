# BUG-0340: CI ran workflows nobody needed and kept a queue of repeated runs

- Area: CI
- Status: Fixed, watching
- Reported: 2026-12-07, by the owner
- Where: `.github/workflows/cache-cleanup.yml`, `.github/workflows/bug-ledger-index.yml`, `.github/scripts/bug-ledger-index.mjs`, `.github/workflows/polar-code-e2e.yml`, `.github/workflows/workflow-guards.yml`, `.github/workflows/extension.yml`

## What happened

"Publish extension" seemed to run after any change, Dashboard CI sat 9-12 runs
deep in the queue, and many runs were canceled or repeated.

## Cause (measured 2026-12-05 to 2026-12-07)

- **Cache cleanup never started.** GitHub blocks `pull_request_target` in public
  repositories by default since 2026-12-02. All 123 runs of `cache-cleanup.yml`
  since 2026-12-02 22:46 UTC ended in `startup_failure` with no job, so a closed
  or merged pull request's remaining runs were no longer canceled (the BUG-0153
  fix) and its caches were no longer deleted.
- **The bug ledger's table conflicted every open pull request.** Each pull
  request appended its row to the end of `docs/bugs/README.md`; once one landed,
  every other one filing a report conflicted, and the conflict was cleared by
  merging main into the branch, which runs its whole CI again. 59 of the 144
  Dashboard CI pull request runs since 2026-12-05 were on such a merge commit;
  63 of the 144 were canceled by a newer commit of the same pull request.
- **Publish extension is dispatched by Extension auto-release**, once per new
  version on main (`gh workflow run extension.yml --ref extension-v<version>`),
  and the Extension version check requires that bump whenever a module the
  extension bundles changes (`@polaris/core/integrity`, `@polaris/ui`'s toast and
  tokens, ...). Each of the 18 releases from 2026-12-01 to 2026-12-07 matched a
  real version bump; none ran without one.
- Polar Code end to end and Workflow guards canceled a running check on main
  when the next push landed.

## What was changed

- `cache-cleanup.yml` runs on `pull_request` `closed` (a same-repository pull
  request's token can cancel runs and delete caches); a fork's is skipped. A
  guard test refuses `pull_request_target` in any workflow.
- A report is now only its `BUG-*.md` file. `bug-ledger-index.yml` writes its
  row into the README on main from the report's header, so pull requests no
  longer touch the same line. `merge=union` was tried first and does not help:
  GitHub's merges API answered 409 for two branches appending under it.
- Polar Code end to end and Workflow guards cancel only superseded pull request
  runs; on main a running check finishes and newer pushes wait as one pending
  run. Publish extension runs one release per tag at a time.

## Verified

- `node --test .github/scripts/*.test.mjs` (the Workflow guards suite) passes,
  including the new indexer tests and the `pull_request_target` guard.
- The indexer, run over the real ledger with BUG-0330's row removed, adds back
  that row and leaves every other line unchanged.

## Not verified

- The cleanup on a real closed pull request and the indexer's push to main run
  only after this lands; read the first `Cache cleanup` and `Bug ledger index`
  runs on main.

## If it happens again

Count runs per workflow and conclusion (`gh run list --json
workflowName,event,conclusion`). `startup_failure` with no job means GitHub
refused to start the workflow: compare its trigger with the Actions changelog.
