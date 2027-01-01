# What starts a CI run

Runners are few, so a run for something that did not change makes every other
change wait. The rules, and what enforces each:

| Rule | Enforced by |
|---|---|
| A workflow starts only for paths it checks, filtered on the trigger so nothing starts at all otherwise | `.github/scripts/workflow-triggers.test.mjs` |
| A draft pull request runs Dashboard CI and the workflow guards only. The area workflows (clients, real servers, Polar Code) run once it is marked ready | The same test |
| Polar Code's sessions start for the parts of `@polaris/core` they read, not for all of it | `dashboard/scripts/test/polar-code-paths.test.mjs` |
| Dashboard CI runs the tests a change can reach, by its import graph | `.github/scripts/affected-tests.mjs` |
| A tree that already passed is not tested again | `.github/scripts/ci-tree-pass.mjs` |
| The extension's version check starts for what its bundle is built from | `.github/scripts/extension-paths.mjs`, run by the check itself |
| An Android change does not build the iPhone app, nor the TV's launcher its add-ons | The `changes` job of `mobile.yml` and `tv.yml` |
| A merge does not repeat on main the end-to-end runs its pull request passed; a direct push to main runs them | The `if` of those jobs, by the merge's own subject |
| A newer commit of a pull request stops the run of the one before | `concurrency` in each workflow |
| A report in `docs/bugs` starts no workflow | `.github/scripts/workflow-triggers.test.mjs` |

GitHub compares a pull request's **whole** change with the filters, not its last
push. A branch that touches every area therefore starts every workflow on every
push: keep it a draft until it is done, push finished work rather than each
commit, and split what does not belong together.

## Adding a workflow

1. Filter `push` and `pull_request` by the paths it really reads. A folder that
   many areas share, such as `dashboard/packages/core`, is never listed whole.
2. Give `pull_request` the types
   `[opened, synchronize, reopened, ready_for_review]`, and every job with no
   `needs` the condition `!github.event.pull_request.draft`.
3. Cancel the superseded run of a pull request, never one on main.
