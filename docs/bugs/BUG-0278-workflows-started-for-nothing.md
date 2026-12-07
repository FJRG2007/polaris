# BUG-0278: GitHub Actions started for changes they do not check

- **Area:** CI
- **Status:** Fixed, watching
- **Reported:** 2026-12-03, by the owner ("docs/bugs no tiene que ejecutar ninguna action")
- **Fixed in:** ccb5001f4e (Polar Code end to end), this change (guard + desktop)

## What happened

A push that only added a bug report under `docs/bugs/` queued "Polar Code end
to end / what changed". That workflow had no path filter on its triggers:

- on every push to main it ran the full Code session job (up to 90 minutes),
  whatever the push touched;
- on every pull request it started a runner only for its `changes` job to
  decide there was nothing to do.

Free runner minutes are limited, and those runs also queued ahead of work that
mattered (a publish's last job waited about 45 minutes for a runner the same
day). `desktop.yml` also started for an edit to the desktop app's own README.

## Why

The filter lived in a job instead of on the trigger, a pattern copied from
repositories where a check is *required* to merge: a workflow that a path
filter never starts leaves a required check pending forever. This repository
has no branch protection and no rulesets (checked 2026-12-03), so that reason
does not apply here, and the cost was a runner per change.

Nothing checked that a new workflow had a filter at all.

## Fix

- `polar-code-e2e.yml`: the paths its `changes` job matched now filter
  `on.push` and `on.pull_request`; the job is gone.
- `desktop.yml`: the Markdown at the app's root (`README.md`,
  `CODE_SIGNING.md`) no longer starts it.
- `.github/scripts/workflow-triggers.test.mjs`: fails when any workflow's push
  or pull_request trigger has no path filter, or when a file under
  `docs/bugs/` or `docs/vulnerabilities/` would start any workflow. Checked
  against the old `polar-code-e2e.yml`: it fails on both.
- `workflow-guards.yml`: runs that test and the terminal release order test
  (BUG-0277) in seconds, with no install, and only when a workflow, a CI
  script or one of those tests changed.

If a check is ever made required, a workflow it names needs the filter moved
back into a job, and this guard's first test needs an exception for it.

Follow-up: the first `workflow-guards.yml` checked out only `.github`, so
`extension-closure.test.mjs` ("the WebAssembly binding's crates are followed
through their path dependencies") found no `crates/*/Cargo.toml` and failed on
main and on every PR that touched a workflow. The sparse checkout now includes
`crates/`.
