/**
 * The health probe of every account a model list cannot answer for: plan
 * sign-ins, subscription logins, cloud accounts and providers with no
 * key-check endpoint.
 *
 * The cheapest authenticated call each one has:
 *
 * - ChatGPT plan: the login renewed when due, then Codex's model list.
 * - Claude plan token: Anthropic's model list with the OAuth beta header.
 * - GitHub Copilot: `copilot_internal/user`.
 * - Amazon Bedrock: ListFoundationModels.
 * - Venice: `api_keys/rate_limits`, which carries the balance.
 * - Another provider with no key check: a completion of one token on its
 *   default model, the only call that says whether the account can pay.
 *
 * A plan never runs a model. What none of these can ask (a login kept as a
 * folder on a machine) is "unsupported", which the screen says as not checked.
 *
 * Server-only.
 */

import { keyHeaders } from "@/lib/integrations/key-header";
import { signinEnv } from "@/lib/agents/agent-signins";
import type { KeyQuota } from "@/lib/agents/key-limits";
import { copilotUrls } from "@/lib/agents/signin-copilot";
import { readOAuthSecret } from "@/lib/agents/provider-oauth";
import { readCloudSecret } from "@/lib/agents/cloud-credentials";
import { configuredRequest, readAtMost } from "@/lib/safe-fetch";
import { PROVIDER_ENDPOINTS } from "@/lib/polar/provider-endpoints";
import { classifyProviderFailure } from "@/lib/polar/provider-failure";
import { BedrockListError, listBedrock } from "@/lib/marketplace/bedrock";
import { planCredential, planModelsRequest } from "@/lib/agents/plan-models";
import { loginRequest, type LoginRequest } from "@/lib/agents/provider-login-http";
import { providerMessage, providerIsCheckable, probeProviderKey } from "@/lib/agents/provider-key-check";
import { CHATGPT_PLAN_ENV, planAccessForRow } from "@/lib/agents/chatgpt-plan-credential";
import { catalogEndpoint, catalogProvider } from "@/lib/integrations/provider-catalog-snapshot";
import { unwrapLogin, signinRowById, type ProbeCandidate } from "@/lib/agents/model-keys";

const CLAUDE_PLAN_ENV = "CLAUDE_CODE_OAUTH_TOKEN";
const CLAUDE_MODELS_URL = "https://api.anthropic.com/v1/models?limit=1";
const VENICE_LIMITS_URL = "https://api.venice.ai/api/v1/api_keys/rate_limits";
const TIMEOUT_MS = 15_000;
const BODY_MOST = 64 * 1024;

export type AccountVerdict =
    /** `paid`: the answer proves the account can pay, so it ends a credit cool-down too. */
    | { readonly kind: "ready"; readonly paid?: boolean; readonly quota?: KeyQuota | null }
    /** The credential itself was refused. `signin`: only signing in again fixes it. */
    | { readonly kind: "refused"; readonly reason: "key" | "signin" }
    | { readonly kind: "limited"; readonly reason: "credit" | "rate" }
    | { readonly kind: "unknown" }
    | { readonly kind: "unsupported" };

export interface AccountProbeDeps {
    readonly request?: LoginRequest;
    readonly now?: number;
}

const UNKNOWN: AccountVerdict = { kind: "unknown" };
const UNSUPPORTED: AccountVerdict = { kind: "unsupported" };

/** A refused status read the way a turn's failure is. */
function verdictOfFailure(
    status: number,
    body: string,
    headers: Record<string, string> = {},
    reason: "key" | "signin" = "key"
): AccountVerdict {
    const failure = classifyProviderFailure({
        statusCode: status,
        responseBody: body,
        responseHeaders: headers,
        message: providerMessage(body) ?? ""
    });
    if (failure.kind === "key") return { kind: "refused", reason };
    if (failure.kind === "credit" || failure.kind === "paid") return { kind: "limited", reason: "credit" };
    if (failure.kind === "rate") return { kind: "limited", reason: "rate" };
    return UNKNOWN;
}

