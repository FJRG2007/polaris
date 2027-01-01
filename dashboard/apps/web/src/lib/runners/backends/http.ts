/** One way of asking a CI provider something, and of reading its refusals. */

import { classifyCiFailure, type CiFailure } from "@polaris/core";

export class CiProviderError extends Error {
    public constructor(
        public readonly failure: CiFailure,
        public readonly status: number | null,
        message: string,
        extra: { code?: string; retryAfterMs?: number } = {}
    ) {
        super(message);
        this.name = "CiProviderError";
        this.code = extra.code;
        this.retryAfterMs = extra.retryAfterMs;
    }

    /** The provider's own reason, for a screen to translate. */
    public readonly code: string | undefined;
    /** How long the provider asked to be left alone. */
    public readonly retryAfterMs: number | undefined;
}

/** JSON in, JSON out. A refusal is thrown with the provider's own words, which
 *  are about the account and never carry what was sent. */
export async function providerRequest<T>(
    url: string,
    headers: Record<string, string>,
    init: { method?: string; body?: unknown } = {}
): Promise<T> {
    let res: Response;
    try {
        res = await fetch(url, {
            method: init.method ?? "GET",
            headers: { ...headers, Accept: "application/json", "Content-Type": "application/json" },
            body: init.body === undefined ? undefined : JSON.stringify(init.body),
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(15_000)
        });
    } catch {
        throw new CiProviderError("outage", null, "The provider did not answer");
    }
    const text = await res.text();
    let parsed: unknown = null;
    try {
        parsed = text ? JSON.parse(text) : null;
    } catch {
        parsed = null;
    }
    if (!res.ok) {
        const message = String((parsed as { message?: unknown } | null)?.message ?? `HTTP ${res.status}`).slice(0, 300);
        throw new CiProviderError(classifyCiFailure(res.status, message), res.status, message);
    }
    return parsed as T;
}
