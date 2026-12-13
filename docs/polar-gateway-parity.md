# Polar gateway parity

Ledger and phased plan to bring Polar's AI gateway to feature parity with a
full-featured AI gateway: named aliases, budgets, guardrails, model access,
waterfalls, observability, usage and spend, a catalog table, a providers table,
BYOK, data controls and a response cache.

Every control is configurable at three scopes:

| Scope | Who edits | Where | Applies to |
|---|---|---|---|
| Instance | Polaris administrators | Admin > Apps > Polar > Settings | Everybody; the ceiling |
| Organization | Org admins (new org permission) | Organization > Settings > Polar | Members acting on the org's shelf, and keys minted for the org |
| Account | The person | Polar > Settings | Their own calls and their own keys |

Resolution is always narrowing: account can only tighten what the org allows,
the org can only tighten what the instance allows. Additive checks (guardrails,
budgets) stack: every applicable rule must pass, the tightest refuses first.

## Repo rules that shape this plan

- No terminal, no `.env`. Every new setting has a working default in code; a
  deployment that never opened a screen behaves exactly as today.
- On demand, no idle weight. Content capture, AI checks, trace ingest and the
  request-body store are off until a scope switches them on. Rollups are
  bounded tables with a sweep, like `PolarRouteStat`.
- Retroactive. Existing keys, profiles, picks and usage rows keep working with
  no backfill step; new columns are nullable or defaulted.
- Migrations are additive and idempotent (`packages/db/prisma/migrations/README.md`).
- Never hide or regroup existing UI. New views sit beside existing ones (the
  catalog table is a view toggle next to the cards, not a replacement).
- Every control applies to every Polar surface (`PolarUsage.surface`: chat,
  helper, api, voice, translate), not only the compatible API.
- Native implementation, no new dependencies, no copied code.

## Scope foundation already in the repo

- `ModelMarketPick.ownerKey` uses `instance` / `org:<id>` / `account:<userId>`
  (`apps/web/src/lib/marketplace/pick-scope.ts`). Reused as the scope key for
  every new table below.
- Acting organization: the shelf cookie (`apps/web/src/app/(app)/scope-actions.ts`).
- Instance permissions `polar.use`, `polar.spend`, `polar.servers`
  (`packages/core/src/permissions.ts`), decided in `apps/web/src/lib/polar/access.ts`.
- Org permission `polar.manage` (`ORG_PERMISSIONS` in
  `packages/core/src/schemas/organizations.ts`) sets the organization's Polar
  rules; it never widens `polar.use`. `PolarScope`, `scopesFor`, `narrow` and
  `stack` live in `apps/web/src/lib/polar/scope.ts`; the acting organization and
  the `polar.manage` check are `apps/web/src/lib/polar/acting-org.ts`.
- Instance `Group` / `Role`, org `Team` / `OrgRole` already exist and are reused
  as "groups" instead of inventing a parallel identity tree.

## Ledger

Status: have / partial / missing / out of scope. Paths are under
`dashboard/apps/web/src/` unless they start with `packages/`.

### A. Model aliases

| Id | Feature | Status | Polar today | Gap |
|---|---|---|---|---|
| A1 | Named alias (public name -> model) | partial | Routing aliases `auto`, `auto:<strategy>`, `auto:<profile>` (`lib/polar/compat/models.ts`, `compat/route-model.ts`); profile model pin (`PolarGatewayProfile.model`) | No user-named aliases, no scopes |
| A2 | Immutable revisions, history, rollback | missing | - | Revision table, repoint, rollback, retire |
| A3 | Alias served in `/v1/models`, alias + revision response headers | partial | Routing aliases are listed; route headers in `lib/polar/router/headers.ts` | Alias and revision headers |
| A4 | Alias backed by a routing policy | partial | `auto:<profile>` routes by profile (`router/profile-route.ts`) | Content-rule routing (see F6) |

### B. Groups and model access

| Id | Feature | Status | Polar today | Gap |
|---|---|---|---|---|
| B1 | Groups holding people and keys | partial | Instance `Group`/`Role`, org `Team`/`OrgRole`; `AgentUsageLimit` already targets user/role/group/org | No Polar rule targets them except agent run limits |
| B2 | Model access list per group (all / only these), inherited and narrowing | missing | Who may use Polar and spend instance keys only (`lib/polar/access.ts`) | Per-subject model allowlist at every scope, applied to pickers, router plan and `/v1/models` |
| B3 | Deny-by-default grants per key | partial | Profile pins one model (`PolarGatewayProfile.model`) | Allowlist of models/aliases per profile |
| B4 | Provider accounts assigned to groups | missing | Keys are account or instance (`UserModelKey.userId` null = instance) | Org-owned keys; "available to" groups on instance/org keys |