/** An identity read's status: only 401 refuses (a 403 there is as often a
 *  missing scope or a bot check as a revoked login). */
function identityVerdict(status: number): AccountVerdict {
    if (status >= 200 && status < 300) return { kind: "ready" };
    if (status === 401) return { kind: "refused", reason: "signin" };
    if (status === 429) return { kind: "limited", reason: "rate" };
    return UNKNOWN;
}

async function chatgptPlan(candidate: ProbeCandidate, request: LoginRequest, now: number): Promise<AccountVerdict> {
    const row = candidate.signin;
    if (!row) return UNKNOWN;
    const access = await planAccessForRow(row, () => signinRowById(row.id), { request, now });
    if (access.state === "expired" || access.state === "signed-out") return { kind: "refused", reason: "signin" };
    if (access.state !== "ready") return UNKNOWN;
    const credential = planCredential(access.stored);
    if (!credential) return { kind: "refused", reason: "signin" };
    const response = await planModelsRequest(credential, request);
    return identityVerdict(response.status);
}

async function claudePlan(token: string, request: LoginRequest): Promise<AccountVerdict> {
    const response = await request(CLAUDE_MODELS_URL, {
        method: "GET",
        headers: {
            authorization: `Bearer ${token.trim()}`,
            accept: "application/json",
            "anthropic-version": "2023-06-01",
            "anthropic-beta": "oauth-2025-04-20"
        }
    });
    return identityVerdict(response.status);
}

async function copilot(token: string, domain: string | null, request: LoginRequest): Promise<AccountVerdict> {
    const response = await request(copilotUrls(domain).user, {
        method: "GET",
        headers: { accept: "application/json", authorization: `Bearer ${token}` }
    });
    const verdict = identityVerdict(response.status);
    if (verdict.kind === "refused") return { kind: "refused", reason: "key" };
    const account = response.json as { chat_enabled?: unknown } | null;
    if (verdict.kind === "ready" && account?.chat_enabled === false) return { kind: "refused", reason: "key" };
    return verdict;
}

/** Errors AWS answers for credentials it does not accept; any other 403 is a
 *  key that may invoke models without being allowed to list them. */
const AWS_BAD_CREDENTIAL = /unrecognizedclient|invalidsignature|expiredtoken|invalidclienttokenid/i;

async function bedrock(secret: string): Promise<AccountVerdict> {
    const credential = readCloudSecret(secret);
    if (credential?.provider !== "amazon-bedrock") return UNSUPPORTED;
    try {
        await listBedrock(credential);
        return { kind: "ready" };
    } catch (caught) {
        if (!(caught instanceof BedrockListError)) return UNKNOWN;
        if (caught.status === 401 || (caught.type && AWS_BAD_CREDENTIAL.test(caught.type)))
            return { kind: "refused", reason: "key" };
        return caught.status === 429 ? { kind: "limited", reason: "rate" } : UNKNOWN;
    }
}

/** One request to a key's provider, guarded: some addresses are not ours. One an
 *  administrator added (`local`) may be on the local network. */
async function call(
    url: string,
    init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string },
    local = false
): Promise<{ status: number; body: string; headers: Record<string, string> }> {
    const response = await configuredRequest(url, { ...init, timeoutMs: TIMEOUT_MS }, { allowPrivate: local });
    const bytes = await readAtMost(response as unknown as Parameters<typeof readAtMost>[0], BODY_MOST);
    const type = response.headers?.get("x-amzn-errortype");
    return {
        status: response.status,
        body: bytes ? new TextDecoder().decode(bytes) : "",
        headers: type ? { "x-amzn-errortype": type } : {}
    };
}

