# Running workflows without GitHub Actions

Status: design, partly built (`dashboard/apps/web/src/lib/runners/engine/`).
Written: planning, event intake, the kept copy of the code, the job message and
the in-container driver. The official worker has run a job built this way with
no GitHub involved. Nothing in Polaris starts a run, no screen offers it, and no
repository can turn it on.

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

## The worker protocol, as read in the source

Read in github.com/actions/runner at tag `v2.339.1`, the release to pin. The
license is MIT (`LICENSE`), so it may be downloaded and run as is. What was run
is under "What was observed".

- **Start.** `Runner.Worker spawnclient <pipeIn> <pipeOut>`, two anonymous pipe
  handles (`src/Runner.Worker/Program.cs`, `src/Runner.Common/ProcessChannel.cs`).
- **Messages.** Int32 type, Int32 byte length, then the body in UTF-16LE
  (`src/Runner.Common/StreamString.cs`). Types: 1 new job, 2 cancel, 3 runner
  shutdown, 4 system shutdown (`ProcessChannel.cs`). The first must be 1
  (`src/Runner.Worker/Worker.cs`). The exit code is 100 plus the result
  (`src/Runner.Common/Util/TaskResultUtil.cs`).
- **Job message.** `AgentJobRequestMessage`
  (`src/Sdk/DTPipelines/Pipelines/AgentJobRequestMessage.cs`): plan, timeline,
  job id and name, variables, mask hints, resources with a
  `SystemVssConnection` endpoint holding the URL and `AccessToken`, context data
  (`ContextData/PipelineContextDataJsonConverter.cs`), and steps as template
  tokens (`ActionStep.cs`, `TemplateTokenJsonConverter.cs`). The planner must
  send the steps as tokens, not as YAML.
- **Which services.** With `messageType` `RunnerJobRequest` the worker uses the
  "run service" path (`src/Runner.Worker/JobRunner.cs`,
  `src/Runner.Common/Util/MessageUtil.cs`), which is much smaller than the older
  one:
  - `POST {url}completejob` with result, outputs, step results and annotations
    (`src/Sdk/RSWebApi/RunServiceHttpClient.cs`). The only call required.
  - Logs and live step state: the results service named by
    `system.github.results_endpoint`, twirp calls and blob uploads to signed
    URLs (`src/Runner.Common/ResultsServer.cs`, `ResultsHttpClient.cs`). Without
    that variable the upload is skipped, not failed
    (`src/Runner.Common/JobServerQueue.cs`).
  - Live lines: a websocket at the endpoint's `FeedStreamUrl` (same file).
  - Third-party actions: `system.github.launch_endpoint` answers where to
    download each one (`src/Runner.Worker/ActionManager.cs`).
- **Settings file.** The job runner reads the runner's stored settings
  (`src/Runner.Worker/JobRunner.cs`, `IConfigurationStore.GetSettings`), so the
  sandbox needs a `.runner` file beside the binaries.

## What was observed

Image `ghcr.io/actions/actions-runner:2.339.1` (linux-x64), user `runner`, no
network, 1 CPU, 1 GB, the message built by `job-message.ts` from workflow text.

- **Pipes.** Node's `stdio: [..., "pipe", "pipe"]` handed to
  `Runner.Worker spawnclient 3 4` works: 3 is what the worker reads, 4 what it
  writes. No FIFO or shell redirection is needed.
- **`.runner`.** `{"workFolder":"_work"}` beside `bin/` is enough. Without
  `workFolder` the worker stops with
  `Value cannot be null. (Parameter 'WorkFolder')`. No `.credentials`.
- **Variables.** `system.github.job` and `system.github.token`, plus the
  secrets as `isSecret` variables, were all that was sent. No results, launch or
  feed endpoint.
- **Services.** `POST completejob` alone, with the `SystemVssConnection` access
  token as a bearer token. The body has `planId`, `jobId`, `conclusion`,
  `outputs` (`{name: {value}}`), `stepResults` (number, name, conclusion, times,
  annotations) and `annotations`.
