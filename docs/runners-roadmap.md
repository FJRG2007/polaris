# Runners roadmap

Feature parity with other CI products, for the Runners app. User-facing features
only.

States: **have** (on main), **#2148** (in that pull request), **now** (built in
this round), **later**, **n/a**.

## The model: one label, any compute

A repository only targets Polaris' own `runs-on` label. For each queued job
Polaris registers a one-job runner with GitHub
(`POST /repos/{owner}/{repo}/actions/runners/generate-jitconfig`) and boots it
on a member of the pool's group: the pool's own machine, a CircleCI account or a
Buildkite account. Nothing is converted: the workflow is still GitHub Actions,
run by GitHub's own runner on borrowed hardware.

The group mirrors Polar's model groups (#2143): an ordered member list with
fallback or rotation, plus load balance, cooldown after a refusal and a monthly
limit.

| Question | Answer |
|---|---|
| How long is a registration good for | An ephemeral runner that never connects is removed by GitHub after one day ([GitHub docs](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/remove-runners)). Polaris gives up after 6 minutes, removes it and places the job on the next member. |
| Labels | The pool's labels are put on the registration; GitHub matches them against `runs-on`. |
| Keeping the registration secret | Neither CircleCI pipeline parameters ([not secret, 100 x 512 characters](https://circleci.com/docs/guides/orchestrate/pipeline-variables/)) nor a Buildkite build environment may hold it, so the whole start script is encrypted to a key stored at the provider as a masked secret. It is never logged. |
| A repository with pool secrets | Stays on the pool's own machine. Secrets are not handed to a provider. |
| Organization-wide pools | Own machine only: GitHub cannot list an organization's queued jobs in one place. |
| Untrusted code | The same job guard as on own machines runs on the borrowed one. |

### Provider terms

| Provider | Running GitHub's runner there | Limits that matter |
|---|---|---|
| CircleCI | Not addressed by the [acceptable use policy](https://circleci.com/legal/acceptable-use/). Read it before relying on this. | One free-plan organization or account per person; opening more for extra credits is forbidden, as is splitting work across accounts to avoid billing. The free plan is 30,000 credits a month ([pricing](https://circleci.com/pricing/)), about 3,000 minutes on a medium machine. |
| Buildkite | Not addressed by the [acceptable use policy](https://buildkite.com/about/legal/acceptable-use-policy/). | No misuse of free tiers, no extra bot accounts to reduce fees, fair use. |
| GitHub-hosted as a backend | **n/a.** It would mean using hosted runners as general compute for other repositories, which the [Actions terms](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features) do not allow. No runner is ever booted inside a hosted job. | |
| GitHub-hosted in a group | **now.** A member like the others, with its own place. The pick step sends the job to `ubuntu-latest` when its turn comes, so GitHub is chosen when the job starts, not after it is queued. | [billing usage API](https://docs.github.com/en/rest/billing/usage) |

## Products compared

| Product | What its users get beyond running jobs | Source |
|---|---|---|
| GitHub Actions | cache, artifacts, live logs, rerun failed, matrix, environments with approvals, OIDC, concurrency groups, schedules, job summaries | [docs](https://docs.github.com/en/actions) |
| GitLab CI/CD | pipeline graph, cache, artifacts, test reports, manual jobs, approvals, schedules, resource groups, OIDC, compute minutes | [docs](https://docs.gitlab.com/ci/) |
| CircleCI | rerun from failed, rerun with SSH, test splitting, insights and flaky tests, contexts, orbs, resource classes | [SSH](https://circleci.com/docs/guides/execution-managed/ssh-access-jobs/) |
| Buildkite | own agents, hosted agents, block steps, annotations, test analytics, queues and priorities, concurrency groups | [docs](https://buildkite.com/docs) |
| Bitbucket Pipelines | caches, artifacts, deployments with approvals, schedules, self-hosted runners | [docs](https://support.atlassian.com/bitbucket-cloud/docs/get-started-with-bitbucket-pipelines/) |
| Azure Pipelines | stages and approvals, test reporting with flaky detection and rerun of failed tests, agent pools | [docs](https://learn.microsoft.com/en-us/azure/devops/pipelines/) |
| Buddy, Codemagic, CRACI | visual pipeline editor (Buddy); mobile builds with SSH and VNC (Codemagic); EU-hosted runners (CRACI) | [Buddy](https://buddy.works/docs), [Codemagic](https://docs.codemagic.io/) |
| Forgejo / Gitea Actions | Actions-compatible workflows on own runners with a built-in cache server | [Forgejo](https://forgejo.org/docs/latest/user/actions/) |
| Woodpecker, Jenkins, Tekton, OneDev | container steps and plugins (Woodpecker), plugins and input gates (Jenkins), Kubernetes pipelines (Tekton), built-in forge with job caching (OneDev) | [Woodpecker](https://woodpecker-ci.org/docs/intro), [Jenkins](https://www.jenkins.io/doc/), [Tekton](https://tekton.dev/docs/), [OneDev](https://docs.onedev.io/) |
| Dagger, nektos/act | the same pipeline locally and in CI | [Dagger](https://docs.dagger.io/), [act](https://github.com/nektos/act) |
| RunsOn, Depot, Blacksmith, Namespace, WarpBuild, Ubicloud, Cirrus Runners | cheaper or faster runners behind a `runs-on` label, nearby cache, Docker layer cache and sticky disks, size per job, arm64, macOS or GPU on some, SSH into a job, usage views | [RunsOn](https://runs-on.com/docs/), [Depot](https://depot.dev/docs), [Blacksmith](https://docs.blacksmith.sh/), [Namespace](https://namespace.so/docs) |
| actions-runner-controller | runners scaled on Kubernetes, scale to zero | [repo](https://github.com/actions/actions-runner-controller) |

The product descriptions other than the terms, limits and SSH rows above come
from each product's documentation as generally known and were not re-read page by
page for this ledger. Check the linked page before building from one.

## Ledger

| Feature | State | Reason |
|---|---|---|
| Runners on own machines, contained, with caps | have, #2148 | Base of the app. |
| Primary, failover, load balance, GitHub only per workflow | #2148 | Pick step adopted by pull request. |
| Fork and untrusted code kept off own machines | #2148 | Trust rules and job guard. |
| Borrow CircleCI and Buildkite machines per queued job | now | The main ask: one label, any compute. |
| Provider groups: fallback, rotation, load balance, cooldown, monthly minutes | now | Same. |
| Start on demand, scale to zero on borrowed compute | now | A waiting runner spends minutes. |
| Which account ran each job, in Runs | now | Needed to read the above. |
| arm64 | now | Buildkite processor and CircleCI `arm.*` sizes; own machines already follow their CPU. |
| Audit of provider and group changes | now | |
| Rerun failed jobs from Runs | later | Next: one GitHub call, needs the Actions write permission. |
| Live logs and log search | later | GitHub already streams them; storing them needs a log store. |
| Cache server compatible with `actions/cache` | later | The stock runner overwrites the cache address, so redirecting it means [patching the runner binary](https://github.com/falcondev-oss/github-actions-cache-server) on every release. Worth doing only for own machines, as its own change. |
| Docker layer cache, sticky disks | later | Belongs with the VM pools being built separately. |
| Machine size per job (`runs-on: polaris-4cpu`) | later | Sizes are per group member today. |
| Queue and usage insights (wait time, minutes saved) | later | Minutes per account exist; wait time needs the queued-at time recorded. |
| Test analytics and flaky tests from JUnit | later | Needs artifact ingestion. |
| SSH into a failed job | later | Needs a relay into the runner; trusted runs only, audited. |
| Notifications of failed runs | later | Through Polaris notifications. |
| GitLab CI as a backend | later | Same shape as the two built; masked variables through its pipeline API. |
| GitHub-hosted as a backend | n/a | Against the Actions terms. |
| GitHub-hosted as a group member | now | Resolved by the pick step through `POLARIS_CI.hosted`. Cooldown on a starved or unserved job. Used minutes need the account's Plan permission; included minutes are not in the API, so the cap is the owner's. |
| Cloud machines rented per job (the accounts of Cloud servers) | now | One VM, one job, destroyed after. Tagged and swept, so none is left billing; spending cap, concurrency and lifetime have defaults. x64 only. Prices where the provider publishes them, else the minutes limit. |
| Any number of CircleCI, Buildkite and GitHub accounts | now | No default cap; an operator's own setting still applies. |
| Artifacts, matrix, concurrency groups, schedules, environments and approvals, OIDC, secrets, pipeline graph | n/a | GitHub Actions provides them to workflows on any runner. |
| GPU | later | No GPU on the providers' free plans; own machines need container GPU access. |
| Forgejo, Gitea, GitLab and Bitbucket repositories | now | Pipelines that run their Actions workflows; see [CircleCI parity](runners-circleci-parity.md). |
| Local runs (act, Dagger) | n/a | They run on the developer's computer, which Polaris does not own. |
| Kubernetes autoscaling (ARC) | n/a | Polaris does not run Kubernetes. |

## Not yet exercised

Cloud machines: no VM has been created at any of the providers; the calls follow
their API documentation and are tested against stand-ins. A machine that powers
itself off still bills everywhere but AWS until the sweep destroys it, and the
sweep needs Polaris running.

The CircleCI and Buildkite drivers are written against their API documentation
and tested against stand-ins. No pipeline or build has been created on a real
account.
