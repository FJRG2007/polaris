/**
 * What a provider's refusal teaches the router about a key, a model or a
 * provider, and for how long.
 *
 * Two lifetimes, on purpose:
 *
 * - A refused key and an account out of credit are facts about the stored key
 *   that outlive this process and every turn after this one, so they are
 *   written on the row (`UserModelKey.coolingUntil`) and the keys screen shows
 *   them. A refused key stays out for hours - it will not start working by
 *   itself - and its owner can put it back from the screen at once. A key with
 *   no credit is still asked for free models.
 * - A rate limit, a model busy for everyone and an outage pass in seconds or
 *   minutes and are as often about one model as about the key (OpenAI, Gemini
 *   and Groq limit per model), so they live in memory, keyed as narrowly as the
 *   refusal is: the key and the model for a rate limit or a model the key cannot
 *   have, the provider and the model for a busy model, the provider for an
 *   outage.
 *
 * The cool-down a provider names in `Retry-After` wins over the default, up to
 * an hour (free-claude-code `providers/admission.py` reads it the same way, as
 * seconds or an HTTP date).
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { isPlanProvider } from "@/lib/polar/chatgpt-plan/accounts";
import * as spent from "@/lib/agents/out-of-credits";
import { callError, usageLimitOf, type FailureKind } from "@/lib/polar/provider-failure";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** How long each refusal keeps what it is about out of rotation, when the
 *  provider names no time of its own. */
export const COOLING_MS = {
    key: 6 * HOUR,
    credit: 30 * MINUTE,
    paid: 30 * MINUTE,
    rate: MINUTE,
    busy: MINUTE,
    down: 2 * MINUTE,
    // A model the provider does not serve will not start being served
    // within the hour: asked again on every turn it only spends a call.
    model: 24 * HOUR
} as const satisfies Partial<Record<FailureKind, number>>;

/** Longest a provider's own `Retry-After` is believed. */
export const RETRY_AFTER_MOST = HOUR;

/** The refusals written on the key row. */
const PERSISTED: ReadonlySet<FailureKind> = new Set(["key", "credit", "paid"]);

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

/**
 * Providers whose free use is a daily allowance that resets at 00:00 UTC. Out
 * of credit there means "used up for today" (Coarena answers 429
 * `insufficient_quota`, "It resets at 00:00 UTC" - https://coarena.ai/docs), so
 * asking again before midnight only spends a call on a refusal.
 */
export const DAILY_QUOTA_PROVIDERS: ReadonlySet<string> = new Set(["coarena"]);

/** Milliseconds from `now` to the next 00:00 UTC. Pure. */
export function untilUtcMidnight(now: number): number {
    const day = new Date(now);
    const next = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1);
    return next - now;
}

/** How long a refusal of this kind cools what it is about. Pure. */
export function coolingMs(
    kind: FailureKind,
    retryAfter: number | null,
    provider: string | null = null,
    now = Date.now()
): number | null {
    const fallback = (COOLING_MS as Partial<Record<FailureKind, number>>)[kind];
    if (fallback === undefined) return null;
    if (kind === "credit" && provider && DAILY_QUOTA_PROVIDERS.has(provider)) {
        return Math.max(SECOND, untilUtcMidnight(now));
    }
    if (retryAfter !== null && (kind === "rate" || kind === "busy" || kind === "down")) {
        return Math.max(SECOND, retryAfter);
    }
    return fallback;
}

/** Most entries the memory keeps, so it cannot grow without end. */
const MEMO_MOST = 10_000;

/** Until when each narrow subject is out, in memory, and why: `k:` key+model,
 *  `m:` provider+model, `p:` provider, `K:` a whole key (mirrors the row, so
 *  this process sees a refusal before the row is read again). */
const memo = new Map<string, { until: number; kind: FailureKind }>();

