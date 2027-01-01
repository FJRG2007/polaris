/**
 * The wait a refusal asks for, wherever its provider puts it. Pure, and apart
 * from `health.ts` so the API's error answers read it without the database.
 */

import { callError } from "@/lib/polar/provider-failure";

const SECOND = 1_000;
const HOUR = 60 * 60 * SECOND;

/** Longest a provider's own `Retry-After` is believed. */
export const RETRY_AFTER_MOST = HOUR;

/** The headers an error carries, whatever shape the SDK gave it. */
function headersOf(error: unknown): Record<string, string> {
    const found = callError(error) as { responseHeaders?: unknown } | null;
    const raw = found?.responseHeaders;
    if (!raw || typeof raw !== "object") return {};
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof value === "string") headers[name.toLowerCase()] = value;
    }
    return headers;
}

/**
 * The wait a refusal asks for, in milliseconds: `retry-after-ms`, or
 * `retry-after` as seconds or an HTTP date (RFC 9110 section 10.2.3). Null
 * when it names none or names nonsense. Pure.
 */
export function retryAfterMs(error: unknown, now = Date.now()): number | null {
    const headers = headersOf(error);
    const ms = Number(headers["retry-after-ms"]);
    if (headers["retry-after-ms"] && Number.isFinite(ms) && ms >= 0) {
        return Math.min(ms, RETRY_AFTER_MOST);
    }
    const value = headers["retry-after"]?.trim();
    if (!value) {
        return resetAtMs(headers["x-ratelimit-reset"], now) ?? spentResetMs(headers, now) ?? retryInfoMs(error);
    }
    if (/^\d+(\.\d+)?$/.test(value)) return Math.min(Number(value) * SECOND, RETRY_AFTER_MOST);
    const at = Date.parse(value);
    if (Number.isNaN(at)) return null;
    return Math.min(Math.max(0, at - now), RETRY_AFTER_MOST);
}

/**
 * The wait Google's APIs (Gemini, Vertex) name in the body rather than a
 * header: `google.rpc.RetryInfo.retryDelay`, such as "31s"
 * (https://cloud.google.com/apis/design/errors#error_details).
 */
function retryInfoMs(error: unknown): number | null {
    const body = (callError(error) as { responseBody?: unknown } | null)?.responseBody;
    if (typeof body !== "string") return null;
    const named = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body)?.[1];
    return named ? Math.min(Math.ceil(Number(named) * SECOND), RETRY_AFTER_MOST) : null;
}

/**
 * The wait an `X-RateLimit-Reset` names, read only when no Retry-After came.
 * OpenRouter's free-model and key 429s carry it in milliseconds since the
 * epoch and send Retry-After only when every provider it tried sent one
 * (https://openrouter.ai/docs/api-reference/limits); other APIs write seconds
 * since the epoch, a duration ("6m0s") or a date. A bare small number or a
 * moment already past says nothing.
 */
function resetAtMs(value: string | undefined, now: number): number | null {
    const raw = value?.trim();
    if (!raw) return null;
    const lasts = durationMs(raw);
    if (lasts !== null) return Math.min(lasts, RETRY_AFTER_MOST);
    if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
        const at = Date.parse(raw);
        return Number.isNaN(at) || at <= now ? null : Math.min(at - now, RETRY_AFTER_MOST);
    }
    if (!/^\d+(\.\d+)?$/.test(raw)) return null;
    const number = Number(raw);
    const at = number >= 1e12 ? number : number >= 1e9 ? number * SECOND : null;
    if (at === null || at <= now) return null;
    return Math.min(at - now, RETRY_AFTER_MOST);
}

const UNIT_MS: Record<string, number> = { ms: 1, s: SECOND, m: 60 * SECOND, h: HOUR, d: 24 * HOUR };

/** "6m0s", "2m59.56s", "120ms" in milliseconds; null for anything else. */
function durationMs(value: string): number | null {
    if (!/^(?:\d+(?:\.\d+)?(?:ms|[smhd]))+$/.test(value)) return null;
    let total = 0;
    for (const [, amount, unit] of value.matchAll(/(\d+(?:\.\d+)?)(ms|[smhd])/g)) {
        total += Number(amount) * UNIT_MS[unit!]!;
    }
    return Math.ceil(total);
}

/**
 * The wait until every allowance that ran out is back, from the headers that
 * name each one apart: `x-ratelimit-{remaining,reset}-requests` (OpenAI, Groq)
 * and `anthropic-ratelimit-tokens-{remaining,reset}`. An allowance with some
 * left did not cause the refusal, so its reset says nothing.
 */
function spentResetMs(headers: Readonly<Record<string, string>>, now: number): number | null {
    let wait: number | null = null;
    for (const [name, left] of Object.entries(headers)) {
        if (
            !name.includes("ratelimit") ||
            !name.includes("remaining") ||
            Number(left.trim() || NaN) !== 0
        )
            continue;
        const until = resetAtMs(headers[name.replace("remaining", "reset")], now);
        if (until !== null) wait = Math.max(wait ?? 0, until);
    }
    return wait;
}
