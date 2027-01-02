/**
 * The models a ChatGPT plan offers through Codex, read the moment the plan is
 * connected instead of after a session has run.
 *
 * Codex lists them itself from `GET <base>/models?client_version=<v>` with the
 * login's access token and account id (openai/codex `codex-rs/models-manager`;
 * base `CHATGPT_CODEX_BASE_URL` in `codex-rs/model-provider-info`). A model is
 * offered when its `visibility` is "list", best `priority` first. The login is
 * renewed first when it is about to end (`planAccess`); one the issuer refuses
 * for good is reported as a problem (`ChatgptPlanListing`), never as a plain
 * empty list, so the screen can say "sign-in expired".
 *
 * Server-only.
 */

import { markPlanExpired, planAccess, planAccounts, type PlanAccount } from "@/lib/agents/chatgpt-plan-credential";
import { hasFastTier, type NativeModel } from "@/lib/agents/native-models";
import { loginRequest, type LoginRequest } from "@/lib/agents/provider-login-http";
import { jwtClaims } from "@/lib/agents/signin-direct";
import type { ProblemReason } from "@/lib/polar/source-problems";

const CODEX_MODELS_URL = "https://chatgpt.com/backend-api/codex/models";

/** Sent as `client_version`: the newest Codex release at the time of writing, so
 *  the plan's catalog does not hide a model newer than an old number. */
const CLIENT_VERSION = "0.174.0";

/** How much of the `/models` answer is read. Each model carries Codex's whole
 *  set of instructions, so a plan's catalog is close to a megabyte (940 KB for
 *  a Team plan with 13 models in December 2026); the 64 KB a sign-in answer is
 *  read to cut it in the middle, which read as "no models" and hid every one. */
export const PLAN_MODELS_MAX_BYTES = 8 * 1024 * 1024;

const FOUND_TTL_MS = 5 * 60_000;
/** A failure is looked at again soon: a reconnect or a blip should not hide
 *  the plan for minutes. */
const MISSED_TTL_MS = 10_000;
const MAX_CACHED = 200;

/** What the plan offers, or why it offers nothing. `problem` is null when no
 *  plan is connected (nothing to report) or the list was read. */
export interface ChatgptPlanListing {
    readonly models: NativeModel[];
    readonly problem: ProblemReason | null;
}

/** One ChatGPT sign-in and what it offers. Each stored sign-in is its own
 *  account, with its own models (a Go plan and a Team plan list different ones). */
export interface ChatgptPlanAccountListing extends ChatgptPlanListing {
    readonly account: PlanAccount;
}

interface Cached {
    readonly at: number;
    readonly listing: ChatgptPlanListing;
}

const cache = new Map<string, Cached>();

/** The `/models` answer as the picker lists it: listed models only, best first. */
export function parsePlanModels(json: unknown): NativeModel[] {
    const models = (json as { models?: unknown } | null)?.models;
    if (!Array.isArray(models)) return [];
    const rows: Array<{ id: string; name: string; priority: number; fast: boolean }> = [];
    const seen = new Set<string>();
    for (const entry of models) {
        if (!entry || typeof entry !== "object") continue;
        const row = entry as Record<string, unknown>;
        if (typeof row.slug !== "string" || row.slug === "" || row.visibility !== "list") continue;
        if (seen.has(row.slug)) continue;
        seen.add(row.slug);
        rows.push({
            id: row.slug,
            name: typeof row.display_name === "string" && row.display_name ? row.display_name : row.slug,
            priority: typeof row.priority === "number" ? row.priority : Number.MAX_SAFE_INTEGER,
            fast: hasFastTier(row.service_tiers)
        });
    }
    rows.sort((left, right) => left.priority - right.priority);
    return rows.map(({ id, name, fast }) => ({
        id,
        name,
        provider: "openai",
        ...(fast ? { fast } : {})
    }));
}

/** The plan's model list asked with its login: a read that runs no model, and
 *  the health probe's identity check too. */
export function planModelsRequest(
    credential: { token: string; accountId: string | null },
    request: LoginRequest
) {
    return request(`${CODEX_MODELS_URL}?client_version=${CLIENT_VERSION}`, {
        method: "GET",
        maxBytes: PLAN_MODELS_MAX_BYTES,
        headers: {
            authorization: `Bearer ${credential.token}`,
            accept: "application/json",
            ...(credential.accountId ? { "chatgpt-account-id": credential.accountId } : {})
        }
    });
}