### C. Keys

| Id | Feature | Status | Polar today | Gap |
|---|---|---|---|---|
| C1 | Gateway keys: prefix, hash, expiry, revoke, last used | have | `ApiKey` + `PolarGatewayKey`, URL tokens `PolarGatewayToken` (`lib/polar/gateway/profiles.ts`), each with a nullable `orgId` for the organization a key or token was made for (phase 0.3) | - |
| C2 | Rotate with overlap window | missing | - | Rotate action keeping profile, limits, rules; old key expires after N hours |
| C3 | IP / country / user-agent rules | have | `ApiKey.allowedCidrs`, `allowedCountries`, `allowedUserAgents` | Surface them on the Polar keys screen |
| C4 | Per-key rate limits (RPM, TPM, concurrency) | have | `lib/polar/gateway/call.ts`, provider-key limits `lib/agents/key-limits.ts`, `router/limits.ts` | USD caps per key (see D) |
| C5 | Management API with an admin-scoped key | missing | `ApiKey.scopes` exists | REST management routes (phase 15) |

### D. Budgets

| Id | Feature | Status | Polar today | Gap |
|---|---|---|---|---|
| D1 | Spend budgets in money, reserve then settle | missing | Token/request caps only: profile monthly tokens/requests, provider-key day/month caps (`lib/agents/key-limits.ts`), agent run limits (`lib/agents/agent-usage-limits.ts`); `PolarUsage.costUsd` recorded | USD budgets enforced before dispatch |
| D2 | Shared budget over a set of keys, reset day/week/month/year | missing | - | Budget + key set |
| D3 | Group budget, shared or per member, with member spend list | missing | - | Per-member mode and member breakdown |
| D4 | Model budget | missing | - | Scope kind `model` |
| D5 | Count own keys at list price | partial | `PolarUsage.payer` own/instance | Toggle per budget |
| D6 | Spend alerts | partial | Provider-key cap alerts (`lib/agents/key-budget-alerts.ts`, cron `app/api/cron/polar-key-budgets`), `ModelKeyBudgetAlert` | Alerts on every budget, thresholds per budget |
| D7 | Refusal names the budget, Retry-After | partial | `429 quota_exceeded` with Retry-After (`router/quota.ts`) | Budget name and reset in the refusal |

### E. Guardrails

| Id | Feature | Status | Polar today | Gap |
|---|---|---|---|---|
| E1 | Policy per subject: input and output stages, block / redact | missing | Lockdown mode limits tools (`lib/polar/lockdown.ts`) | Policy engine in the call path |
| E2 | Standard pack: PII, secret leakage, prompt injection, content safety | missing | - | Native deterministic detectors; content safety via a classifier model, opt-in |
| E3 | Enforcing vs observe-only, protected (fail closed) vs unprotected, pause | missing | - | Policy fields |
| E4 | Custom HTTPS classifier endpoint, encrypted token | missing | Credential envelope exists (`UserModelKey` encryption) | Endpoint check through the SSRF-safe fetch |
| E5 | Decision counts (blocked / redacted / failed) per subject, no content | missing | - | Hourly rollup table |
| E6 | Surfaces that cannot be inspected refused under an enforcing policy | missing | - | Embeddings, images, audio refused when input checks enforce |

### F. Routing, waterfalls, failover

