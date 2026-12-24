# Automation packages

Integrations for Automations ship as versioned packages instead of new node
types. This file is the coverage ledger: what exists, what each package does,
and what is left. Update it in the same change that adds or finishes an item.

## Format

- Schema: `dashboard/packages/core/src/automation-packages.ts`
  (`packageManifestSchema`), checked when the server first reads a manifest; a
  manifest that does not parse is logged and left out.
- Manifest: `id`, semver `version`, `name`, `icon`, `category`, `hosts` (the
  only hosts its requests may reach, `*.` for subdomains), `auth`
  (`none` | `token` in header/query/path | `basic` | `oauth2` with authorize
  and token URLs, scopes and PKCE), optional per-connection `rateLimit`,
  `actions[]`, `triggers[]`.
- Action: `id`, integer `version`, `label`, `fields` (the app-step field kinds,
  plus `format: list | json | path` on text), `output`, `idempotent`,
  `deprecated`, and `run`:
  - `request`: declarative template (method, url, query, headers, JSON or form
    body, `response.pick`, `response.errorWhen`, `pagination` by `Link` header
    or cursor). Rendered by the pure `renderPackageRequest`.
  - `code`: JavaScript in the Code step's QuickJS sandbox. Its only way out is
    `http(request)`, answered by the server: https only, declared hosts only,
    credential added by the server (the code never sees it), at most
    `PACKAGE_LIMITS.codeRequests` calls, `PACKAGE_LIMITS.codeTimeMs` wall time.
  - `builtin`: a server handler. `mcp:<tool>` calls Polaris's own tools
    in-process as the run-as account (same scopes and record checks as an
    assistant); `email.send`, `office.create`.
- Trigger: maps to one of the engine's own trigger nodes (`core.webhook`,
  `core.onEvent` with a preset, `core.alertIn`).

## Engine

- Node type `core.package` stores `package`, `action`, `version`,
  `connectionId`, `input`. Every version of an action stays in its manifest,
  so a saved step keeps running the version it was built with
  (`pinnedAction`); the picker offers the newest non-deprecated one.
- Server node: `apps/web/src/lib/automations/packages/package-node.ts`.
  Inputs are filled from the run and re-checked, every request goes through
  the HTTP node's guarded fetch, retries and timeouts are the engine's own
  (`packageLimited` is retryable), the idempotency key is the engine's per
  step. Failures are `runErrors.package*` codes; a service's own reason is kept
  in the step output.
- Connections: automation secrets (`token`, `basic`), encrypted at rest,
  reusable by any step of the package. Rate limit per connection through
  `rate-limit-service`.
- Editor: one "App integration" step in the Integrations group; the action is
  searched on the server a page at a time (`packageActionsAction`), and the
  form is drawn from the action's fields (`AppStepFields`).

## Coverage

| Package | Action / trigger | Kind | Status |
| --- | --- | --- | --- |
| http | Request | core node `core.http` | done |
| http | Webhook trigger | core node `core.webhook` | done |
| http | Alert received trigger | core node `core.alertIn` | done |
| github | getRepository, listRepositories, createRepository | request | done |
| github | getFile | request (raw) | done |
| github | putFile | code | done |
| github | listPullRequests, getPullRequest, createPullRequest, updatePullRequest, mergePullRequest | request | done |
| github | listIssues, getIssue, createIssue, updateIssue, addLabels, createComment | request | done |
| github | listReleases, getLatestRelease, createRelease | request | done |
| github | PR opened / PR merged / issue opened triggers | `core.onEvent` presets | done (needs the Code app's GitHub connection) |
| slack | postMessage, updateMessage, deleteMessage, addReaction, listChannels, findUserByEmail | request | done |
| discord | sendMessage, editMessage, deleteMessage, addReaction, listMessages | request | done |
| telegram | sendMessage, sendPhoto, sendDocument, editMessageText, deleteMessage, getMe | request | done |
| email | send (from a Mail mailbox) | builtin | done |
| polaris | createNote, updateNote | builtin (MCP) | done |
| polaris | createTask, commentTask | builtin (MCP) | done |
| polaris | sendChatMessage | builtin (MCP) | done |
| polaris | createEvent | builtin (MCP) | done |
| polaris | listDrive, readDocument | builtin (MCP) | done |
| polaris | createDocument | builtin | done |
| polaris | Drive upload / write a file | - | todo: no in-process write tool yet |
| email | Send through an outside SMTP server | - | todo: needs an SMTP client |
| google-workspace | Docs, Sheets, Drive, Gmail, Calendar | request, oauth2 | todo |
| notion | pages, databases, blocks | request, token/oauth2 | todo |
| whatsapp | Cloud API messages | request, token | todo |
| teams | messages | request, oauth2 | todo |
| (all) | OAuth2 connect flow (consent, token storage, refresh) | - | todo: format and runtime bearer support are in; the connect screen is not |
| (all) | Package-defined polling triggers | - | todo |
| (all) | Packages installed from outside the server (signed, versioned) | - | todo |
| (all) | Long tail of the usual integration catalog | - | todo |

## Adding a package

1. Write the manifest under `apps/web/src/lib/automations/packages/builtins/`
   with endpoints taken from the service's official API reference.
2. Add it to `BUILTIN_PACKAGES` in `registry.ts`.
3. Never edit a shipped action version: add `version: n + 1` and mark the old
   one `deprecated`.
4. Add a row above.
