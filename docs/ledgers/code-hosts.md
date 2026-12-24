# Code hosts: GitHub Enterprise and GitLab beside GitHub

Ledger for supporting GitHub Enterprise (Server, and Cloud on a custom host) and
GitLab (gitlab.com and self-hosted) wherever github.com works today. GitHub's
behavior must not change. Status per row: `todo`, `doing`, `done (PR)`.

## Inventory - every GitHub touchpoint

Collected with
`git grep -il "api\.github\.com\|github\.com/login/oauth\|octokit\|githubToken\|GITHUB_" -- dashboard/apps/web/src dashboard/packages/*/src`
plus the `api/integrations/github/*` routes. Paths are under `dashboard/`.

| Area                           | File                                                                                                                                                                                                                                                                                                                                                     | What it does with GitHub                                                                           | Status                                                   |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Connection                     | `apps/web/src/lib/github-service.ts`                                                                                                                                                                                                                                                                                                                     | App manifest, installations, user OAuth, repos, status; `API = "https://api.github.com"` hardcoded | todo                                                     |
| Connection                     | `apps/web/src/lib/connections/oauth.ts`                                                                                                                                                                                                                                                                                                                  | `https://github.com/login/oauth/authorize`                                                         | todo                                                     |
| Connection                     | `apps/web/src/lib/connections/adopt-github-pat.ts`, `health.ts`                                                                                                                                                                                                                                                                                          | token adoption, health check                                                                       | todo                                                     |
| Connection                     | `apps/web/src/app/api/integrations/github/{new,callback,link/callback}`                                                                                                                                                                                                                                                                                  | App creation and OAuth callbacks                                                                   | todo                                                     |
| Connection                     | `apps/web/src/lib/github-access.ts`, `github-app-reach.ts`, `integrations/github-permission-copy.ts`                                                                                                                                                                                                                                                     | who can reach which repo, permission copy                                                          | todo                                                     |
| Repos                          | `apps/web/src/lib/github-repo-picker.ts`, `agents/reachable-repos.ts`, `agents/repo-ref.ts`                                                                                                                                                                                                                                                              | repo listing and parsing                                                                           | todo                                                     |
| Deploy                         | `apps/web/src/lib/deploy-service.ts`, `deploy/auto-deploy-poller.ts`, `deploy/ci-wait.ts`, `deploy/environments.ts`, `deploy/freshness.ts`, `deploy/github-deployment.ts`, `deploy/commit-url.ts`, `(app)/apps/deploy/actions.ts`                                                                                                                        | clone, poll commits, wait for checks, deployment statuses                                          | todo                                                     |
| Runners                        | `apps/web/src/lib/github-runners.ts`, `runners/runner-release.ts`, `runners/runner-targets.ts`, `(app)/apps/runners/secrets/secrets-view.tsx`, `packages/core/src/runner-policy.ts`                                                                                                                                                                      | self-hosted Actions runners                                                                        | todo (GitLab runners are a different product; GHE only)  |
| Agents / code sessions         | `apps/web/src/lib/agents/{agent-dispatch,agent-server-executor,agent-webhook,agent-workflow,session-commands,session-feedback,session-gh,session-git-identity,session-pr-facts,session-pr-timeline,session-review,session-runtime,review-gate,signin-copilot}.ts`, `agents/environments/{network,schema}.ts`, `api/agents/workflow-run/[runId]/route.ts` | clone, push, PRs, reviews, `gh` CLI in the session                                                 | todo                                                     |
| Agents (GitLab sign-in exists) | `apps/web/src/lib/agents/signin-gitlab.ts`, `provider-logins.ts`                                                                                                                                                                                                                                                                                         | a GitLab CLI sign-in already exists for sessions                                                   | reuse                                                    |
| Automations                    | `apps/web/src/lib/automations/packages/builtins/github.ts`                                                                                                                                                                                                                                                                                               | GitHub package triggers/actions                                                                    | todo                                                     |
| Polar repo tools               | `apps/web/src/lib/polar/{code-host,code-host-tools,code-steps,shared,action-display}.ts`, `polar/agents/{code-sources,repo-agents}.ts`, `polar/skills/remote.ts`                                                                                                                                                                                         | read repos by URL; already knows `github` and `gitlab.com` (`CodeHost`)                            | partial (gitlab.com only)                                |
| Tasks                          | `apps/web/src/lib/tasks/commit-service.ts`                                                                                                                                                                                                                                                                                                               | commit links on tasks                                                                              | todo                                                     |
| Code app                       | `apps/web/src/lib/code/code-service.ts`                                                                                                                                                                                                                                                                                                                  | repo browsing                                                                                      | todo                                                     |
| Other                          | `apps/web/src/lib/server-ssh-keys.ts`, `offline/outbound-lookup.ts`, `integrations/model-providers.ts`, `api/polaris/extension/route.ts`, `update-service.ts`, `packages/cli/src/{releases,tunnel-engine}.ts`, `packages/electron-utils/src/github-menu.ts`, `packages/ui/src/downloads/account/app-releases.ts`                                         | Polaris's own releases and updates on github.com                                                   | out of scope (Polaris itself is published on github.com) |

## Design

One provider interface, chosen per connection, never per call site:

```ts
interface CodeHostProvider {
  kind: "github" | "github-enterprise" | "gitlab";
  /** Web origin, e.g. https://github.com, https://ghe.example.test, https://gitlab.example.test */
  webOrigin: string;
  /** API base: https://api.github.com, <origin>/api/v3, <origin>/api/v4 */
  apiBase: string;
  authorizeUrl(state: string, challenge: string): URL;
  exchangeCode(code: string, verifier: string): Promise<Token>;
  listRepos(
    token: Token,
    cursor: string | null,
    query: string,
  ): Promise<Page<Repo>>;
  cloneUrl(repo: Repo): string;
  openChange(input: ChangeInput): Promise<ChangeRef>; // PR / merge request
  commitChecks(repo: Repo, sha: string): Promise<CheckState>;
}
```

- `github` keeps today's code path byte for byte: the existing functions become
  its implementation, with `api.github.com` as the default `apiBase`. No stored
  connection changes; a missing `host` reads as github.com.
- `github-enterprise` is the GitHub implementation with a different origin and
  `apiBase = <origin>/api/v3` (Server) or the tenant's API host (Cloud with data
  residency). The host is validated (https only, public or explicitly allowed
  private address through the existing vetted fetch, no redirects to other hosts).
- `gitlab` covers gitlab.com and self-hosted (`<origin>/api/v4`), OAuth with PKCE,
  merge requests in place of pull requests, pipelines in place of checks.
- The connection row gains `host` (nullable, additive migration). Every reader
  resolves the provider from the connection it already loads.

## Phases

1. Abstraction + GitHub behind it, no behavior change; golden tests on today's
   requests (URLs, headers, bodies). - todo
2. GitHub Enterprise connection (host field, OAuth app or App on that host) and
   repo listing. - todo
3. GitLab connection (OAuth + PKCE) and repo listing. - todo
4. Deploy from GHE/GitLab (clone, poll, checks/pipelines). - todo
5. Agents and code sessions (clone, push, open PR/MR; `glab` beside `gh`). - todo
6. Automations package for GitLab, GHE through the GitHub package. - todo
7. Polar repo tools: self-hosted hosts known from connections. - todo

Nothing above has shipped yet; this ledger is the plan and the inventory.