| Id | Feature | Status | Polar today | Gap |
|---|---|---|---|---|
| F1 | Ordered chain of model-on-key steps, failover on refusal | have | `lib/polar/router/chain.ts`, `router/plan.ts`, `lib/polar/routing.ts` | - |
| F2 | Key distribution: failover / round robin / least used | have | `router/distribution.ts`, `ModelKeyStrategy` | - |
| F3 | Health cooldown, ejection of slow or throttled steps | have | `router/health.ts`, `router/stats.ts`, `UserModelKey.coolingUntil` | - |
| F4 | Sticky conversations / cache affinity | have | `router/sticky.ts` | - |
| F5 | Mid-stream continuation | have (beyond parity) | `router/continuation.ts` | - |
| F6 | Content-rule routing (rules -> model, default, fallback, preview) | partial | Profiles with weights and task bias (`router/scoring.ts`, `router/profile-route.ts`) | Explicit rule list with a classifier and a preview |
| F7 | Per-model waterfall editor: provider/key rungs, Use toggle, drag order | partial | Routing editor (`components/polar/routing-editor.tsx`, `routing-profiles.tsx`) orders models, key order per provider | One editor per model listing every rung across keys and scopes |
| F8 | Failover-only rungs (used only for named failure kinds) | missing | Failure kinds exist (`lib/polar/provider-failure.ts`) | Per-rung rule list |
| F9 | Per-request retry and fallback controls | missing | - | Body object / headers: max attempts, allow fallbacks, pin route |
| F10 | Route headers (who answered, depth, reason) | have | `router/headers.ts` (`X-Routed-Via`, `X-Fallback-Detail`) | Depth header, alias headers |
| F11 | Capability filtering (tools, vision) | have | `router/capabilities.ts` | Structured-output capability |

### G. Observability

| Id | Feature | Status | Polar today | Gap |
|---|---|---|---|---|
| G1 | Per-request ledger: tokens, cost, latency, TTFT, key, fallback | have | `PolarUsage` (incl. `firstTokenMs`, `answerMs`, `cached`, `fellBackFrom`) | Request id, status, failure class, end user, session, trace, tags, path |
| G2 | Attempts per request | partial | `PolarRouteOutcome` per step, not linked to a request | `requestId` on both tables |
| G3 | Request log table: columns chooser, filters, sort, cursor paging, live follow, drawer | missing | Usage page charts only (`components/polar/polar-usage.tsx`) | Virtualized log at each scope |
| G4 | Saved views (personal / shared) | missing | - | View table |
| G5 | Export CSV / JSONL | missing | - | Background export job |
| G6 | Request content capture with retention | missing | Chat threads are stored; gateway calls are not | Opt-in body store with expiry |
| G7 | Sessions and traces: headers, span tree, search | missing | Code sessions are a different feature (`app/api/v1/sessions`) | Session/trace ids on calls, tree view |
| G8 | OTLP/HTTP span ingest | missing | - | `/v1/traces` |
| G9 | Checks: rule checks (free) and AI checks (flag / tag / multi-tag), sampling, budget, backfill, alerts, webhooks | missing | Webhook signing exists (`lib/agents/session-webhook-sign.ts`) | Checks engine |
| G10 | Feedback on a request | partial | Chat answer feedback (`lib/polar/answer-feedback-service.ts`, `PolarAnswerFeedback`) | `/v1/feedback` for gateway requests |
| G11 | Scores, annotation queues, datasets | missing | - | Late phase, optional |
| G12 | Read-only SQL over traces | out of scope | - | Too much attack surface for the benefit; filters and export cover it |

### H. Usage and spend

| Id | Feature | Status | Polar today | Gap |
|---|---|---|---|---|
| H1 | Personal usage: per day, model, chat, cost | have | `lib/polar/usage-report.ts`, `usage-insights.ts`, Polar > Settings > Usage | - |
| H2 | Deployment usage, top spenders | have | `providers/deployment-usage-card.tsx`, `app/api/admin/polar-usage` | - |
| H3 | `/v1/usage` for a key | have | `lib/polar/gateway/usage-report.ts` | - |
| H4 | Org usage report | missing | - | Org scope |
| H5 | Breakdowns by key, group, member, end user, tag; p50/p95 latency; compare previous period | partial | Per provider, per key, success rate, cache hits (`usage-insights.ts`) | Remaining dimensions |
| H6 | Hourly rollups for scale | missing | Reads scan `PolarUsage` | `PolarUsageHour` like `ApiKeyCallHour` |
| H7 | Frozen monthly statements, CSV | missing | Deploy has `StatementSnapshot` | Same pattern for Polar spend |

### I. Catalog and providers

| Id | Feature | Status | Polar today | Gap |
|---|---|---|---|---|
| I1 | Searchable models catalog | partial | Card grid with search, type/host/speed/license filters, price and context bands (`components/polar/model-market-*.tsx`, `ModelMarketEntry`) | Table view with sortable columns |
| I2 | Context, max output, max input, input / cached input / output prices | partial | `contextTokens`, `priceIn`, `priceOut`, `tokensPerSec`, `score` | `maxOutputTokens`, `priceCachedIn`; max input derived |
| I3 | Per-model providers (rungs) with prices and data posture | partial | `ModelProviderEntry`, `lib/agents/model-catalog.ts` | Per-provider rows on the model drawer |
| I4 | Models added per scope | have | `ModelMarketPick` instance/org/account | - |
| I5 | Providers table: connections, health, last used, spend | partial | Providers screens (`_polar/providers/providers-screen.tsx`, `custom-providers-card.tsx`), key probe (`lib/agents/key-probe.ts`) | Table view at each scope |
| I6 | Measured uptime and latency per route | partial | `PolarRouteStat` hourly | Show on catalog and providers tables |

