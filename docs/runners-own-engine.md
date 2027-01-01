# Running workflows without GitHub Actions

Status: design. The planning half is written and tested
(`dashboard/apps/web/src/lib/runners/engine/`). Nothing starts or executes a run,
no screen offers it, and no repository can turn it on.

## Why

Polaris runners take their jobs from GitHub Actions. While that service is down
no runner gets a job, including the step that picks a side. Covering an outage
means Polaris starts and executes the same workflow files itself.

## What to execute steps with

| Option | Fidelity | License | Maintenance | Security notes |
|---|---|---|---|---|
| Feed the official runner's worker process from Polaris | Highest: GitHub's own step engine, action handling, shells, workflow commands | Runner is MIT | The program is maintained by GitHub; the message and service protocol it speaks is undocumented and changes with releases | Polaris implements the services it talks to |
| [runner.server](https://github.com/ChristopherHX/runner.server) (a server emulating the service for a forked runner) | High | MIT | Essentially one maintainer | Registration is unauthenticated unless configured; running pull requests can leak secrets |
| [act](https://github.com/nektos/act) | Lower | MIT | Active | Needs a container engine per job. Documented gaps: concurrency, permissions, job timeouts, continue-on-error, environments, OIDC, step summaries, annotations, cancellation |
| Own step executor | Only what is written | - | All ours | Smallest surface, largest distance from GitHub |

Recommendation: feed the official worker, pinned to one runner release, inside
the existing virtual-machine isolation. It is the only option close to "behaves
the same". It needs a Docker-capable test machine and a conformance suite that
runs the same workflows on both sides before any repository may use it. act is
the fallback if the protocol proves too costly; its gaps would have to be
refusals.

## Parts

- **Triggers.** `push` and `pull_request` from the App's webhooks, `schedule`
  from Polaris's own clock, `workflow_dispatch` from a button. Webhooks are part
  of GitHub and can be late or lost, so the branches and open pull requests are
  also polled. Polling gives no changed-file list for a force push: path filters
  then let the run through, as GitHub does past its diff limits.
- **Code.** A bare mirror per opted-in repository, fetched on every event, so a
  run can start when GitHub serves nothing. Workflows are read from the commit
  being run.
- **Expressions, matrix, needs, filters.** Written. Unknown functions, contexts
  and keys throw or refuse.
- **Reusable and composite actions.** Third-party actions are fetched at their
  pinned ref and kept in a cache, so they work when GitHub does not answer.
  Composite actions are the worker's job. Reusable workflows are refused until
  expanded by the planner.
- **Services and containers.** Only in virtual-machine pools. Refused until then.
- **Artifacts and caches.** Polaris implements both services on its own storage,
  with a size cap and expiry. Caches do not carry over from GitHub.
- **Concurrency.** Groups and `cancel-in-progress` held in the database. A group
  is not shared with runs on GitHub.
- **Permissions and the job token.** An installation token narrowed to the
  repository and to the workflow's `permissions`, never more than the App holds,
  revoked when the job ends.
- **Secrets.** GitHub never returns a secret's value, and the App has no
  `secrets` permission on purpose. People enter their own copy in Polaris; a
  workflow naming a secret with no copy is refused by name.
- **Results.** A check run per job and a commit status per workflow, written when
  GitHub's API answers and queued until it does.
- **Who may run.** The rules of the guard the runners already use: never a fork,
  never `pull_request_target`, never a bot's branch. Same isolation as
  `local-runner-host.ts` and `runner-host.ts`, one throwaway machine per job.

## Never twice

A run is identified by repository, workflow, event and commit.

1. Polaris takes over only while the level is `down`, for events GitHub has made
   no run for.
2. Before the first step it records the claim in the database, and sets a commit
   status `polaris/ran/<workflow>` as soon as the API answers.
3. The pick job reads that status and skips the run's jobs. Runs GitHub creates
   late for a claimed commit are also cancelled through the API.

This cannot be made exact: a delayed GitHub run can start before the status is
written. Jobs that publish or deploy should therefore stay off by default: a
workflow using an `environment` is refused, and the owner chooses per workflow
what may run here.

## What cannot be identical

- OIDC: tokens would be signed by Polaris, not GitHub, so cloud providers that
  trust GitHub's issuer refuse them. Refused.
- Hosted images: GitHub's machines carry a large set of preinstalled tools.
- Windows and macOS jobs.
- GitHub's caches, artifacts and secret values.
- `github.run_id`, `run_number` and run URLs.
- Environments, approvals and deployment protection rules.
- Events a run's token would trigger on GitHub.
- With all of GitHub down: actions not yet cached, and anything a step fetches
  from GitHub.

## Order of work

1. Planning (done): parsing, expressions, matrix, needs, trigger filters,
   refusals.
2. Spike: one pinned worker running one `run` step from a Polaris message, on a
   Docker-capable machine.
3. Job token, logs, checks, secrets copy.
4. Mirror, action cache, artifacts, caches.
5. Conformance suite against GitHub, then the per-repository switch, off by
   default.