function remember(subject: string, until: number, kind: FailureKind, now: number): void {
    if (memo.size >= MEMO_MOST) {
        for (const [key, entry] of memo) if (entry.until <= now) memo.delete(key);
        if (memo.size >= MEMO_MOST) memo.clear();
    }
    const held = memo.get(subject);
    memo.set(subject, held && held.until > until ? held : { until, kind });
}

function out(subject: string, now: number): { until: number; kind: FailureKind } | null {
    const entry = memo.get(subject);
    if (!entry) return null;
    if (entry.until <= now) {
        memo.delete(subject);
        return null;
    }
    return entry;
}

/** One place a call goes: which key, which provider, which model. */
export interface RouteSubject {
    provider: string;
    model: string;
    keyId?: string;
    /** What the key row said when it was read. */
    coolingUntil?: Date | null;
    coolingReason?: string | null;
}

/** Why a subject is out of rotation right now, or null when it is in. */
export interface CoolingCause {
    kind: FailureKind;
    until: number;
    scope: "key" | "model" | "provider";
}

const CREDIT_ONLY: ReadonlySet<string> = new Set(["credit", "paid"]);

/**
 * Whether the router should step over this key and model now. A key with no
 * credit is still in for a free model (`free`). Pure apart from reading the
 * memory.
 */
export function coolingOf(
    subject: RouteSubject,
    free: boolean,
    now = Date.now()
): CoolingCause | null {
    const causes: CoolingCause[] = [];
    const rowUntil = subject.coolingUntil?.getTime() ?? 0;
    if (rowUntil > now) {
        causes.push({
            kind: (subject.coolingReason as FailureKind | null) ?? "key",
            until: rowUntil,
            scope: "key"
        });
    }
    if (subject.keyId) {
        const whole = out(`K:${subject.keyId}`, now);
        if (whole) causes.push({ ...whole, scope: "key" });
        const narrow = out(`k:${subject.keyId}\0${subject.model}`, now);
        if (narrow) causes.push({ ...narrow, scope: "key" });
    }
    const busy = out(`m:${subject.provider}\0${subject.model}`, now);
    if (busy) causes.push({ ...busy, scope: "model" });
    const down = out(`p:${subject.provider}`, now);
    if (down) causes.push({ ...down, scope: "provider" });
    // A daily allowance used up is used up for its free models too.
    const daily = DAILY_QUOTA_PROVIDERS.has(subject.provider);
    const binding = causes.filter((cause) => !(free && !daily && CREDIT_ONLY.has(cause.kind)));
    // Unless a free model of this key was itself refused for payment: an
    // OpenRouter account with a negative balance refuses those too.
    if (free && subject.keyId) {
        const owed = out(`F:${subject.keyId}`, now);
        if (owed) binding.push({ ...owed, scope: "key" });
    }
    if (binding.length === 0) return null;
    return binding.reduce((latest, cause) => (cause.until > latest.until ? cause : latest));
}

/**
 * Until when a key is out because its provider named when its limit resets, or
 * null. Unlike other cool-downs this one is certain: the router does not ask
 * the key again before it. Pure apart from reading the memory.
 */
export function limitedUntil(subject: RouteSubject, now = Date.now()): number | null {
    // On a row, only a plan's "rate" is a named limit: an API key's is a guess
    // (account rotation), and is still asked last.
    // A plan account out of credits is passed over the same way.
    const named =
        isPlanProvider(subject.provider) &&
        (subject.coolingReason === "rate" || subject.coolingReason === spent.OUT_OF_CREDITS_REASON);
    const row = named ? (subject.coolingUntil?.getTime() ?? 0) : 0;
    const held = subject.keyId ? out(`K:${subject.keyId}`, now) : null;
    const until = Math.max(row, held?.kind === "rate" ? held.until : 0);
    return until > now ? until : null;
}

/**
 * Record a refusal: in memory now, and on the key row for a refused key or an
 * account out of credit. Best-effort: a write that fails is logged and the
 * call carries on, because the router's job at this moment is the next step.
 */
