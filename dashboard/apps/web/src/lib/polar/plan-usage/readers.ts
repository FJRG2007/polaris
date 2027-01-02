/**
 * One request to each provider about one account's usage, and the Codex reset.
 * Endpoints and headers as each vendor's own tool sends them. Nothing sent or
 * received is logged.
 *
 * Server-only.
 */

import { z } from "zod";
import * as parse from "./parsers";
import { jwtClaims } from "@/lib/agents/signin-direct";
import type { PlanProvider, PlanStatus } from "./shape";
import { copilotUrls, USER_API_VERSION } from "@/lib/agents/signin-copilot";
import { configuredRequest, readCapped } from "@/lib/safe-fetch";
import { readPlanFile } from "@/lib/agents/chatgpt-plan-refresh";
import { OPENCODE_GO_USAGE_URL } from "@/lib/agents/signin-opencode";

export const CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
export const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
export const CODEX_RESET_CREDITS_URL =
    "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
export const DEEPSEEK_BALANCE_URL = "https://api.deepseek.com/user/balance";
export const MISTRAL_BUDGET_URL = "https://api.mistral.ai/v1/billing/budget";

export interface UsageResponse {
    readonly status: number;
    readonly json: unknown;
    readonly headers: Readonly<Record<string, string>>;
}

export type UsageRequest = (
    url: string,
    init: {
        method: "GET" | "POST";
        headers: Record<string, string>;
        body?: string;
        timeoutMs?: number;
    }
) => Promise<UsageResponse>;

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 64 * 1024;
const KEPT_HEADERS = ["retry-after", "x-codex-promo-message"] as const;

export const usageRequest: UsageRequest = async (url, init) => {
    const response = await configuredRequest(
        url,
        {
            method: init.method,
            headers: init.headers,
            body: init.body,
            timeoutMs: init.timeoutMs ?? TIMEOUT_MS
        },
        { allowPrivate: false }
    );
    const bytes = await readCapped(
        response as unknown as Parameters<typeof readCapped>[0],
        MAX_BYTES
    );
    let json: unknown = null;
    try {
        json = bytes ? JSON.parse(Buffer.from(bytes).toString("utf8")) : null;
    } catch {
        json = null;
    }
    const headers: Record<string, string> = {};
    for (const name of KEPT_HEADERS) {
        const value = (
            response as { headers?: { get?: (key: string) => string | null } }
        ).headers?.get?.(name);
        if (value) headers[name] = value;
    }
    return { status: response.status, json, headers };
};

/** What a reader needs of an account: the token, and what the login says. */
export interface UsageCredential {
    readonly provider: PlanProvider;
    /** A token or key; for Codex the stored `auth.json`. */
    readonly secret: string;
    /** OpenCode's workspace. */
    readonly orgId?: string | null;
    /** A GitHub Enterprise domain for Copilot; the region's host for GLM, Kimi and MiniMax. */
    readonly domain?: string | null;
}

export type ReadOutcome =
    | { readonly ok: true; readonly parsed: parse.Parsed; readonly notice: string | null }
    | {
          readonly ok: false;
          readonly status: Exclude<PlanStatus, "ok" | "pending">;
          /** How long the provider asked to wait. */
          readonly retryAfterMs: number | null;
      };

/** `Retry-After` in seconds or as a date, at most a day. Pure. */
export function retryAfterMs(value: string | undefined, now: number): number | null {
    if (!value) return null;
    const seconds = Number(value);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
    return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 86_400_000) : null;
}

/** The headers ChatGPT's backend takes for a stored login, or null. */
export function codexHeaders(stored: string): Record<string, string> | null {
    const file = readPlanFile(stored);
    if (!file) return null;
    const claims = jwtClaims(file.tokens.access_token)["https://api.openai.com/auth"] as
        { chatgpt_account_id?: unknown } | undefined;
    const account = file.tokens.account_id ?? claims?.chatgpt_account_id;
    return {
        accept: "application/json",
        authorization: `Bearer ${file.tokens.access_token}`,
        ...(typeof account === "string" && account ? { "chatgpt-account-id": account } : {})
    };
}

const bearer = (token: string): Record<string, string> => ({
    accept: "application/json",
    authorization: `Bearer ${token}`
});

interface Call {
    readonly url: string;
    readonly headers: Record<string, string>;
    readonly parse: (json: unknown) => parse.Parsed | null;
}