- **What ran.** `run` steps with workflow, job and step env (the nearer wins),
  `shell`, `working-directory`, expressions in `run`, `name` and `env`,
  `$GITHUB_OUTPUT` into a job output, `continue-on-error`, a failing step, a
  step skipped after it, `if: always()`, and a step `timeout-minutes: 1`.
- **Exit codes.** 102 failed, 103 canceled. A cancel message (type 2, empty
  body) ended the running step about 13 seconds later, the `always()` step still
  ran and orphaned processes were killed.
- **Masking.** Secrets and the token print as `***`, each line of a multi-line
  secret too. No fake secret, job token or access token was found in `_diag`,
  `_work` or the printed log.
- **Logs.** Each file is `_diag/blocks/<timelineId>_<recordId>.<n>`; the job's
  own record (`recordId` = `jobId`) holds every line. With no results endpoint
  the worker **deletes** each file when it finishes it
  (`JobServerQueue.QueueResultsUpload`), so `blocks` and `pages` are empty after
  the job. Writes are buffered: a small step file read 0 lines while its step
  ran, so the live view can lag. No upload service is needed: the driver opens
  the job's file while it exists, keeps it open and prints each line, which put
  the complete log on the container's standard output.
- **Ids.** The worker names a log file after each step, so a step id equal to
  the job id fails the job with `The file ... already exists`.
- **Actions.** A `uses: owner/repo@ref` step does not run: with no launch
  service the job fails with `Launch client is not initialized` after retries of
  about 45 seconds.

The protocol is not a public contract, so the pin only moves with a conformance
suite passing.

## Handing a job over

- `job-message.ts` turns one job of `readWorkflow` into the message. It refuses
  by name: a run `trustedRun` refuses, `docker://` actions, `with` on a `run`
  step, `shell` or `working-directory` on a `uses` step, text around `${{ }}` in
  `if`, and step timeouts that are not whole minutes (the worker cuts the
  fraction, and zero is no limit). A job's `timeout-minutes` travels as
  `polarisTimeoutMinutes` and the driver cancels on it.
- `worker-driver.mjs` runs inside the container with no dependencies: the
  message on standard input, the worker started, `completejob` answered on
  localhost, the masked log printed, then one `::polaris-result::` line.
  SIGTERM cancels. A cancel takes longer than the engine's default 10 seconds of
  stop grace, so whoever stops the container must allow more.
- `job-result.ts` reads that line back. It is the job's own account: a job can
  print a line, but only the driver's last one is read.

Not written: delivering the driver and the message to a container (today's
runner start passes only environment and command, and the message must be in
neither), and making the runner image run the driver instead of `run.sh`.

## Parts

- **Triggers.** `push` and `pull_request` from the App's webhooks, `schedule`
  from Polaris's own clock, `workflow_dispatch` from a button. Webhooks are part
  of GitHub and can be late or lost, so the branches and open pull requests are
  also polled. Polling gives no changed-file list for a force push: path filters
  then let the run through, as GitHub does past its diff limits.
- **Events kept.** `RunnerEngineEvent`, one row per repository and event
  (`push:<ref>:<commit>`, `pull_request:<number>:<commit>`), whether a webhook
  or a poll learned it. A push is the default branch or a tag, as in the pick
  action. Polling reads the default branch, the newest 100 tags and the 100 most
  recently updated open pull requests; the first look only remembers.
- **Code.** The archive of each commit an event named (`code-store.ts`), taken
  while GitHub answers: 200 MB each, 10 per repository, 2 GB in all, 7 days. Not
  a git mirror: the dashboard runs no git, and `actions/checkout` asks GitHub
  either way, so a mirror would add nothing until Polaris serves git itself.
  Workflows are read from the commit being run.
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

1. Planning, event intake and code copy (done).
2. Spike, job message and driver (done).
3. Handing the message to a container, job token, logs, checks, secrets copy.
4. The launch service and action cache, artifacts, caches. Until then only
   `run` steps and actions already in the workspace can work.
5. Conformance suite against GitHub, then the per-repository switch, off by
   default.
