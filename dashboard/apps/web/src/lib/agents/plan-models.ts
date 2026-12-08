/**
 * The models a ChatGPT plan offers through Codex, read the moment the plan is
 * connected instead of after a session has run.
 *
 * Codex lists them itself from `GET <base>/models?client_version=<v>` with the
 * login's access token and account id (openai/codex `codex-rs/models-manager`;
 * base `CHATGPT_CODEX_BASE_URL` in `codex-rs/model-provider-info`). A model is
 * offered when its `visibility` is "list", best `priority` first. The server
 * never refreshes the token: the CLI owns that rotation, so a token that has
 * lapsed answers 401 and the list is simply empty until the next session
 * reports its own.
 *
 * Server-only.
 */

import { signinSecretFor } from "@/lib/agents/model-keys";
import type { NativeModel } from "@/lib/agents/native-models";
import { loginRequest, type LoginRequest } from "@/lib/agents/provider-login-http";

const CODEX_MODELS_URL = "https://chatgpt.com/backend-api/codex/models";

/** Sent as `client_version`: the newest Codex release at the time of writing, so
 *  the plan's catalogue does not hide a model newer than an old number. */
const CLIENT_VERSION = "0.174.0";

const FOUND_TTL_MS = 5 * 60_000;
const MISSED_TTL_MS = 60_000;
const MAX_CACHED = 200;

interface Cached {
    readonly at: number;
    readonly models: readonly NativeModel[];
}

const cache = new Map<string, Cached>();

/** The `/models` answer as the picker lists it: listed models only, best first. */
export function parsePlanModels(json: unknown): NativeModel[] {
    const models = (json as { models?: unknown } | null)?.models;
    if (!Array.isArray(models)) return [];
    const rows: Array<{ id: string; name: string; priority: number }> = [];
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
            priority: typeof row.priority === "number" ? row.priority : Number.MAX_SAFE_INTEGER
        });
    }
    rows.sort((left, right) => left.priority - right.priority);
    return rows.map(({ id, name }) => ({ id, name, provider: "openai" }));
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

/**
 * What this person's ChatGPT plan offers, or an empty list when there is no plan
 * connected, the token has lapsed, or ChatGPT could not be reached.
 */
export async function chatgptPlanModels(
    userId: string,
    request: LoginRequest = loginRequest,
    now: number = Date.now()
): Promise<NativeModel[]> {
    const stored = await signinSecretFor(userId, "CODEX_CHATGPT_AUTH");
    const credential = stored ? planCredential(stored) : null;
    if (!credential) return [];
    const hit = cache.get(credential.token);
    if (hit && now - hit.at < (hit.models.length > 0 ? FOUND_TTL_MS : MISSED_TTL_MS)) return [...hit.models];
    let models: NativeModel[] = [];
    try {
        const response = await request(`${CODEX_MODELS_URL}?client_version=${CLIENT_VERSION}`, {
            method: "GET",
            headers: {
                authorization: `Bearer ${credential.token}`,
                accept: "application/json",
                ...(credential.accountId ? { "chatgpt-account-id": credential.accountId } : {})
            }
        });
        if (response.status >= 200 && response.status < 300) models = parsePlanModels(response.json);
    } catch {
        models = [];
    }
    if (cache.size >= MAX_CACHED) cache.clear();
    cache.set(credential.token, { at: now, models });
    return [...models];
}