### J. BYOK

| Id | Feature | Status | Polar today | Gap |
|---|---|---|---|---|
| J1 | Own keys used before shared ones, no markup | have | `UserModelKey` (account / instance), `lib/agents/model-keys.ts`, `polar.spend` | Org-owned keys |
| J2 | Key check, expiry, enable toggle, cooling | have | `key-probe.ts`, `model-key-expiry.ts`, `UserModelKey.enabled` | - |
| J3 | Subscription sign-ins pooled with keys | have | `lib/polar/claude-subscription/`, `lib/agents/provider-logins.ts`, `account-rotation.ts` | Group assignment |
| J4 | Keyless free providers | have | `lib/polar/keyless.ts` | - |

### K. Data controls

| Id | Feature | Status | Polar today | Gap |
|---|---|---|---|---|
| K1 | Content storage switch per scope; per-key do-not-store; per-request header | missing | Nothing is stored for gateway calls today (the default stays that) | Switches that gate G6, G7, G9 |
| K2 | Zero-retention / no-training provider routing (full / partial / off) | missing | - | Provider posture data + router filter |
| K3 | Provider allowlist / denylist per scope | missing | Instance can pause providers (`lib/integrations/provider-pause.ts`) | Per-scope lists |
| K4 | Prompt-caching toggle | missing | - | Strip cache markers when off |
| K5 | Retention: default days, overrides by tag, keep one request, eviction | missing | - | With G6 |
| K6 | Processing regions | out of scope | - | No sourced region data per provider |

### L. Response cache

| Id | Feature | Status | Polar today | Gap |
|---|---|---|---|---|
| L1 | Exact-match cache, owner-isolated, bounded, TTL | have | `lib/polar/gateway/cache.ts`, instance opt-in `gateway/settings.ts` | - |
| L2 | Org and key scope (follow / on / off) | missing | Instance only | Scoped settings |
| L3 | Request headers: on/off, TTL, seed; HIT/MISS response header | missing | - | Headers |
| L4 | Saved cost on cached rows | partial | `PolarUsage.cached` | `savedUsd` |
| L5 | Disabled when storage is off or a key is do-not-store | missing | - | Tie to K1 |

### M. API surfaces

| Id | Feature | Status | Polar today |
|---|---|---|---|
| M1 | Chat Completions, Responses, Messages, count_tokens, Gemini generateContent, Ollama, completions | have | `lib/polar/compat/*`, `app/api/v1/*`, `app/api/v1beta/*`, `app/api/ollama/*` |
| M2 | Embeddings, image generation, speech, transcription | have | `lib/polar/gateway/embeddings.ts`, `gateway/media.ts` |
| M3 | Image edits | missing | - |
| M4 | Batches and files | missing | - |
| M5 | Videos | out of scope for now | - |
| M6 | Gateway-run web search and tool search | partial | Polar chat has web tools (`lib/polar/web.ts`, `tool-relevance.ts`); not on the compatible API |

### Out of scope

Credits, plans, referrals, payouts, reseller listing, uncensored-model
moderation, fine-tuning and custom-model training, learned routers, decision
endpoints, read-only SQL. Polaris is self-hosted; billing is the operator's
provider accounts.

## Phased plan

One PR per row unless noted. Each PR: Zod schema at every boundary, tests under
`dashboard/apps/web/test/polar/<area>/`, `npm run build` green, idempotent
additive migration under `packages/db/prisma/migrations/<timestamp>_<name>/`.