async function venice(secret: string): Promise<AccountVerdict> {
    const answer = await call(VENICE_LIMITS_URL, {
        method: "GET",
        headers: { authorization: `Bearer ${secret.trim()}`, accept: "application/json" }
    });
    // 403 is a key limited to other addresses, not one Venice does not know.
    if (answer.status === 403) return UNKNOWN;
    if (answer.status < 200 || answer.status >= 300) return verdictOfFailure(answer.status, answer.body);
    let data: { accessPermitted?: unknown; balances?: Record<string, unknown> } | undefined;
    try {
        data = (JSON.parse(answer.body) as { data?: typeof data }).data;
    } catch {
        return UNKNOWN;
    }
    if (!data?.balances) return UNKNOWN;
    const amounts = ["USD", "DIEM", "BUNDLED_CREDITS"]
        .map((unit) => data.balances![unit])
        .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    if (amounts.length === 0) return UNKNOWN;
    if (data.accessPermitted === false || amounts.every((value) => value <= 0))
        return { kind: "limited", reason: "credit" };
    const usd = data.balances.USD;
    return {
        kind: "ready",
        paid: true,
        quota: typeof usd === "number" && usd > 0 ? { remaining: usd, limit: null, unit: "usd" } : null
    };
}

/** A one-token completion on the provider's default model. */
async function completion(provider: string, secret: string): Promise<AccountVerdict> {
    const endpoint = PROVIDER_ENDPOINTS[provider] ?? catalogEndpoint(provider);
    const slug = catalogProvider(provider)?.defaultModel?.slug;
    if (!endpoint || !slug || !secret.trim()) return UNSUPPORTED;
    const model = slug.startsWith(`${provider}/`) ? slug.slice(provider.length + 1) : slug;
    const anthropic = endpoint.api === "anthropic";
    const responses = endpoint.api === "responses";
    const answer = await call(`${endpoint.baseUrl.replace(/\/+$/, "")}/${anthropic ? "messages" : responses ? "responses" : "chat/completions"}`, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            ...(anthropic
                ? { "x-api-key": secret.trim(), "anthropic-version": "2023-06-01" }
                : keyHeaders(provider, secret.trim()))
        },
        body: JSON.stringify(
            responses
                ? { model, max_output_tokens: 16, input: "hi", store: false }
                : { model, max_tokens: 1, messages: [{ role: "user", content: "hi" }] }
        )
    }, catalogProvider(provider)?.source === "custom");
    if (answer.status >= 200 && answer.status < 300) return { kind: "ready", paid: true };
    return verdictOfFailure(answer.status, answer.body, answer.headers);
}

/** Whether this row is asked here rather than by the key check's model list. */
export function probedByAccount(candidate: ProbeCandidate): boolean {
    return !candidate.secret || candidate.provider === "venice" || !providerIsCheckable(candidate.provider);
}

/** Ask one account. Never throws: a call that could not be made is "unknown". */
export async function probeAccount(candidate: ProbeCandidate, deps: AccountProbeDeps = {}): Promise<AccountVerdict> {
    const request = deps.request ?? loginRequest;
    const now = deps.now ?? Date.now();
    const stored = candidate.stored;
    try {
        const env = signinEnv(candidate.provider);
        if (env === CHATGPT_PLAN_ENV) return await chatgptPlan(candidate, request, now);
        if (!stored) return UNSUPPORTED;
        if (env === CLAUDE_PLAN_ENV)
            return stored.startsWith("sk-ant-") ? await claudePlan(stored, request) : UNSUPPORTED;
        if (candidate.signin || candidate.provider.startsWith("agent-signin-")) return UNSUPPORTED;
        if (readCloudSecret(stored)) return await bedrock(stored);
        const login = readOAuthSecret(stored);
        if (login) {
            if (candidate.provider === "github-copilot")
                return await copilot(login.access, login.metadata?.enterpriseUrl ?? null, request);
            if (!candidate.row || !providerIsCheckable(candidate.provider)) return UNSUPPORTED;
            const { secret } = await unwrapLogin(candidate.row, stored);
            const { check } = await probeProviderKey(candidate.provider, secret);
            if (check.state === "valid") return { kind: "ready" };
            const refused = check.state === "rejected" && (check.code === "invalid" || check.code === "forbidden");
            return refused ? { kind: "refused", reason: "key" } : UNKNOWN;
        }
        if (candidate.provider === "venice") return await venice(stored);
        return await completion(candidate.provider, stored);
    } catch {
        return UNKNOWN;
    }
}