export async function noteRefusal(
    subject: RouteSubject,
    kind: FailureKind,
    error: unknown,
    now = Date.now(),
    /** The refused model is a free one. */
    free = false
): Promise<void> {
    const limit = kind === "rate" ? usageLimitOf(error, now) : null;
    if (limit && subject.keyId) {
        remember(`K:${subject.keyId}`, limit.resetAt, "rate", now);
        const until = new Date(limit.resetAt);
        await prisma.userModelKey
            .updateMany({
                // Only ever pushed later: a longer cool-down already there stands.
                where: {
                    id: subject.keyId,
                    OR: [{ coolingUntil: null }, { coolingUntil: { lt: until } }]
                },
                data: { coolingUntil: until, coolingReason: "rate" }
            })
            .catch((error: unknown) => console.error("polar: could not cool a key down", error));
        return;
    }
    // A subscription that cannot pay is written on its account, so every
    // surface passes it over until it may have recovered.
    if (kind === "credit" && subject.keyId && isPlanProvider(subject.provider)) {
        const reset = usageLimitOf(error, now)?.resetAt ?? null;
        const until = new Date(spent.outOfCreditsUntil(subject.keyId, reset, now));
        await prisma.userModelKey
            .updateMany({
                where: {
                    id: subject.keyId,
                    AND: [
                        { OR: [{ coolingUntil: null }, { coolingUntil: { lt: until } }] },
                        // A refused sign-in stands.
                        {
                            OR: [
                                { coolingReason: null },
                                { coolingReason: { notIn: ["key", "signin"] } }
                            ]
                        }
                    ]
                },
                data: { coolingUntil: until, coolingReason: spent.OUT_OF_CREDITS_REASON }
            })
            .catch((error: unknown) => console.error("polar: could not cool a key down", error));
        return;
    }
    const ms = coolingMs(kind, retryAfterMs(error, now), subject.provider, now);
    if (ms === null) return;
    const until = now + ms;
    if (free && subject.keyId && CREDIT_ONLY.has(kind))
        remember(`F:${subject.keyId}`, until, kind, now);
    if (kind === "busy") remember(`m:${subject.provider}\0${subject.model}`, until, kind, now);
    else if (kind === "down") remember(`p:${subject.provider}`, until, kind, now);
    else if (subject.keyId && (kind === "rate" || kind === "model")) {
        remember(`k:${subject.keyId}\0${subject.model}`, until, kind, now);
    } else if (kind === "model") {
        // A credential with no row (the deployment's key, a login): the
        // provider does not serve the model to it either.
        remember(`m:${subject.provider}\0${subject.model}`, until, kind, now);
    }
    // A plan sign-in's own state (expired, renewing) is `planAccess`'s to write.
    if (!subject.keyId || !PERSISTED.has(kind) || isPlanProvider(subject.provider)) return;
    remember(`K:${subject.keyId}`, until, kind, now);
    await prisma.userModelKey
        .updateMany({
            where: { id: subject.keyId },
            data: { coolingUntil: new Date(until), coolingReason: kind }
        })
        .catch((error: unknown) => console.error("polar: could not cool a key down", error));
}

/**
 * Record that a key answered: it is in rotation again if a refusal had cooled
 * it, and it was used now. One write, and only `lastUsedAt` when it was not
 * cooling.
 */
export async function noteAnswered(subject: RouteSubject, now = Date.now()): Promise<void> {
    if (!subject.keyId) return;
    spent.forgetOutOfCredits(subject.keyId);
    const wasCooling = memo.delete(`K:${subject.keyId}`) || !!subject.coolingUntil;
    await prisma.userModelKey
        .updateMany({
            where: { id: subject.keyId },
            data: {
                lastUsedAt: new Date(now),
                ...(wasCooling ? { coolingUntil: null, coolingReason: null } : {})
            }
        })
        .catch(() => undefined);
}

/** Forget that a key's limit was named, so it is asked again. */
export function forgetKeyLimit(keyId: string): void {
    memo.delete(`K:${keyId}`);
}

/** Forget everything in memory. For tests. */
export function resetRouteHealth(): void {
    memo.clear();
}