### Phase 0 - Scope foundation

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 0.1 | `PolarScope` type (`instance` / `org:<id>` / `account:<id>`), reuse `ownerKeyOf`; `scopesFor(user, actingOrgId)`; `narrow()` and `stack()` resolvers | `lib/polar/scope.ts` (new), reuse `lib/marketplace/pick-scope.ts` | none | pure resolver tests | all |
| 0.2 | Org permission `polar.manage` and its meta; acting-organization and `polar.manage` helpers; org nav entry and "Polar" page showing what has been made for the organization | `packages/core/src/schemas/organizations.ts`, `lib/polar/acting-org.ts` (new), `app/(app)/account/organizations/[slug]/polar/page.tsx` (new), `app/(app)/account/organizations/[slug]/org-permission-catalog.ts`, `lib/apps.ts` | none (permissions are strings; `admin` role holds `*`) | permission meta test | org |
| 0.3 | Org-owned gateway keys, profiles and URL tokens: a key, token or profile minted on the org shelf carries the org, and compat/MCP auth refuses one whose maker left the org | `lib/polar/gateway/profiles.ts`, `compat/auth.ts`, `mcp/tools/gateway.ts`, `account/api-keys/actions.ts`, `account/api-keys/polar-actions.ts` | `PolarGatewayKey.orgId`, `PolarGatewayProfile.orgId`, `PolarGatewayToken.orgId` nullable + index | auth resolves acting org, refuses a credential off the roster | org, account |

### Phase 1 - Catalog table (owner priority, independent)

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 1.1 | Table view beside cards (toggle remembered per browser): model, maker, providers, context, max output, max input, input/cached/output $ per M, speed, inputs/outputs, license, score, added-for. Every column sortable; existing search and filters drive both views; row opens the model drawer | `components/polar/model-market-table.tsx` (new), `model-market.tsx`, reuse `components/paged-list/virtual-table-body.tsx` | none | sort and column render tests | all (existing picks) |
| 1.2 | Fill `maxOutputTokens` and `priceCachedIn` from catalog sources that publish them; null shows as a dash, never a guess | `lib/integrations/provider-catalog.ts`, `lib/agents/model-catalog.ts` | `ModelMarketEntry.maxOutputTokens Int?`, `priceCachedIn Float?` | parser fixtures | all |
| 1.3 | Model drawer: per-provider rows (price, context, measured success and latency from `PolarRouteStat`) | `components/polar/model-market-facts.tsx` | none | drawer test | all |

### Phase 2 - Providers table and org BYOK

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 2.1 | Providers table at each scope: provider, keys, enabled, probe state, cooling until, last used, month spend, strategy; row opens the existing key editor | `components/polar/providers-table.tsx` (new), `_polar/providers/providers-screen.tsx`, Polar > Settings > Providers, org Polar tab | none | table test | all |
| 2.2 | Org-owned provider keys; key order account -> org -> instance; org admins manage them | `lib/agents/model-keys.ts`, `key-strategy.ts`, `lib/polar/access.ts` | `UserModelKey.orgId` nullable + partial unique indexes per org name; `ModelKeyStrategy.orgId` | key source order tests, isolation between orgs | org |
| 2.3 | "Available to" on instance and org keys: everyone, or listed groups/roles/teams | `lib/agents/model-keys.ts` | `UserModelKey.audience String @default("")` (JSON; empty = everyone) | audience filter tests | instance, org |

### Phase 3 - Named aliases with revisions

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 3.1 | Alias store: create, repoint (new revision), retire, rollback (activates an earlier revision as a new one); resolution account -> org -> instance; names cannot shadow a catalog model id | `lib/polar/aliases.ts` (new) | `PolarModelAlias` (id, ownerKey, userId?, orgId?, name, activeRevisionId?, active, timestamps; unique ownerKey+name), `PolarModelAliasRevision` (id, aliasId, number, target JSON: model or routing profile + optional fallback list, note, createdById, createdAt; unique aliasId+number) | revision and rollback tests | all |
| 3.2 | Serve aliases: compat route resolution, `/v1/models`, pickers; `X-Polar-Alias` and `X-Polar-Alias-Revision` headers; usage rows record alias + revision | `compat/route-model.ts`, `compat/models.ts`, `router/headers.ts` | `PolarUsage.aliasId`, `aliasRevision` nullable | route tests per wire | all |
| 3.3 | Aliases table + history drawer (diff of targets, who, when, Roll back) at each scope | `components/polar/aliases-table.tsx` (new), admin, org and account settings | none | UI tests | all |

