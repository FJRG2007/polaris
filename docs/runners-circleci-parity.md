# Runners: CircleCI parity

What CircleCI's users get ([docs](https://circleci.com/docs/)), and where Polaris
runners stand. "Actions" means GitHub Actions provides it to a GitHub
repository's workflows on any runner, Polaris' included. "Forge runs" are the
pipelines of the Any forge screen, which run the same workflow files with
[nektos/act](https://github.com/nektos/act) inside one contained machine.

States: **have**, **partial**, **missing**, **n/a**. "This stack" is the pull
request that adds forge pipelines; earlier stack entries are #2148-#2177.

## Code hosts

| CircleCI | Polaris | Where | Gap |
|---|---|---|---|
| GitHub.com | have | `lib/runners` (real GitHub runner); `lib/forges` (pipelines) | |
| GitHub Enterprise Server | partial, this stack | `lib/forges/api.ts` | Forge runs only; runner pools still register with github.com. |
| GitLab.com and self-managed | have, this stack | `lib/forges/api.ts` | No merge-queue (merge train) trigger. |
| Bitbucket Cloud | partial, this stack | `lib/forges/api.ts` | Workspace access token; pull requests from forks are not run; no label or ready-for-review triggers. |
| Forgejo (beta) | have, this stack | `lib/forges/api.ts` | No ready-for-review or merge-queue delivery. Gitea too. |
| Cursor Origin (beta) | missing | | Cursor's Git hosting. Its [API](https://cursor.com/docs/origin) is reached by an app registered with them (Ed25519 key, check runs instead of commit statuses), not by a user's token. |
| Azure DevOps | n/a | | CircleCI offers only a migration guide. |

Connecting is by access token; no OAuth app flow yet.

## Triggers (forge runs)

`packages/core/src/forge-pipelines.ts`, `forge-events.ts`. Several per pipeline,
each with branch and path filters (globs). A pull request is filtered by the
branch it merges into. A push whose delivery does not list every file passes its
path filter.

All pushes, tag pushes, default branch pushes, "PR or default branch or tag",
PR opened, non-draft PR opened, merged, merged or closed, ready for review,
label added (name configurable), pushes to non-draft PRs, comment (text
configurable, write access required), merge queue, schedule (cron, UTC), API
call (account API key with the system permission). Which of these a forge can
deliver is `forgeTriggers()`; the screen offers only those.

GitHub repositories on runner pools keep their workflow's own `on:`.

## Fork safety (forge runs)

Fork code runs only when the pipeline allows forks, or a writer names it (label
or comment). It never gets the pipeline's secrets. The clone token is dropped
from the environment before any repository code runs. Runs are contained and
fenced from the private network, except the forge's own address. The token's
reach is whatever the account that made it has: use one scoped to the pipelines.

## GitHub Actions workflows on other forges

Covered by act: jobs, `needs`, matrix, expressions, contexts, `uses:` JavaScript
and composite actions fetched by ref, `secrets`, step outputs, artifacts and
cache within one run.

Not covered, and shown per workflow on screen before saving: `services`, job
`container`, container and `docker://` actions, Windows and macOS jobs,
`environment`, `concurrency`, `permissions` and `GITHUB_TOKEN`, OIDC, reusable
workflows from other repositories. Artifacts and caches do not outlive the run.
`vars` is not supplied.

## Everything else

| CircleCI feature | Polaris | Where / gap |
|---|---|---|
| Projects and pipelines | partial | Pools and repositories (`app/(app)/apps/runners`); forge pipelines, this stack. No pipeline graph. |
| YAML config, workflows, jobs | have | GitHub Actions workflow files. |
| Writing a new config (AI draft) | missing | The Any forge screen only reads existing workflows. |
| Executors: docker, machine | have | `lib/runners/runner-host.ts`; VM pools #2149. |
| macOS, Windows, ARM, GPU executors | partial | ARM follows the machine or provider (#2152). No macOS, Windows or GPU pools. |
| Resource classes | partial | Per group member (`packages/core/src/ci-backends.ts`); not per job. |
| Orbs | have (Actions) | Actions and reusable workflows. |
| Contexts and env vars with restrictions | partial | Pool secrets (`lib/runners/runner-secrets.ts`), pipeline secrets. No groups shared across pipelines, no per-person restriction. |
| Manual approval | have (Actions) | Missing for forge runs. |
| Scheduled pipelines | have | Actions `schedule`; forge schedule trigger. |
| Path filtering, dynamic config | partial | Path filters. No dynamic config. |
| Test splitting and parallelism | partial | Matrix only; no timing-based split. |
| Test insights, flaky tests | missing | Needs JUnit ingestion. |
| Artifacts, caches, workspaces | partial | Actions for GitHub; forge runs keep none after the run. |
| Rerun failed | have, #2153 | Not for forge runs. |
| Rerun with SSH | missing | Needs a relay into the runner. |
| Insights and usage | partial | Minutes per account (`lib/runners/runner-usage.ts`). Nothing for forge runs. |
| Notifications | missing | |
| Status badges | have (Actions) | Missing for forge runs, which report commit statuses. |
| OIDC tokens | have (Actions) | Missing for forge runs. |
| IP ranges | n/a | Jobs leave from the operator's own address. |
| Self-hosted runner agent | have | No agent to install: SSH or the local host daemon. |
| Concurrency limits | have | Pool `maxConcurrent`, shared with forge runs. The GitHub side does not count forge runs when filling its own slots. |
| Auto-cancel redundant builds | have (Actions) | Missing for forge runs. |
| Branch and tag filters | have | |
| Approvals by group | missing | |
| Audit logs | partial | Configuration changes are audited. |

## CircleCI as a runner backend

Nothing is created in the user's GitHub account. What CircleCI's API allows:

| Wanted | Allowed | Evidence |
|---|---|---|
| Inline configuration | No | [`pipeline/run`](https://circleci.com/docs/api/v2/) accepts only the definition id, config and checkout branch or tag, and parameters. |
| Configuration stored in CircleCI | No | The create-definition schema lists a `circleci` config source with no repository, but the endpoint supports only `github_app` and `github_server`, has no upload, and `pipeline/run` cannot run it ([API v2](https://circleci.com/docs/api/v2/)). |
| A config repository the user does not own | Not documented | A config source may differ from the checkout source, but is described as a repository [the CircleCI GitHub App has access to](https://circleci.com/docs/guides/integration/using-the-circleci-github-app-in-an-oauth-org/) and [within your GitHub organization](https://circleci.com/docs/guides/orchestrate/set-up-multiple-configuration-files-for-a-project/). |

Polaris asks for the last one anyway: the definition points at
`runner/circleci.yml` in the public Polaris repository. If CircleCI refuses, the
screen says the account cannot run jobs, and nothing else is tried. **It may well
refuse; this needs one real token to settle.** The token needs a CircleCI-type
organization. Whoever can push to that file controls what runs in these projects.

**Pinned, never `main`.** A definition's config source takes no tag or commit, only
a repository and a path; the ref is chosen per run, where
[`pipeline/run`](https://circleci.com/docs/api/v2/) takes `config.tag` and
`checkout.tag`. Each build sends `circleci-runner-<hash of the file it carries>`.
The publish workflow creates that tag in a job beside the images, which nothing
waits for and which cannot fail the run, and never moves it. Until it exists a
group passes CircleCI over (not a failure) and the account reads as waiting. So a change to the file reaches an install only with its update. A tag ruleset
is what stops a person from moving it.
`.github/workflows/circleci-runner-guard.yml` fails a change that makes the file
differ from its generator or do more than decrypt and boot, and
`.github/CODEOWNERS` names who reviews it.

Buildkite needs no repository: the step skips the checkout.

## Not yet exercised

No forge run has been started on a real machine, and no hook has been made or
received on a real forge: the calls follow the forges' API documentation.
