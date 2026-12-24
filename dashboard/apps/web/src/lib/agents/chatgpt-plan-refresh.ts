/**
 * Renewing the stored ChatGPT plan login (the `auth.json` Codex reads).
 *
 * The converged approach in Codex, OpenCode, OpenClaw and Hermes: the party
 * that spends the token renews it, shortly before it ends, under one lock;
 * the rotated refresh token is saved before anything else uses it; and a
 * refresh the issuer refuses for good is a sign-in to redo, never a silent
 * retry. Sources, each read on 2026-12-21:
 *
 * - Endpoint, client id and JSON body: openai/codex `codex-rs/login/src/auth/
 *   manager.rs` (`REFRESH_TOKEN_URL`, `CLIENT_ID`, `request_chatgpt_token_refresh`
 *   with `TokenEncoding::Json`). OpenCode sends the same grant form-encoded
 *   (anomalyco/opencode `packages/core/src/plugin/provider/openai.ts`, `refresh`).
 * - Window: Codex refreshes when the access token ends within five minutes
 *   (`CHATGPT_ACCESS_TOKEN_REFRESH_WINDOW_MINUTES`), OpenCode likewise.
 * - Permanent failures: `refresh_token_expired`, `refresh_token_reused`,
 *   `refresh_token_invalidated` and a 400 `invalid_grant` are final
 *   (`classify_refresh_token_failure`); anything else is transient.
 *
 * Pure apart from the `request` it is handed. The store, the lock and the
 * write-back are `chatgpt-plan-credential.ts`.
 */

import type { LoginRequest } from "@/lib/agents/provider-login-http";
import {
    jwtClaims,
    OPENAI_OAUTH_CLIENT_ID,
    OPENAI_TOKEN_URL,
    tokenIdentity
} from "@/lib/agents/signin-direct";

/** Codex's own window: renew when the access token ends within five minutes. */
export const PLAN_REFRESH_MARGIN_MS = 5 * 60_000;

/** For a credential about to be handed to a Code session: that session's Codex
 *  renews (and rotates) its own copy once the token is near its end, which
 *  would spend the refresh token Polaris holds, so it boots with a day left at
 *  least. */
export const PLAN_SESSION_MARGIN_MS = 24 * 60 * 60_000;

/** What is kept of `auth.json`: only these fields are read here, the rest of the
 *  file is carried through untouched. */
export interface PlanFile {
    readonly [key: string]: unknown;
    readonly tokens: {
        readonly [key: string]: unknown;
        readonly access_token: string;
        readonly refresh_token: string;
        readonly id_token?: string;
        readonly account_id?: string | null;
    };
}

/** The `auth.json` a stored secret holds (base64), or null when it is not one. */
export function readPlanFile(stored: string): PlanFile | null {
    try {
        const file = JSON.parse(Buffer.from(stored, "base64").toString("utf8")) as { tokens?: Record<string, unknown> } | null;
        const tokens = file?.tokens;
        if (!tokens || typeof tokens.access_token !== "string" || tokens.access_token === "") return null;
        return {
            ...(file as Record<string, unknown>),
            tokens: {
                ...tokens,
                access_token: tokens.access_token,
                refresh_token: typeof tokens.refresh_token === "string" ? tokens.refresh_token : ""
            }
        };
    } catch {
        return null;
    }
}

/** Whether the access token ends within `margin` of `now`. A token that does
 *  not say when it ends is not renewed ahead of time: the provider answers. */
export function planNeedsRefresh(file: PlanFile, now: number, margin: number = PLAN_REFRESH_MARGIN_MS): boolean {
    const exp = jwtClaims(file.tokens.access_token).exp;
    return typeof exp === "number" && exp * 1000 - now < margin;
}

/** Whether the access token has already ended. */
export function planLapsed(file: PlanFile, now: number): boolean {
    return planNeedsRefresh(file, now, 0);
}

export type RenewOutcome =
    | { readonly kind: "renewed"; readonly stored: string }
    /** The issuer refused the refresh token for good: the person signs in again. */
    | { readonly kind: "terminal"; readonly code: string | null }
    /** Unreachable, a 5xx, a malformed answer: try again later, nothing changed. */
    | { readonly kind: "transient" };

const TERMINAL_CODES = new Set([
    "refresh_token_expired",
    "refresh_token_reused",
    "refresh_token_invalidated",
    "invalid_grant"
]);

/** The error code in a token endpoint answer: `{ error: "code" }` or
 *  `{ error: { code } }`, as Codex's `error_code()` reads it. */
function errorCode(json: unknown): string | null {
    const error = (json as { error?: unknown } | null)?.error;
    const code = typeof error === "string" ? error : (error as { code?: unknown } | null)?.code;
    return typeof code === "string" && code ? code.toLowerCase() : null;
}

/** The refresh answer as the new `auth.json`: a field the answer omits keeps
 *  its old value (as Codex's `RefreshResponse` options do), `last_refresh` is now. */
export function renewedFile(old: PlanFile, answer: Record<string, unknown>, now: number): string {
    const pick = (field: string, previous: string | undefined): string | undefined =>
        typeof answer[field] === "string" && answer[field] !== "" ? (answer[field] as string) : previous;
    const accessToken = pick("access_token", old.tokens.access_token) as string;
    const refreshToken = pick("refresh_token", old.tokens.refresh_token) as string;
    const idToken = pick("id_token", old.tokens.id_token);
    const identity = tokenIdentity({ accessToken, refreshToken, idToken: idToken ?? "" });
    const file = {
        ...old,
        tokens: {
            ...old.tokens,
            access_token: accessToken,
            refresh_token: refreshToken,
            ...(idToken ? { id_token: idToken } : {}),
            account_id: identity.accountId ?? old.tokens.account_id ?? null
        },
        last_refresh: new Date(now).toISOString()
    };
    return Buffer.from(JSON.stringify(file), "utf8").toString("base64");
}

/** One refresh of the stored login. Never throws, never logs a token. */
export async function renewPlanFile(
    stored: string,
    request: LoginRequest,
    now: number = Date.now()
): Promise<RenewOutcome> {
    const file = readPlanFile(stored);
    if (!file || file.tokens.refresh_token === "") return { kind: "terminal", code: null };
    try {
        const response = await request(OPENAI_TOKEN_URL, {
            method: "POST",
            headers: { accept: "application/json" },
            json: {
                client_id: OPENAI_OAUTH_CLIENT_ID,
                grant_type: "refresh_token",
                refresh_token: file.tokens.refresh_token
            }
        });
        if (response.status >= 200 && response.status < 300) {
            const answer = (response.json ?? {}) as Record<string, unknown>;
            if (typeof answer.access_token !== "string" || answer.access_token === "") return { kind: "transient" };
            return { kind: "renewed", stored: renewedFile(file, answer, now) };
        }
        const code = errorCode(response.json);
        if ((code && TERMINAL_CODES.has(code)) || response.status === 401) return { kind: "terminal", code };
        return { kind: "transient" };
    } catch {
        return { kind: "transient" };
    }
}