### Phase 4 - Model access

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 4.1 | Access rules: subject (everyone, user, role, group, team, org role, gateway profile), mode all / only these, model and alias list. Effective list = intersection down the scope chain; no rule = unchanged behavior | `lib/polar/model-access.ts` (new) | `PolarModelAccess` (id, ownerKey, subjectType, subjectId, mode, models String[], timestamps; unique ownerKey+subjectType+subjectId) | intersection tests, empty-rule = allow-all regression | all |
| 4.2 | Enforce in pickers, `router/plan.ts`, `/v1/models`, compat refusal `403 model_not_allowed` naming the rule's scope | `lib/polar/models.ts`, `router/plan.ts`, `compat/run.ts` | none | refusal and listing tests | all |
| 4.3 | Access editor per subject (reuse the role/group pickers), shown disabled with the reason when the reader lacks permission | settings screens | none | UI tests | all |

### Phase 5 - Budgets

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 5.1 | Budget store and spend reader over `PolarUsage.costUsd` (micro-USD integers in new code); periods day/week/month/year UTC | `lib/polar/budgets.ts` (new) | `PolarBudget` (id, ownerKey, userId?, orgId?, name, subjectType everyone/user/role/group/team/keys/model/profile, subjectId, perMember, limitMicroUsd BigInt, resetPeriod, countsOwnKeys, alertLevels Int[], paused, timestamps), `PolarBudgetKey` (budgetId, apiKeyId; unique apiKeyId so a key has one shared budget) | period boundary and per-member tests | all |
| 5.2 | Enforcement before dispatch with an in-process reservation (estimated max cost), settled on usage write; tightest refuses; `429 budget_exceeded` naming budget and reset; own-key spend only counted when the toggle is on | `compat/run.ts`, `gateway/call.ts`, `router/quota.ts`, Polar chat entry | `PolarUsage.requestId` (shared with G) | concurrency and settle tests | all |
| 5.3 | Budgets table: limit, spent, remaining, members over limit, reset, keys; member breakdown drawer | settings screens | none | UI tests | all |
| 5.4 | Alerts at each budget's levels, once per period, to the owner and the scope's admins; reuse notification path of `key-budget-alerts.ts` | `lib/polar/budget-alerts.ts` (new), cron route | `PolarBudgetAlert` (budgetId, period, level; unique) | one-alert-per-level test | all |
| 5.5 | Profile USD ceiling beside tokens/requests | `gateway/profiles.ts` | `PolarGatewayProfile.monthlyMicroUsd BigInt?` | ceiling test | account, org |

### Phase 6 - Guardrails

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 6.1 | Engine: policies per subject, input/output stages, block / redact, enforce / observe, protected / unprotected, pause, per-check timeout; instance policies cannot be disabled below | `lib/polar/guardrails/engine.ts` (new) | `PolarGuardrailPolicy` (id, ownerKey, subjectType, subjectId, mode, protected, paused, checks JSON, timestamps) | engine tests | all |
| 6.2 | Native detectors: PII (email, phone, card with Luhn, IBAN with mod-97, national ids), secrets (known key prefixes + entropy; reuse any secret patterns already in the repo), prompt-injection heuristics; redaction never rewrites tool-call arguments (redact becomes block) | `lib/polar/guardrails/detectors/*.ts` | none | fixture corpus per detector | all |
| 6.3 | Wire into compat and chat: input before routing; output buffered only when an output check applies; non-inspectable surfaces refused under enforcing input checks | `compat/run.ts`, chat route | none | per-wire tests incl. streaming | all |
| 6.4 | Classifier checks: content safety through a model the scope already has (off by default), and custom HTTPS endpoint (SSRF-safe fetch, encrypted bearer, last four shown) | `lib/polar/guardrails/classifier.ts` | token encrypted in policy checks JSON via the credential envelope | timeout / fail-closed tests | all |
| 6.5 | Decision counts hourly, no content; Guardrails table with 7-day blocked/redacted/failed | `lib/polar/guardrails/stats.ts`, screens | `PolarGuardrailHour` (policyId, hour, blocked, redacted, failed; PK) with 30-day sweep | rollup tests | all |

### Phase 7 - Waterfalls and request controls

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 7.1 | Per-model waterfall: rungs (provider + key or "any key"), Use toggle, drag order, at least one on; feeds `router/plan.ts` before profile order | `lib/polar/waterfall.ts` (new), `router/plan.ts` | `PolarWaterfall` (id, ownerKey, model, rungs JSON, updatedAt; unique ownerKey+model) | plan order tests | all |
| 7.2 | Failover-only rungs keyed by `provider-failure.ts` kinds | `router/chain.ts` | in rungs JSON | chain tests | all |
| 7.3 | Per-request controls: body `polar.retry` / `polar.routing` and headers (max attempts, allow fallbacks, pin route); never bypass budgets, access or guardrails | `compat/*-request.ts`, `router/chain.ts` | none | wire parsing tests | account (per call) |
| 7.4 | Route depth header | `router/headers.ts` | none | header test | all |
| 7.5 | Content-rule routing alias: ordered rules (classifier question + threshold -> model), default, fallback, max wait, preview | `lib/polar/router/rules.ts` (new) | stored as alias target kind `rules` (phase 3 table) | preview and timeout tests | all |