function callFor(credential: UsageCredential): Call | null {
    const { secret } = credential;
    switch (credential.provider) {
        case "claude":
            return {
                url: CLAUDE_USAGE_URL,
                headers: { ...bearer(secret.trim()), "anthropic-beta": "oauth-2025-04-20" },
                parse: parse.parseClaudeUsage
            };
        case "codex": {
            const headers = codexHeaders(secret);
            return headers ? { url: CODEX_USAGE_URL, headers, parse: parse.parseCodexUsage } : null;
        }
        case "opencode-go":
            return credential.orgId
                ? {
                      url: OPENCODE_GO_USAGE_URL,
                      headers: { ...bearer(secret), "x-opencode-org-id": credential.orgId },
                      parse: parseGoUsage
                  }
                : null;
        case "copilot":
            return {
                url: copilotUrls(credential.domain ?? null).user,
                headers: { ...bearer(secret), "x-github-api-version": USER_API_VERSION },
                parse: parse.parseCopilotUsage
            };
        case "deepseek":
            return {
                url: DEEPSEEK_BALANCE_URL,
                headers: bearer(secret),
                parse: parse.parseDeepSeekBalance
            };
        case "mistral":
            return {
                url: MISTRAL_BUDGET_URL,
                headers: bearer(secret),
                parse: parse.parseMistralBudget
            };
        case "glm":
            return {
                url: `https://${credential.domain ?? "api.z.ai"}/api/monitor/usage/quota/limit`,
                headers: bearer(secret),
                parse: parse.parseGlmQuota
            };
        case "kimi":
            return {
                url: `https://${credential.domain ?? "api.kimi.ai"}/coding/v1/usages`,
                headers: bearer(secret),
                parse: parse.parseKimiUsage
            };
        case "minimax":
            return {
                url: `https://${credential.domain ?? "api.minimax.io"}/v1/api/openplatform/coding_plan/remains`,
                headers: bearer(secret),
                parse: parse.parseMiniMaxRemains
            };
    }
}

const goMeter = z
    .object({ percent: z.number(), resetsAt: z.unknown() })
    .optional()
    .catch(undefined);
const goUsage = z.object({
    usage: z.object({ rolling: goMeter, weekly: goMeter, monthly: goMeter })
});

/** OpenCode Go's three meters. */
export function parseGoUsage(json: unknown): parse.Parsed | null {
    const read = goUsage.safeParse(json);
    if (!read.success) return null;
    const { usage } = read.data;
    const windows = (
        [
            ["session", usage.rolling],
            ["weekly", usage.weekly],
            ["monthly", usage.monthly]
        ] as const
    ).flatMap(([kind, meter]) =>
        meter
            ? [
                  {
                      kind,
                      label: null,
                      usedPercent: Math.min(100, Math.max(0, meter.percent)),
                      resetsAt: parse.instant(meter.resetsAt)
                  }
              ]
            : []
    );
    return { windows, spend: null, balances: [], resetCredits: null, plan: null };
}

/** One read. Never throws. */
export async function readUsage(
    credential: UsageCredential,
    request: UsageRequest = usageRequest,
    now = Date.now()
): Promise<ReadOutcome> {
    const fail = (
        status: Exclude<PlanStatus, "ok" | "pending">,
        wait: number | null = null
    ): ReadOutcome => ({
        ok: false,
        status,
        retryAfterMs: wait
    });
    const call = callFor(credential);
    if (!call) return fail("no-access");
    try {
        const response = await request(call.url, { method: "GET", headers: call.headers });
        if (response.status === 429)
            return fail("rate-limited", retryAfterMs(response.headers["retry-after"], now));
        if (response.status === 401) return fail("signed-out");
        // Claude answers 403 to a token without the profile scope (the kind
        // `claude setup-token` prints); the others the same for a plan with none.
        if (response.status === 403 || response.status === 404) return fail("no-access");
        if (response.status < 200 || response.status >= 300) return fail("error");
        if (credential.provider === "minimax") {
            const refused = parse.miniMaxRefusal(response.json);
            if (refused) return fail(refused);
        }
        let parsed = call.parse(response.json);
        if (!parsed) return fail("error");
        if (
            credential.provider === "codex" &&
            parsed.resetCredits &&
            parsed.resetCredits.available > 0 &&
            parsed.resetCredits.expiries.length === 0
        ) {
            const detail = await request(CODEX_RESET_CREDITS_URL, {
                method: "GET",
                headers: call.headers
            }).catch(() => null);
            const credits =
                detail && detail.status === 200 ? parse.parseResetCredits(detail.json) : null;
            if (credits) parsed = { ...parsed, resetCredits: credits };
        }
        const notice = response.headers["x-codex-promo-message"]?.trim().slice(0, 200) || null;
        return { ok: true, parsed, notice: credential.provider === "codex" ? notice : null };
    } catch {
        return fail("error");
    }
}

export type ResetOutcome = "reset" | "nothing-to-reset" | "no-credit" | "already-redeemed";

const RESET_CODES: Record<string, ResetOutcome> = {
    reset: "reset",
    nothing_to_reset: "nothing-to-reset",
    no_credit: "no-credit",
    already_redeemed: "already-redeemed"
};

/** Spend one Codex reset. The same `idempotencyKey` never spends a second one.
 *  Null when the answer says nothing about what happened. */
export async function consumeCodexReset(
    stored: string,
    idempotencyKey: string,
    request: UsageRequest = usageRequest
): Promise<ResetOutcome | null> {
    const headers = codexHeaders(stored);
    if (!headers) return null;
    try {
        const response = await request(`${CODEX_RESET_CREDITS_URL}/consume`, {
            method: "POST",
            headers: { ...headers, "content-type": "application/json" },
            body: JSON.stringify({ redeem_request_id: idempotencyKey }),
            timeoutMs: 30_000
        });
        if (response.status < 200 || response.status >= 300) return null;
        const code = (response.json as { code?: unknown } | null)?.code;
        return typeof code === "string" ? (RESET_CODES[code] ?? null) : null;
    } catch {
        return null;
    }
}