/** The access token and account id inside a stored `auth.json` (base64), or null. */
export function planCredential(stored: string): { token: string; accountId: string | null } | null {
    try {
        const file = JSON.parse(Buffer.from(stored, "base64").toString("utf8")) as {
            tokens?: { access_token?: unknown; account_id?: unknown };
        };
        const token = file.tokens?.access_token;
        if (typeof token !== "string" || token === "") return null;
        const accountId = file.tokens?.account_id;
        return { token, accountId: typeof accountId === "string" && accountId ? accountId : null };
    } catch {
        return null;
    }
}

/** Whether the access token's own `exp` has passed (a token that does not
 *  say is tried, and the provider answers). Pure. */
export function planTokenLapsed(token: string, now: number): boolean {
    const exp = jwtClaims(token).exp;
    return typeof exp === "number" && exp * 1000 <= now;
}

/** The reason a `/models` answer is not a list, from its status. Pure. */
export function planProblemFor(status: number): ProblemReason {
    return status === 401 || status === 403 ? "expired" : status >= 500 || status === 429 ? "unreachable" : "failed";
}

/**
 * What one ChatGPT sign-in offers (`account` is its row id; absent, the first
 * by priority), and when it offers nothing, why. No plan connected is
 * `{ models: [], problem: null }`; a lapsed token, a refusal, an unreachable
 * ChatGPT or an answer without models carries its reason. Each failure is
 * logged on the server (never the token) and cached only briefly.
 */
export async function chatgptPlanListing(
    userId: string,
    request: LoginRequest = loginRequest,
    now: number = Date.now(),
    account?: string
): Promise<ChatgptPlanListing> {
    const access = await planAccess(userId, { request, now, account });
    if (access.state === "none") return { models: [], problem: null };
    if (access.state !== "ready") {
        const problem: ProblemReason = access.state;
        console.warn(`polar: the ChatGPT plan's models could not be listed (${problem})`);
        return { models: [], problem };
    }
    const credential = planCredential(access.stored);
    if (!credential) return { models: [], problem: "signed-out" };
    const hit = cache.get(credential.token);
    if (hit && now - hit.at < (hit.listing.problem === null ? FOUND_TTL_MS : MISSED_TTL_MS)) {
        return { models: [...hit.listing.models], problem: hit.listing.problem };
    }
    let listing: ChatgptPlanListing;
    if (planTokenLapsed(credential.token, now)) {
        listing = { models: [], problem: "expired" };
    } else {
        try {
            const response = await planModelsRequest(credential, request);
            if (response.status >= 200 && response.status < 300) {
                const models = parsePlanModels(response.json);
                listing = { models, problem: models.length > 0 ? null : "failed" };
            } else {
                listing = { models: [], problem: planProblemFor(response.status) };
                if (listing.problem === "expired") await markPlanExpired(userId, account);
            }
        } catch {
            listing = { models: [], problem: "unreachable" };
        }
    }
    if (listing.problem) console.warn(`polar: the ChatGPT plan's models could not be listed (${listing.problem})`);
    if (cache.size >= MAX_CACHED) cache.clear();
    cache.set(credential.token, { at: now, listing });
    return { models: [...listing.models], problem: listing.problem };
}

/**
 * Every ChatGPT sign-in's own listing, best priority first. One account that
 * is expired or unreachable reports its own problem and never hides another's
 * models (each is read apart, and a read that throws becomes that account's
 * `failed`).
 */
export async function chatgptPlanAccountListings(
    userId: string,
    request: LoginRequest = loginRequest,
    now: number = Date.now()
): Promise<ChatgptPlanAccountListing[]> {
    const accounts = await planAccounts(userId);
    return Promise.all(
        accounts.map(async (account): Promise<ChatgptPlanAccountListing> => {
            try {
                return { account, ...(await chatgptPlanListing(userId, request, now, account.id)) };
            } catch (error) {
                console.error("polar: a ChatGPT sign-in could not be read", error);
                return { account, models: [], problem: "failed" };
            }
        })
    );
}

/** What this person's ChatGPT plan offers, an empty list when it offers none
 *  (`chatgptPlanListing` says why). */
export async function chatgptPlanModels(
    userId: string,
    request: LoginRequest = loginRequest,
    now: number = Date.now()
): Promise<NativeModel[]> {
    return (await chatgptPlanListing(userId, request, now)).models;
}

/** The first ChatGPT account (best priority) whose list has this model, or null. */
export async function planAccountForModel(
    userId: string,
    model: string,
    request: LoginRequest = loginRequest,
    now: number = Date.now()
): Promise<string | null> {
    const listings = await chatgptPlanAccountListings(userId, request, now);
    return listings.find((listing) => listing.models.some((entry) => entry.id === model))?.account.id ?? null;
}