### Phase 8 - Request log

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 8.1 | Ledger fields: requestId (returned as `x-request-id`), status, failureClass, httpStatus, endUser, sessionId, traceId, parentRequestId, stepPath, tags JSON, path, orgId; refused calls recorded without content (rate-capped) | `compat/usage.ts`, `lib/polar/usage.ts`, `router/outcomes.ts` | additive nullable columns on `PolarUsage`; `PolarRouteOutcome.requestId`; indexes (orgId, createdAt), (sessionId), (traceId), (requestId) | ledger tests | all |
| 8.2 | Header intake: end user, session id/name, parent session, `traceparent`, step path, tags (max 16, malformed = 400), stripped before the provider | `compat/gateway-schemas.ts` | none | header schema tests | all |
| 8.3 | Log API with cursor paging, filters (window, model, provider, key, status, end user, tag, session, cost/latency/token ranges, cache, text when stored), sort | `app/api/polar/requests/route.ts` (new), `lib/polar/request-log.ts` | none | filter tests | all (account sees own; org admins see org; instance admins all) |
| 8.4 | Log table: column chooser, sort, live follow, drawer (attempts, cost, headers, body when stored, "show only this"), deep link | `components/polar/request-log/*` | none | UI tests | all |
| 8.5 | Saved views and export (CSV / JSONL as a background job, streamed file) | `lib/polar/request-views.ts` | `PolarRequestView` (id, ownerKey, userId, name, filters JSON, columns, sort, shared) | export tests | all |

### Phase 9 - Data controls and content capture

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 9.1 | Storage switch per scope (off by default), per key do-not-store, request header `X-Polar-Storage` (none / no-request / no-response) | `lib/polar/data-controls.ts` (new) | `PolarDataControls` (ownerKey PK, storeContent, retentionDays, promptCaching, zdrMode, providerAllow String[], providerDeny String[]) ; `PolarGatewayProfile.storage` | narrowing tests | all |
| 9.2 | Body store with expiry, gzip, size cap per request and per scope, sweep cron; disk warnings through the existing storage alerts | `lib/polar/request-bodies.ts` | `PolarRequestBody` (requestId PK, ownerKey, body Bytes, bytes, expiresAt; index expiresAt) | retention and eviction tests | all |
| 9.3 | Provider posture (zero retention, no training) as sourced fields in the provider catalog; unknown = not ZDR; full / partial / off router filter | `lib/integrations/provider-catalog.ts`, `router/plan.ts` | `ModelProviderEntry.zdr Boolean?`, `noTraining Boolean?` | filter tests | all |
| 9.4 | Provider allow/deny and prompt-caching toggle in the router | `router/plan.ts`, compat request builders | none | tests | all |
| 9.5 | Retention overrides by tag and "keep this request" | `lib/polar/request-bodies.ts` | `PolarRetentionRule`, `PolarRequestKeep` | tests | all |

### Phase 10 - Response cache scopes

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 10.1 | Org and key modes (follow / on / off) under the instance switch; default TTL per scope | `gateway/cache.ts`, `gateway/settings.ts` | `PolarDataControls.cacheMode`, `cacheTtlSeconds`; `PolarGatewayProfile.cacheMode` | precedence tests | all |
| 10.2 | Headers `X-Polar-Cache` (true/false), `-Ttl`, `-Seed`; response `X-Polar-Cache: HIT/MISS`; key includes seed; off when storage is off or key is do-not-store | `gateway/cache.ts`, compat wires | none | header tests | all |
| 10.3 | Saved cost on hits, shown in log and usage | `compat/usage.ts` | `PolarUsage.savedUsd Float?` | test | all |

