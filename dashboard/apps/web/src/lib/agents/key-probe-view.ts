/**
 * The health probe's columns on a key row, read for a screen, and the quota
 * answers of the two providers that publish one, read from their bodies.
 *
 * Client-safe and pure: the probe that writes these lives in `key-probe.ts`.
 */

import { PROBE_STATES, type KeyProbeView, type KeyQuota, type ProbeState } from "@/lib/agents/key-limits";

/** A stored state read whole: anything else is "unknown". */
export function probeStateOf(value: unknown): ProbeState {
    return (PROBE_STATES as readonly string[]).includes(value as string) ? (value as ProbeState) : "unknown";
}

const finite = (value: unknown): number | null => {
    const number = typeof value === "string" ? Number(value) : value;
    return typeof number === "number" && Number.isFinite(number) ? number : null;
};

/** A stored quota read whole, or null. */
export function quotaOf(value: unknown): KeyQuota | null {
    let source = value;
    if (typeof value === "string") {
        try {
            source = JSON.parse(value);
        } catch {
            return null;
        }
    }
    if (!source || typeof source !== "object") return null;
    const record = source as Record<string, unknown>;
    const unit = record.unit === "usd" || record.unit === "cny" || record.unit === "credits" ? record.unit : null;
    if (!unit) return null;
    return { remaining: finite(record.remaining), limit: finite(record.limit), unit };
}

/** The probe as a key screen shows it, or undefined for a row never probed. */
export function probeViewOf(row: {
    probeState?: string | null;
    probedAt?: Date | string | null;
    probeQuota?: string | null;
}): KeyProbeView | undefined {
    if (row.probeState === undefined && row.probedAt === undefined) return undefined;
    const at = row.probedAt ? new Date(row.probedAt) : null;
    return {
        state: probeStateOf(row.probeState),
        at: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null,
        quota: quotaOf(row.probeQuota ?? null)
    };
}

/**
 * What a provider's quota endpoint said, in one shape. Two readers, each from
 * the provider's own documentation:
 *
 * - OpenRouter `GET /api/v1/key` (and the older `/auth/key`):
 *   `{ data: { limit, limit_remaining, usage } }` in USD; a null limit is a
 *   key with no cap of its own.
 * - SiliconFlow `GET /v1/user/info`: `{ data: { balance, totalBalance } }`,
 *   strings, in CNY.
 *
 * Anything else, or a body that does not read, is null: a quota guessed from
 * a shape nobody documented would be shown as fact.
 */
export function readQuota(provider: string, body: unknown): KeyQuota | null {
    if (!body || typeof body !== "object") return null;
    const data = (body as { data?: unknown }).data;
    if (!data || typeof data !== "object") return null;
    const record = data as Record<string, unknown>;
    if (provider === "openrouter") {
        const limit = finite(record.limit);
        const remaining = finite(record.limit_remaining);
        if (limit === null && remaining === null && finite(record.usage) === null) return null;
        return { remaining, limit, unit: "usd" };
    }
    if (provider === "siliconflow") {
        const remaining = finite(record.totalBalance) ?? finite(record.balance);
        if (remaining === null) return null;
        return { remaining, limit: null, unit: "cny" };
    }
    return null;
}