### Phase 11 - Sessions and traces

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 11.1 | Sessions list and trace tree built from ledger rows (session, trace, parent, step path); inferred tool spans only when bodies are stored | `lib/polar/sessions.ts`, `components/polar/request-log/sessions-*` | none (uses 8.1 columns) | tree builder tests | all |
| 11.2 | OTLP/HTTP JSON ingest at `/v1/traces` (gzip, size and rate caps), spans merged by trace id; protobuf decoder written natively in a follow-up PR | `app/api/v1/traces/route.ts`, `lib/polar/otlp.ts` | `PolarSpan` (id, ownerKey, traceId, parentId, sessionId, name, kind, startedAt, durationMs, status, model, tokens, attrs JSON, expiresAt) | ingest fixtures | all |
| 11.3 | Search inside stored content (Postgres full text on `PolarRequestBody`, only when storage is on) | `lib/polar/request-search.ts` | generated tsvector column + GIN index, additive | search tests | all |

### Phase 12 - Checks

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 12.1 | Rule checks: contains / not contains, bounded regex (length and time capped), tool called / not called, failed, latency / cost / output tokens above; filters by key, model, provider, end user, tag; free, run at settle | `lib/polar/checks/rules.ts` | `PolarCheck` (id, ownerKey, name, kind, scope, question, labels, threshold, rule JSON, filters JSON, sampleRate, gateCheckId, monthlyBudget, status, alert JSON, webhook JSON), `PolarCheckResult` (requestId, checkId, score, labels, createdAt; PK) | rule fixtures | all |
| 12.2 | AI checks (flag / tag / multi-tag) on a model the scope holds, sampled, monthly budget, queued job, only on stored content | `lib/polar/checks/ai.ts` | none | job tests with a fake model | all |
| 12.3 | Checks view (scored, flagged, rate, labels, 14-day sparkline), log filters, playground | screens | none | UI tests | all |
| 12.4 | Alerts and signed webhooks (reuse `session-webhook-sign.ts`), backfill job with estimate | `lib/polar/checks/delivery.ts` | `PolarCheckBackfill` | signature and dedupe tests | all |
| 12.5 | Feedback on gateway requests (`/v1/feedback`), joined to the log | `app/api/v1/feedback/route.ts`, `answer-feedback-service.ts` | `PolarAnswerFeedback.requestId` nullable | test | all |

### Phase 13 - Usage and spend

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 13.1 | Hourly rollup (model, provider, key, user, org, payer) written at settle, swept after 400 days; reports read it | `lib/polar/usage-rollup.ts` | `PolarUsageHour` (PK hour+dims hash) | rollup equivalence test | all |
| 13.2 | Org usage report; breakdowns by key, group, member, end user, tag; p50/p95 latency; compare previous period | `usage-insights.ts`, `usage-report.ts`, org Polar tab | none | report tests | all |
| 13.3 | Frozen monthly statements and CSV export | `lib/polar/usage-statement.ts` | `PolarStatementSnapshot` (ownerKey, month, data JSON) | snapshot stability test | all |

### Phase 14 - Keys

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 14.1 | Rotate with overlap (1-72 h): new key keeps profile, budget, rules; old key gets `expiresAt` | `gateway/profiles.ts`, keys screen | none | rotate test | account, org |
| 14.2 | Show IP / country / user-agent rules on the Polar keys screen | keys screen | none | UI test | account, org |

### Phase 15 - Management API

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 15.1 | REST under `/api/v1/polar/` for aliases, access, budgets, guardrails, waterfalls, data controls, cache, keys; API key scope `polar.manage`; same services as the screens | `app/api/v1/polar/**` | none | route tests, scope refusal tests | all |

### Phase 16 - Optional surfaces

| PR | Scope | Files | Data model | Tests | Scopes |
|---|---|---|---|---|---|
| 16.1 | Image edits | `compat/images.ts` | none | tests | all |
| 16.2 | Batches and files as background jobs, settled line by line | `lib/polar/batches.ts` | `PolarBatch`, `PolarBatchFile` | tests | all |
| 16.3 | Scores, annotation queues, datasets | `lib/polar/evals/*` | new tables | tests | all |

## Dependencies

- Phase 0 before every scoped phase. Phase 1 and 14 are independent.
- 8.1 (request id) before 5.2, 10.3, 11, 12.
- 9.1 (storage switch) before 9.2, 10.2, 11.1 inferred spans, 11.3, 12.2.
- 3.1 before 7.5.

## Not verified

- Measured per-provider data posture (zero retention, no training) needs a sourced
  value per provider; without one the field stays null and the router treats it
  as not zero-retention.
- Container behavior of the body store under disk pressure has not been exercised
  on this machine (no Docker).
